import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import type { Database } from 'better-sqlite3';
import type { ActionItem } from './attention.js';
import { kindLabel } from './attention-inbox.js';

export type ChannelId = 'dingtalk' | 'feishu';
const ids: ChannelId[] = ['dingtalk','feishu'];
const kinds = Object.keys(kindLabel) as ActionItem['kind'][];
interface Channel {
  enabled: boolean;
  name: string;
  kinds: ActionItem['kind'][];
  appKey: string;
  appSecret: string;
  robotCode: string;
  conversation: string;
  webhook: string;
  secret: string;
}
const empty = (): Channel => ({enabled:false, name:'', kinds:[...kinds], appKey:'', appSecret:'', robotCode:'', conversation:'', webhook:'', secret:''});
interface Stored { revision:number; enabled_at:number; config:string }
type ReceiptState = 'queued' | 'sending' | 'accepted' | 'rejected' | 'unknown' | 'withdrawn';
export class ChannelError extends Error {
  constructor(message: string, readonly state: 'rejected'|'unknown'|'queued' = 'rejected') { super(message); }
}

function publicChannel(id:ChannelId, c:Channel, revision:number) {
  return {id,revision,enabled:c.enabled,name:c.name,kinds:c.kinds,
    ...(id === 'dingtalk' ? {appKey:c.appKey,robotCode:c.robotCode,conversation:c.conversation,hasAppSecret:!!c.appSecret}
      : {hasWebhook:!!c.webhook,hasSecret:!!c.secret})};
}
function complete(id:ChannelId, c:Channel) {
  return id === 'feishu' ? Boolean(c.webhook) : Boolean(c.appKey && c.appSecret && c.robotCode && c.conversation);
}
function edited(id:ChannelId, current:Channel, value:unknown): Channel {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ChannelError('请检查渠道设置。');
  const v = value as Record<string,unknown>;
  if (typeof v.enabled !== 'boolean' || !Array.isArray(v.kinds) || v.kinds.some(k=>!kinds.includes(k))) throw new ChannelError('请检查订阅的提醒类型。');
  const c = {...current, enabled:v.enabled, kinds:kinds.filter(k=>(v.kinds as unknown[]).includes(k))};
  const fields = id === 'feishu' ? ['name','webhook','secret'] as const : ['name','appKey','appSecret','robotCode','conversation'] as const;
  for (const key of fields) {
    if (v[key] === undefined) continue;
    const val = v[key];
    if (typeof val !== 'string' || val.length > (key === 'name' ? 80 : 512) || /[\u0000-\u001f]/u.test(val)) throw new ChannelError('字段格式或长度有误。');
    if (!val.trim() && ['webhook','secret','appSecret'].includes(key)) continue;
    c[key] = val.trim();
  }
  if (id === 'feishu' && v.clearSecret === true) c.secret = '';
  if (c.webhook && !/^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[a-zA-Z0-9_-]+$/.test(c.webhook)) throw new ChannelError('请粘贴飞书群机器人提供的完整安全地址。');
  if (c.enabled && !complete(id,c)) throw new ChannelError('启用前请补齐机器人和目标群信息。');
  if (c.enabled && !c.kinds.length) throw new ChannelError('启用前请至少选择一种提醒。');
  return c;
}

export class RobotChannels {
  private key?:Buffer;
  private readonly working = new Set<ChannelId>();
  private readonly tokenCache = new Map<ChannelId,{revision:number;value:string;until:number}>();
  private closed = false;
  private started = false;
  private startAt = 0;
  constructor(private db:Database, private path:string, private transport:typeof fetch = fetch) {}

