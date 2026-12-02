import { randomBytes } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ActionItem } from './attention.js';
import { SystemNotificationError, type SystemNotifications, type SystemNotificationStatus } from './system-notifications.js';

interface Entry {
  id: string; client: string; session: string; kind: ActionItem['kind']; ticket: string;
  active: number; acknowledged: number; delivery: string; retry_at: number; withdraw: number;
}
export const kindLabel = { decision: '等你决定', stopped: '任务已停', review: '等你验收', context:'上下文将满' } as const;

export class AttentionInbox {
  private startedAt?: number;
  private current = new Map<string, ActionItem>();
  private closed = false;
  private busy = false;
  private checkedAt = 0;
  private error = '';
  readonly testTicket = randomBytes(24).toString('hex');
  private lastStatus: SystemNotificationStatus = { permission: 'unavailable', detail: '正在检查 macOS 通知权限…' };
  private checking?: Promise<SystemNotificationStatus>;
  private enabling?: Promise<SystemNotificationStatus>;
  constructor(private db: Database, private system: SystemNotifications) {}

  setting(key: string): number | undefined {
    return this.db.prepare('SELECT value FROM monitor_settings WHERE key=?').pluck().get(key) as number | undefined;
  }
  saveSetting(key: string, value: number) {
    this.db.prepare('INSERT INTO monitor_settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,value);
  }
  sync(items: ActionItem[], now: number, waitingForBrief: ReadonlySet<string> = new Set()) {
    this.startedAt ??= now;
    const startup = this.startedAt;
    this.current = new Map(items.map(i=>[i.id,i]));
    this.db.transaction(() => {
      const previousScan = this.setting('attention-scan');
      // On first connection, show existing work in the inbox. Ring once for the oldest outstanding
      // decision and admit newly occurring events normally, even when the page is closed.
      const firstDecision = items.find(i=>i.kind === 'decision')?.id;
      const insert = this.db.prepare(`INSERT INTO live_attention(id,client,session,kind,ticket,delivery,at,title,context,session_title,retry_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET active=1,at=excluded.at,title=excluded.title,context=excluded.context,session_title=excluded.session_title
        WHERE active=0 OR title<>excluded.title OR context<>excluded.context OR session_title<>excluded.session_title`);
      for (const i of items) {
        const historical = i.kind === 'context' && i.at <= startup || previousScan === undefined && i.at < now - 30_000 && i.id !== firstDecision;
        insert.run(i.id,i.client,i.sessionId,i.kind,randomBytes(24).toString('hex'),historical || !i.notifyEligible ? 'quiet' : 'pending',
          i.at,i.title,i.context,i.sessionTitle,waitingForBrief.has(i.id) ? now+1500 : 0);
      }
      this.db.prepare(`UPDATE live_attention SET active=0, withdraw=CASE WHEN delivery IN ('accepted','sending','unknown') THEN 1 ELSE withdraw END
        WHERE active=1 AND id NOT IN (SELECT value FROM json_each(?))`).run(JSON.stringify(items.map(i=>i.id)));
      if (previousScan === undefined) this.saveSetting('attention-scan',now);
    }).immediate();
  }
  visible(): ActionItem[] {
    const visible = this.db.prepare('SELECT id FROM live_attention WHERE active=1 AND acknowledged=0').pluck().all();
    const ids = new Set(visible);
    return [...this.current.values()].filter(i=>ids.has(i.id));
  }
  ticket(value: string) {
    return this.db.prepare('SELECT id,client,session FROM live_attention WHERE ticket=?').get(value) as Pick<Entry,'id'|'client'|'session'> | undefined;
  }
  recent(only?: string) {
    const rows=this.db.prepare(`SELECT id,client,session AS sessionId,kind,title,context,at,active,acknowledged,delivery
      FROM live_attention WHERE at>0 ${only?'AND id=?':''} ORDER BY at DESC LIMIT 80`).all(...(only?[only]:[])) as
      (Pick<ActionItem,'id'|'client'|'sessionId'|'kind'|'title'|'context'|'at'> & {active:number;acknowledged:number;delivery:string})[];
    return rows.map(row=>({...row,active:Boolean(row.active),acknowledged:Boolean(row.acknowledged)}));
  }
  ack(id: string): boolean {
    if (!this.current.has(id)) return false;
    return !!this.db.prepare(`UPDATE live_attention SET acknowledged=1,
      withdraw=CASE WHEN delivery IN ('accepted','sending','unknown') THEN 1 ELSE withdraw END
      WHERE id=? AND active=1 AND kind IN ('review','stopped')`).run(id).changes;
  }
  status() {
    const uncertain=this.db.prepare("SELECT 1 FROM live_attention WHERE delivery='unknown' AND active=1 AND acknowledged=0 LIMIT 1").get();
    return {...this.lastStatus,error:this.error || (uncertain?'macOS 未确认是否收到提醒，请在这里查看待办。':'')};
  }
  async relocate(base: string) {
    if (!this.system.updateTarget) return;
    const rows=this.db.prepare("SELECT id,ticket FROM live_attention WHERE delivery IN ('accepted','unknown','sending') AND active=1 AND acknowledged=0").all() as Pick<Entry,'id'|'ticket'>[];
    for (const row of rows) {
      if (this.closed) return;
      try {await this.system.updateTarget(row.id,base+'/notice/'+row.ticket);}
      catch { this.error='系统提醒回链暂未更新，请从工作台打开。'; }
    }
  }
  async check(now = Date.now(), force = false) {
    if (this.enabling) return this.enabling;
    if (!force && this.checkedAt && now - this.checkedAt < 30_000) return this.lastStatus;
    if (!this.checking) this.checking = this.system.status(force).catch((): SystemNotificationStatus => ({
      permission:'unavailable', detail:'未能连接 macOS 通知服务。'
    })).then(s => { this.lastStatus=s; this.checkedAt=Date.now(); return s; }).finally(() => { this.checking=undefined; });
    return this.checking;
  }
  async enable() {
    if (!this.enabling) this.enabling = (async () => {
      if (this.checking) await this.checking;
      this.lastStatus = await this.system.enable();
      this.checkedAt = Date.now();
      this.error = '';
      return this.lastStatus;
    })().finally(()=>{ this.enabling=undefined; });
    return this.enabling;
  }
  async test(base: string) {
    const s = await this.check(Date.now(),true);
    if (s.permission !== 'granted') throw new Error(s.detail);
    await this.system.send({id:'shiftkat-test',title:'ShiftKat 系统提醒已接通',body:'这是你发出的测试提醒。点击返回工作台。',url:base+'/notice/'+this.testTicket});
  }
  async dispatch(base: string) {
    if (this.busy || this.closed) return;
    this.busy=true;
    try {
      const status = await this.check();
      if (this.closed || status.permission !== 'granted') return;
      // A dead worker may already have submitted its alert to macOS. Keep the case
      // visible without interrupting again when we cannot verify the earlier send.
      this.db.prepare("UPDATE live_attention SET delivery='unknown' WHERE delivery='sending' AND retry_at<=?").run(Date.now());
      const toWithdraw = this.db.prepare('SELECT id FROM live_attention WHERE withdraw=1 AND retry_at<=?').pluck().all(Date.now()) as string[];
      for (const id of toWithdraw) {
        if (this.closed) return;
        try {
          await this.system.withdraw(id);
          if (!this.closed) this.db.prepare('UPDATE live_attention SET withdraw=0 WHERE id=?').run(id);
        } catch {
          if (!this.closed) this.db.prepare('UPDATE live_attention SET retry_at=? WHERE id=?').run(Date.now()+30_000,id);
        }
      }
      for (const item of this.current.values()) {
        if (this.closed) return;
        if (!item.notifyEligible) continue;
        const row = this.db.prepare(`UPDATE live_attention SET delivery='sending',retry_at=?
          WHERE id=? AND active=1 AND acknowledged=0 AND delivery='pending' AND retry_at<=? RETURNING ticket`)
          .get(Date.now()+120_000,item.id,Date.now()) as {ticket:string} | undefined;
        if (!row) continue;
        try {
          await this.system.send({id:item.id,title:item.title,body:kindLabel[item.kind]+' · '+item.client+' · '+item.sessionTitle+(item.context?'。'+item.context:''),
            url:base+'/notice/'+row.ticket});
          if (this.closed) return;
          this.db.prepare("UPDATE live_attention SET delivery='accepted',retry_at=0 WHERE id=?").run(item.id);
          this.error='';
        } catch (error) {
          if (this.closed) return;
          const unknown=error instanceof SystemNotificationError && error.outcome==='unknown';
          this.db.prepare("UPDATE live_attention SET delivery=?,retry_at=? WHERE id=?").run(unknown?'unknown':'pending',Date.now()+30_000,item.id);
          this.error=unknown?'macOS 未确认是否接收提醒，待办仍在工作台。':'系统暂未接收提醒，待办已保留，将自动重试。';
          this.checkedAt=0;
          break;
        }
      }
    } finally { this.busy=false; }
  }
  close() { this.closed=true; this.system.close(); }
}
