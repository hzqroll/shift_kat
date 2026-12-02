import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AttentionInbox } from '../src/attention-inbox.js';
import { openStore } from '../src/storage.js';
import type { ActionItem } from '../src/attention.js';
import { SystemNotificationError, type SystemNotifications, type SystemNotificationStatus } from '../src/system-notifications.js';

let dir: string;
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'shiftkat-inbox-'));});
afterEach(()=>rmSync(dir,{recursive:true,force:true}));
const base='http://127.0.0.1:7755';
function item(kind: ActionItem['kind'], id: string, at=Date.now()): ActionItem {
  return {id,kind,at,client:'Codex',sessionId:'s',sessionTitle:'登录迁移',turn:'t',
    title:'旧入口保留多久？',context:'可选 7 天或 30 天。',actionLabel:'查看',notifyEligible:true};
}
function sink(initial:SystemNotificationStatus['permission']='granted') {
  let permission=initial;
  return {
    status:vi.fn(async()=>({permission,detail:'status'})),
    enable:vi.fn(async()=>{permission='granted';return {permission,detail:'ok'};}),
    send:vi.fn<SystemNotifications['send']>(async()=>{}),
    withdraw:vi.fn<SystemNotifications['withdraw']>(async()=>{}),
    updateTarget:vi.fn<SystemNotifications['updateTarget'] & Function>(async()=>{}), close:vi.fn(),
  };
}
test('desk is active before permission, rings once per case with the same question and a scoped return link, retires on answer',async()=>{
  const db=openStore(join(dir,'s.sqlite')),system=sink('notDetermined'),desk=new AttentionInbox(db,system);
  try {
    const ask=item('decision','a'),review=item('review','b'),stop=item('stopped','c');
    desk.sync([ask,stop,review],Date.now());
    await desk.dispatch(base);
    expect(system.enable).not.toHaveBeenCalled();expect(system.send).not.toHaveBeenCalled();
    expect(desk.visible()).toEqual([ask,stop,review]);
    await desk.enable();await Promise.all([desk.dispatch(base),desk.dispatch(base)]);
    expect(system.send).toHaveBeenCalledTimes(3);
    const first=system.send.mock.calls[0][0];expect(first.title).toBe(ask.title);
    expect(first.body).toContain(ask.context);expect(first.url).toMatch(/\/notice\/[0-9a-f]{48}$/);
    expect(desk.ticket(first.url.split('/').pop()!)).toMatchObject({id:'a',session:'s'});
    expect(desk.ack(ask.id)).toBe(false);
    expect(desk.ack(review.id)).toBe(true);
    desk.sync([stop,review],Date.now());await desk.dispatch(base);
    expect(system.withdraw.mock.calls.flat()).toEqual(expect.arrayContaining([ask.id,review.id]));
    expect(desk.visible()).toEqual([stop]); expect(system.send).toHaveBeenCalledTimes(3);
    desk.close();
    const restored=new AttentionInbox(db,sink());
    restored.sync([stop,review],Date.now());expect(restored.visible()).toEqual([stop]);restored.close();
  } finally {db.close();}
});
test('ambiguous native acceptance and interrupted claims never ring a second time after restart',async()=>{
  const db=openStore(join(dir,'s.sqlite')),system=sink(),desk=new AttentionInbox(db,system);
  try {
    system.send.mockRejectedValueOnce(new SystemNotificationError('uncertain','unknown'));
    const ask=item('decision','first'),other=item('decision','other');
    desk.sync([ask,other],Date.now());await desk.dispatch(base);
    db.prepare("UPDATE live_attention SET delivery='sending',retry_at=0 WHERE id=?").run(other.id);
    desk.close();
    const after=sink(),restored=new AttentionInbox(db,after);
    restored.sync([ask,other],Date.now());await restored.dispatch(base);
    expect(after.send).not.toHaveBeenCalled();expect(restored.status().error).toBeTruthy();
    restored.sync([],Date.now());await restored.dispatch(base);
    expect(after.withdraw).toHaveBeenCalledWith(other.id);restored.close();
  } finally {db.close();}
});
test('old items stay on the desk without replaying historical alerts, and resolved queued items never send',async()=>{
  const db=openStore(join(dir,'s.sqlite')),system=sink('denied'),desk=new AttentionInbox(db,system);
  try {
    const now=Date.now(),old={...item('decision','old',now-7200000),notifyEligible:false};
    const pastReview=item('review','past',now-900000),fresh=item('decision','new',now);
    desk.sync([old,pastReview,fresh],now);
    desk.sync([old,pastReview],now+30);await desk.enable();await desk.dispatch(base);
    expect(desk.visible()).toEqual([old,pastReview]);expect(system.send).not.toHaveBeenCalled();
    desk.close();
  } finally {db.close();}
});