  private cipherKey() {
    if (this.key) return this.key;
    if (this.path === ':memory:') return this.key = randomBytes(32);
    const path = this.path + '.channels.key';
    try { this.key = readFileSync(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const key = randomBytes(32);
      try { writeFileSync(path,key,{flag:'wx',mode:0o600}); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
      this.key = readFileSync(path);
    }
    if (this.key.length !== 32) throw new ChannelError('本机渠道密钥不可用。');
    return this.key;
  }
  private read(id:ChannelId) {
    const row = this.db.prepare('SELECT * FROM robot_channels WHERE id=?').get(id) as Stored | undefined;
    if (!row) return {config:empty(),revision:0,since:0};
    const bytes = Buffer.from(row.config,'base64');
    const decipher = createDecipheriv('aes-256-gcm',this.cipherKey(),bytes.subarray(0,12));
    decipher.setAAD(Buffer.from(id));
    decipher.setAuthTag(bytes.subarray(12,28));
    const config:Channel = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString());
    return {config,revision:row.revision,since:row.enabled_at};
  }
  list() {
    return ids.map(id=>{
      const {config,revision} = this.read(id);
      return publicChannel(id,config,revision);
    });
  }
  summary() {
    return ids.map(id=>{
      try { const {config:{enabled,kinds,name}}=this.read(id);return {id,enabled,kinds,name}; }
      catch { return {id,enabled:false,kinds:[],name:'配置暂不可读'}; }
    });
  }
  save(id:ChannelId, value:unknown, now=Date.now()) {
    return this.db.transaction(()=>{
      const old = this.read(id);
      const config = edited(id,old.config,value);
      const expected = (value as {revision?:number}).revision;
      if (expected !== undefined && expected !== old.revision) throw new ChannelError('配置已在另一页更新，请刷新后重试。');
      if (JSON.stringify(old.config) === JSON.stringify(config)) return publicChannel(id,config,old.revision);
      const revision = old.revision + 1;
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm',this.cipherKey(),iv);
      cipher.setAAD(Buffer.from(id));
      const encrypted = Buffer.concat([cipher.update(JSON.stringify(config)),cipher.final()]);
      const sealed = Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString('base64');
      this.db.prepare('INSERT OR REPLACE INTO robot_channels(id,revision,enabled_at,config) VALUES(?,?,?,?)').run(id,revision,now,sealed);
      this.db.prepare("UPDATE robot_receipts SET state='withdrawn',detail='渠道配置已更新' WHERE channel=? AND state='queued'").run(id);
      this.tokenCache.delete(id);
      return publicChannel(id,config,revision);
    }).immediate();
  }
  sync(items:ActionItem[], now:number) {
    if (!this.started) {
      this.started = true;
      this.startAt = now;
      // The previous process may already have handed an in-flight request to the platform.
      this.db.prepare("UPDATE robot_receipts SET state='unknown',detail='上次投递中断，平台接收状态未知' WHERE state='sending'").run();
    }
    this.db.transaction(()=>{
      const insert = this.db.prepare("INSERT OR IGNORE INTO robot_receipts(channel,event,revision,state) VALUES(?,?,?,'queued')");
      for (const id of ids) {
        let record;
        try { record = this.read(id); } catch { continue; }
        const {config,revision,since} = record;
        if (!config.enabled) continue;
        for (const item of items) {
          if (item.notifyEligible && item.at > since && item.at > this.startAt && config.kinds.includes(item.kind)) insert.run(id,item.id,revision);
        }
      }
      this.db.prepare("UPDATE robot_receipts SET state='withdrawn',detail='待办已结束' WHERE state='queued' AND event IN (SELECT id FROM live_attention WHERE active=0 OR acknowledged=1)").run();
    })();
  }
  receipts(events:string[]) {
    return this.db.prepare('SELECT event,channel,state,detail FROM robot_receipts WHERE event IN (SELECT value FROM json_each(?))').all(JSON.stringify(events)) as
      {event:string;channel:ChannelId;state:ReceiptState;detail:string}[];
  }
  private async post(url:string, payload:object, headers:Record<string,string>, auth=false) {
    let response:Response;
    try { response = await this.transport(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(payload)}); }
    catch { throw new ChannelError(auth?'暂时无法获取应用令牌。':'平台未确认接收，请核对群记录。',auth?'queued':'unknown'); }
    if (response.status === 429 || (auth && response.status >= 500)) throw new ChannelError('平台暂时繁忙，稍后重试。','queued');
    if (response.status >= 500) throw new ChannelError('平台未确认接收，请核对群记录。','unknown');
    const data = await response.json().catch(()=>null) as Record<string,unknown> | null;
    if (/^(?:Throttling|TooManyRequests)/i.test(String(data?.code)) || [9499,11232,11233,230020,99991400].includes(Number(data?.code)))
      throw new ChannelError('平台限流，稍后重试。','queued');
    if (!response.ok) throw new ChannelError('平台拒绝请求，请核对凭据、目标群和机器人权限。');
    if (!data || typeof data !== 'object') throw new ChannelError('平台回执无法确认。',auth?'queued':'unknown');
    return data;
  }
  private async send(id:ChannelId, c:Channel, revision:number, text:string, stillCurrent:()=>boolean) {
    if (id === 'feishu') {
      const timestamp = String(Math.floor(Date.now()/1000));
      const sign = c.secret ? createHmac('sha256',timestamp+'\n'+c.secret).update('').digest('base64') : undefined;
      const r = await this.post(c.webhook,{msg_type:'text',content:{text},...(sign?{timestamp,sign}:{})},{});
      if (r.code !== 0 && !(r.code === undefined && r.StatusCode === 0)) throw new ChannelError('飞书拒绝消息，请核对签名、关键词和机器人权限。');
      return;
    }
    let token = this.tokenCache.get(id);
    if (!token || token.revision !== revision || token.until < Date.now()) {
      const r = await this.post('https://api.dingtalk.com/v1.0/oauth2/accessToken',{appKey:c.appKey,appSecret:c.appSecret},{},true);
      if (typeof r.accessToken !== 'string' || !r.accessToken) throw new ChannelError('钉钉未签发应用令牌，请核对 Client ID 和 Client Secret。');
      token = {revision,value:r.accessToken,until:Date.now()+Math.max(0,Math.min(Number(r.expireIn)||0,7200)-60)*1000};
      this.tokenCache.set(id,token);
    }
    if (this.closed || !stillCurrent()) throw new ChannelError('配置或待办已更新，本次消息已取消。');
    try {
      const r = await this.post('https://api.dingtalk.com/v1.0/robot/groupMessages/send',{
        robotCode:c.robotCode,openConversationId:c.conversation,msgKey:'sampleText',msgParam:JSON.stringify({content:text})},
        {'x-acs-dingtalk-access-token':token.value});
      if (typeof r.processQueryKey !== 'string' || !r.processQueryKey) throw new ChannelError(r.code?'钉钉拒绝消息，请核对目标群和机器人权限。':'钉钉未返回接收凭证。',r.code?'rejected':'unknown');
    } catch (error) { this.tokenCache.delete(id); throw error; }
  }
  async test(id:ChannelId) {
    const {config,revision} = this.read(id);
    if (!complete(id,config)) throw new ChannelError('请先保存完整配置，再发送测试。');
    await this.send(id,config,revision,'ShiftKat 实时哨兵 · 机器人连接测试。',()=>this.read(id).revision === revision);
  }
  async dispatch(id:ChannelId, now=Date.now()) {
    if (this.working.has(id) || this.closed) return;
    this.working.add(id);
    try {
      let record;
      try { record = this.read(id); } catch { return; }
      const {config,revision} = record;
      if (!config.enabled) return;
      const row = this.db.prepare(`SELECT r.event,r.attempts,a.title,a.context,a.client,a.kind,a.at,a.session_title FROM robot_receipts r JOIN live_attention a ON a.id=r.event
        WHERE r.channel=? AND r.revision=? AND r.state='queued' AND r.next_at<=? AND a.active=1 AND a.acknowledged=0
        ORDER BY a.at LIMIT 1`).get(id,revision,now) as {event:string;attempts:number;title:string;context:string;client:string;session_title:string;kind:ActionItem['kind'];at:number}|undefined;
      if (!row || !this.db.prepare("UPDATE robot_receipts SET state='sending',attempts=attempts+1 WHERE channel=? AND event=? AND state='queued'").run(id,row.event).changes) return;
      const current = () => !!this.db.prepare('SELECT 1 FROM robot_channels c,live_attention a WHERE c.id=? AND c.revision=? AND a.id=? AND a.active=1 AND a.acknowledged=0').get(id,revision,row.event);
      let state:ReceiptState = 'accepted', detail='';
      try { await this.send(id,config,revision,['ShiftKat · '+kindLabel[row.kind],row.client+(row.session_title?' · '+row.session_title:''),row.title,row.context].join('\n'),current); }
      catch (e) {
        state = e instanceof ChannelError ? e.state : 'unknown';
        detail = e instanceof ChannelError ? e.message : '平台接收状态未知。';
      }
      if (this.closed) return;
      if (state === 'queued' && (!current() || row.attempts >= 5)) {
        state = current() ? 'rejected' : 'withdrawn'; detail = current() ? '重试后仍被限流，请检查渠道。' : '待办或渠道已更新';
      }
      this.db.prepare('UPDATE robot_receipts SET state=?,detail=?,next_at=? WHERE channel=? AND event=?')
        .run(state,detail,now+Math.min(300_000,5000*2**row.attempts),id,row.event);
    } finally { this.working.delete(id); }
  }
  close() { this.closed = true; }
}
