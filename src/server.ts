import { RobotChannels, ChannelError, type ChannelId } from './robot-channels.js';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DshMonitor } from './dsh-monitor.js';
import { claudeSource } from './claude.js';
import { WorkAnalysis, type AnalysisView } from './analysis.js';
import { artifactsFor, readArtifact, type FileTarget } from './artifact.js';
import { Engine } from './engine.js';
import { openStore } from './storage.js';
import { AttentionInbox } from './attention-inbox.js';
import { applyActionBrief, collectActionItems } from './attention.js';
import { createSystemNotifications, type SystemNotifications } from './system-notifications.js';
import { dshOverview, nativeOverview } from './overview.js';
import { codexSource } from './codex.js';
import { scanZCode } from './zcode.js';
import type { NativeClient, NativeScan } from './native-session.js';

const assets: ReadonlyMap<string, string> = new Map([
  ['/overview/', 'text/html; charset=utf-8'],
  ['/overview/index.html', 'text/html; charset=utf-8'],
  ['/overview/sentinel.css', 'text/css; charset=utf-8'],
  ['/overview/sentinel.js', 'text/javascript; charset=utf-8'],
  ['/overview/pipeline.js', 'text/javascript; charset=utf-8'],
  ['/overview/channels.html', 'text/html; charset=utf-8'],
  ['/overview/channels.js', 'text/javascript; charset=utf-8'],
  ['/overview/sentry.jpg', 'image/jpeg'],
  ['/overview/dsh.png', 'image/png'],
  ['/overview/zcode.png', 'image/png'],
  ['/overview/brand.png', 'image/png'],
  ['/overview/overview.js', 'text/javascript; charset=utf-8'],
  ['/overview/visuals.js', 'text/javascript; charset=utf-8'],
  ['/overview/overview.css', 'text/css; charset=utf-8'],
  ['/overview/themes.css', 'text/css; charset=utf-8'],
  ['/overview/examples/export-api.html', 'text/html; charset=utf-8'],
  ['/overview/diagnostics.html', 'text/html; charset=utf-8'],
  ['/overview/demo.js', 'text/javascript; charset=utf-8'],
  ['/overview/workspace.js', 'text/javascript; charset=utf-8'],
  ['/overview/terminal.css', 'text/css; charset=utf-8'],
  ['/overview/workspace.css', 'text/css; charset=utf-8'],
  ['/overview/team-image.js', 'text/javascript; charset=utf-8'],
  ['/overview/result-status.js', 'text/javascript; charset=utf-8'],
]);

const dshIntervalMs = 1000;
const nativeIntervalMs = 3000;
const projectRoot = fileURLToPath(new URL('../../', import.meta.url));

export interface MonitorSources {
  dsh?: string;
  dshRoot?: string;
  claude?: string;
  codex?: string;
  zcode?: string;
}

