import { readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep, isAbsolute } from 'node:path';
import { scanDsh } from './dsh.js';
import type { Engine } from './engine.js';
import { recentWindow } from './native-session.js';

export class DshMonitor {
  private files = new Map<string, { signature?: string; id?: string; online: boolean; incomplete?: boolean }>();
  private discoverAt = 0;
  private discoveryFailed = false;
  status = '未接入';
  checkedAt?: number;
  constructor(private engine: Engine, private file?: string, private root?: string) {
    if (file) { this.file=resolve(file); this.files.set(this.file, {online:false}); }
    if (root) this.root=resolve(root);
    const pending = new Set(engine.snapshot().pendingQuestions.map(q => q.session));
    for (const item of engine.dshFiles()) {
      const local = this.root ? relative(this.root,item.path) : undefined;
      const inside = local && !isAbsolute(local) && !local.split(sep).includes('..');
      if (item.path === this.file || inside && (pending.has(item.session) || item.lastAt >= Date.now()-recentWindow))
        this.files.set(item.path,{id:item.session,online:false});
    }
  }
  online() { return new Set([...this.files.values()].flatMap(f => f.online && f.id ? [f.id] : [])); }
  known() { return new Set([...this.files.values()].flatMap(f => f.id ? [f.id] : [])); }
  tick(now: number) {
    let ingested = 0;
    if (this.root && now >= this.discoverAt) {
      this.discoverAt = now + 3000;
      try {
        const pending = new Set(this.engine.snapshot().pendingQuestions.map(q => q.session));
        const selected = new Set<string>();
        for (const project of readdirSync(this.root, {withFileTypes: true})) {
          if (!project.isDirectory()) continue;
          const directory = join(this.root, project.name);
          for (const session of readdirSync(directory, {withFileTypes: true})) {
            if (!session.isDirectory()) continue;
            const path = join(directory, session.name, 'session.v4.jsonl.zstd');
            const stat = statSync(path, {throwIfNoEntry: false});
            if (!stat?.isFile() || (stat.mtimeMs < now - recentWindow && !pending.has(session.name))) continue;
            selected.add(path);
            if (!this.files.has(path)) this.files.set(path,{online:false});
          }
        }
        for (const [path,state] of this.files) {
          if (path !== this.file && !selected.has(path) && !(state.id && pending.has(state.id))) this.files.delete(path);
        }
        this.discoveryFailed = false;
      } catch { this.discoveryFailed = true; }
    }
    let failures = 0, incomplete = false;
    for (const [path, state] of this.files) {
      try {
        const stat = statSync(path);
        const signature = [stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join('/');
        if (signature === state.signature && state.online) {incomplete ||= !!state.incomplete;continue;}
        const result = scanDsh(this.engine, path);
        state.signature = signature;
        state.incomplete = result.incomplete;
        state.id = result.source?.slice(4) ?? state.id;
        state.online = Boolean(result.source);
        incomplete ||= result.incomplete;
        ingested += result.ingested;
      } catch { state.online = false; state.signature = undefined; failures++; }
    }
    this.status = this.discoveryFailed || failures ? '部分日志暂不可读' : incomplete ? '等待写入完整记录' :
      this.files.size ? '已连接 DSH 日志' : '已连接，暂无近期会话';
    if (!this.discoveryFailed && !failures) this.checkedAt = now;
    return ingested;
  }
}