export function startMonitorServer(sources: MonitorSources, database: string, port: number, system: SystemNotifications = createSystemNotifications(), robotTransport: typeof fetch = fetch) {
  const engine = new Engine(database);
  const ledger = openStore(database);
  const inbox = new AttentionInbox(ledger,system);
  const robots = new RobotChannels(ledger,database,robotTransport);
  const analysis = new WorkAnalysis();
  const modelEnabled = Boolean(process.env.SHIFTKAT_AI_URL && process.env.SHIFTKAT_AI_MODEL);
  const dshSource = sources.dsh || sources.dshRoot ? new DshMonitor(engine, sources.dsh, sources.dshRoot) : undefined;
  const token = randomBytes(24).toString('hex');
  let version = 0;
  let signature = '';
  const fileTargets = new Map<string, FileTarget>();
  let traffic: { at: number; count: number; client: 'DSH' | NativeClient }[] = [];
  const attached = new Map<NativeClient, (now: number, pending: Set<string>) => NativeScan>();
  if (sources.codex) attached.set('Codex', codexSource(sources.codex));
  if (sources.zcode) attached.set('ZCode', now => scanZCode(sources.zcode!, now));
  if (sources.claude) attached.set('Claude Code', claudeSource(sources.claude));
  const connected = new Map<NativeClient, boolean>();
  const sourceHealth = new Map<NativeClient, string>();
  const checked = new Map<NativeClient, number>();

  function tickNative() {
    const now = Date.now();
    for (const [client, scan] of attached) {
      try {
        const result = scan(now, engine.pendingNativeIds(client));
        const ingested = engine.replaceNativeSessions(client, result.sessions);
        if (ingested) traffic.push({ at: now, count: ingested, client });
        connected.set(client, true);
        if (!result.unreadable) checked.set(client, now);
        sourceHealth.set(client, result.unreadable ? `部分记录暂不可读（${result.unreadable}）` : '已连接');
      } catch (error) {
        if (connected.get(client) !== false) console.error(`${client}: ${error instanceof Error ? error.message : String(error)}`);
        connected.set(client, false);
        sourceHealth.set(client, '会话记录暂不可读');
      }
    }
  }

  function tickDsh() {
    const at = Date.now();
    traffic = traffic.filter(sample => sample.at > at - 60_000);
    const count = dshSource?.tick(at);
    if (count) traffic.push({ at, count, client: 'DSH' });
  }

  function snapshot(now: number) {
    const dsh = dshSource ? dshOverview(engine, now, dshSource.online(), dshSource.known()) : {sessions: [], notices: []};
    const edits = engine.workspaceChanges();
    fileTargets.clear();
    const sessions = [
      ...dsh.sessions.map(s => ({...s, client:'DSH'})), ...nativeOverview(engine,now,connected),
    ].map(s=>({...s,lastWorkspaceEditAt:s.workspace ? edits.get(s.workspace) : undefined, artifacts:artifactsFor(s,fileTargets)}))
      .sort((a,b)=>Number(b.inCurrentView)-Number(a.inCurrentView) || b.lastAt-a.lastAt);
    const statuses = Object.fromEntries(sourceHealth);
    if (dshSource) statuses.DSH=dshSource.status;
    const next = JSON.stringify([sessions,statuses]);
    if (signature!==next) { signature=next; version++; }
    // The notifier and the page both consume this projection. Source evidence decides
    // whether a handoff exists. A configured model may clarify its consequences.
    const items = collectActionItems(sessions, now);
    const waitingForBrief = new Set<string>();
    const explanations = new Map<string, AnalysisView>();
    if (modelEnabled) {
      for (const session of sessions) {
        const decisions = items.filter(i => i.client===session.client && i.sessionId===session.id && i.kind==='decision');
        if (!decisions.length) continue;
        const view = analysis.observe(session);
        for (const item of decisions) {
          explanations.set(item.id, view);
          if (view.status==='pending' || view.status==='queued') waitingForBrief.add(item.id);
        }
      }
    }
    inbox.sync(items.map(item=>applyActionBrief(item,explanations.get(item.id))),now,waitingForBrief);
    robots.sync(inbox.visible(),now);
    return {asOf:now, sessions, notices:dsh.notices, sourceHealth:statuses, checkedAt:{...Object.fromEntries(checked), DSH:dshSource?.checkedAt},
      version, health:'本机运行台已连接', modelEnabled};
  }

  tickDsh();
  tickNative();
  let latest = snapshot(Date.now());
  let nativeAt = latest.asOf;
  let base = '';
  const timer = setInterval(() => {
    const now=Date.now();
    tickDsh();
    if (now-nativeAt>=nativeIntervalMs) { tickNative(); nativeAt=now; }
    latest=snapshot(now);
    if (base) {
      void inbox.dispatch(base);
      void robots.dispatch('feishu');
      void robots.dispatch('dingtalk');
    }
  },dshIntervalMs);

  const server = createServer(async (req, res) => {
    const address = server.address();
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    if (!address || typeof address==='string' || req.headers.host!==`127.0.0.1:${address.port}`) {
      res.writeHead(400).end(); return;
    }
    const path=(req.url??'').split('?')[0];
    const get=req.method==='GET';
    function json(code: number, value: unknown) {
      res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(value));
    }
    if (get && path==='/') {
      res.writeHead(302,{Location:'/overview/?live=1'}).end(); return;
    }
    if (get && path.startsWith('/connect/')) {
      const supplied=Buffer.from(path.slice('/connect/'.length));
      if (supplied.length!==token.length || !timingSafeEqual(supplied,Buffer.from(token))) {res.writeHead(403).end(); return;}
      res.writeHead(303,{'Set-Cookie':`shiftkat=${token}; HttpOnly; SameSite=Strict; Path=/api/`,Location:'/overview/?live=1'}).end(); return;
    }
    if (get && path.startsWith('/notice/')) {
      const ticket=path.slice('/notice/'.length);
      if (ticket===inbox.testTicket) {res.writeHead(303,{Location:'/overview/?live=1#notification-test'}).end();return;}
      const item=/^[a-f0-9]{48}$/.test(ticket) && inbox.ticket(ticket);
      if (!item) {res.writeHead(404).end(); return;}
      // A notification can open an unpaired default browser, scoped to this case.
      res.writeHead(303,{'Set-Cookie':`shiftkat_notice=${ticket}; HttpOnly; SameSite=Strict; Path=/api/`, Location:'/overview/?live=1#item='+item.id}).end(); return;
    }
    if (path.startsWith('/api/')) {
      const cookies=(req.headers.cookie??'').split(';').map(c=>c.trim());
      const full=cookies.includes('shiftkat='+token);
      const ticket=cookies.find(c=>/^shiftkat_notice=[a-f0-9]{48}$/.test(c))?.slice('shiftkat_notice='.length);
      const grant=!full && ticket ? inbox.ticket(ticket) : undefined;
      if (!full && !grant) {res.writeHead(401).end(); return;}
      const sessions=grant ? latest.sessions.filter(s=>s.client===grant.client && s.id===grant.session) : latest.sessions;
      const actionItems=inbox.visible().filter(i=>!grant || i.id===grant.id);
      if (get && path==='/api/channels' && full) {
        try { json(200,robots.list()); } catch { json(503,{message:'本机渠道密钥或配置暂不可读。'}); }
        return;
      }
      if (get && path==='/api/overview') {
        const log = inbox.recent(grant?.id);
        const receipts = full ? robots.receipts(log.map(i=>i.id)) : [];
        const sourcePaths = {DSH:sources.dsh || sources.dshRoot, Codex:sources.codex, 'Claude Code':sources.claude, ZCode:sources.zcode};
        const pipeline = full ? {sources:Object.entries(sourcePaths).map(([client,path])=>({client,path,intervalMs:client==='DSH'?dshIntervalMs:nativeIntervalMs})),
          channels:robots.summary(),database:database===':memory:'?'内存数据库':resolve(database),queueIntervalMs:dshIntervalMs} : undefined;
        json(200,{...latest,sessions:sessions.map(s=>({...s,analysis:analysis.observe(s)})),notices:grant?[]:latest.notices,
          traffic:grant?[]:traffic, sourceHealth:grant?{[grant.client]:latest.sourceHealth[grant.client]}:latest.sourceHealth,
          checkedAt:grant?{}:latest.checkedAt,actionItems,pipeline,attentionLog:log.map(entry=>({...entry,receipts:receipts.filter(r=>r.event===entry.id)})),notification:inbox.status(),scope:grant?'notice':'all'}); return;
      }
      if (get && path.startsWith('/api/artifacts/')) {
        const target=!grant || sessions.some(s=>s.artifacts.some(f=>f.url===path)) ? fileTargets.get(path.slice('/api/artifacts/'.length)) : undefined;
        try {
          const file=target && readArtifact(target);
          if (file && target) {
            if (file.type.startsWith('application/')) {
              const name=encodeURIComponent(basename(target.file)).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16));
              res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+name);
            }
            res.writeHead(200,{'Content-Type':file.type}).end(file.data);
            return;
          }
        } catch { /* The document may have moved since the last snapshot. */ }
        res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'}).end('文件已移动或无法预览，请回原会话查看。'); return;
      }
      if (req.method!=='POST' || req.headers.origin!==base) {res.writeHead(403).end(); return;}
      const channel = /^\/api\/channels\/(dingtalk|feishu)(\/test)?$/.exec(path);
      if (channel && full) {
        try {
          const id = channel[1] as ChannelId;
          if (channel[2]) { await robots.test(id); json(200,{message:'平台已接收测试，请在目标群里核对。'}); return; }
          if (!req.headers['content-type']?.startsWith('application/json')) {json(415,{message:'请提交 JSON 配置。'});return;}
          const chunks:Buffer[] = [];
          let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > 8192) {json(413,{message:'配置内容过长。'});return;}
            chunks.push(Buffer.from(chunk));
          }
          const value:unknown = JSON.parse(Buffer.concat(chunks).toString());
          json(200,robots.save(id,value));
        } catch (error) { json(error instanceof SyntaxError ? 400 : 409,{message:error instanceof ChannelError ? error.message : '无法读取或保存本机渠道配置。'}); }
        return;
      }
      const ack=/^\/api\/attention\/([a-f0-9]{64})\/ack$/.exec(path);
      if (ack && (!grant || grant.id===ack[1])) {
        if (!inbox.ack(ack[1])) {json(409,{message:'这项提醒已更新，请查看最新记录。'}); return;}
        void inbox.dispatch(base); json(200,{ok:true}); return;
      }
      if (full && path==='/api/notifications/enable') {
        try {await inbox.enable(); void inbox.dispatch(base); json(200,inbox.status());}
        catch {json(503,{message:'暂时无法打开 macOS 通知授权。'});}
        return;
      }
      if (full && path==='/api/notifications/status') {
        await inbox.check(Date.now(),true); json(200,inbox.status()); return;
      }
      if (full && path==='/api/notifications/test') {
        try {await inbox.test(base); json(200,{message:'测试提醒已交给 macOS。'});}
        catch (e) {json(409,{message:e instanceof Error ? e.message : '测试提醒未能发出。'});}
        return;
      }
      res.writeHead(404).end(); return;
    }
    if (!get) {res.writeHead(405).end(); return;}
    const mime = assets.get(path);
    if (!mime) {
      res.writeHead(404).end();
      return;
    }
    const relative = path === '/overview/' ? 'overview/index.html' : path.slice(1);
    try {
      const content = readFileSync(resolve(projectRoot, relative));
      res.writeHead(200, { 'Content-Type': mime }).end(content);
    } catch {
      res.writeHead(404).end();
    }
  });
  server.once('close', () => {
    clearInterval(timer);
    robots.close();
    inbox.close();
    ledger.close();
    analysis.close();
    engine.close();
  });
  const preferred = port || inbox.setting('port') || 0;
  function onListenError(error: NodeJS.ErrnoException) {
    if (!port && preferred && error.code==='EADDRINUSE') {
      server.once('error', fatal);
      server.listen(0,'127.0.0.1');
    } else fatal(error);
  }
  function fatal(error: Error) {
    console.error(error.message);
    process.exitCode=1;
    server.close();
  }
  server.once('error',onListenError);
  server.once('listening',()=>{
    server.removeListener('error',onListenError);
    const address=server.address();
    if (address && typeof address!=='string') {
      base='http://127.0.0.1:'+address.port;
      if (inbox.setting('port') && inbox.setting('port')!==address.port) void inbox.relocate(base);
      inbox.saveSetting('port',address.port);
      void inbox.dispatch(base);
    }
  });
  server.listen(preferred,'127.0.0.1');
  return {server,token};
}
