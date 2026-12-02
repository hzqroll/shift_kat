import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createHmac } from 'node:crypto';
import { openStore } from '../src/storage.js';
import { collectActionItems, type ActionItem, type AttentionSession } from '../src/attention.js';
import { AttentionInbox } from '../src/attention-inbox.js';
import { RobotChannels } from '../src/robot-channels.js';
import { sampleContext } from '../src/usage.js';

let dir:string;
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'shiftkat-sentinel-'));});
afterEach(()=>{rmSync(dir,{recursive:true,force:true});});
const now=Date.now();
const source:AttentionSession={id:'session',turn:'turn',title:'接口联调',client:'Codex',online:true,openTurn:true,state:'running',lastAt:now};
const native=(granted=false)=>({status:async()=>({permission:granted?'granted' as const:'denied' as const,detail:''}),
  enable:async()=>({permission:'granted' as const,detail:''}),send:vi.fn(async()=>{}),withdraw:vi.fn(async()=>{}),close:()=>{}});
const risk=(used:number,at:number)=>collectActionItems([{...source,contextWindow:sampleContext(undefined,used,200,at)}],at)[0];
const fei={name:'开发群',enabled:true,kinds:['context'],webhook:'https://open.feishu.cn/open-apis/bot/v2/hook/test-secret-url',secret:'signed-secret'};
const ding={name:'内部群',enabled:true,kinds:['context'],appKey:'key',appSecret:'ding-secret',robotCode:'bot',conversation:'cid-test'};

test('context and human decision coexist, absent, old or terminal measurements never ring',()=>{
  const window=sampleContext(undefined,175,200,now)!;
  const s={...source,contextWindow:window,questions:[{id:'q',turn:'turn',at:now,text:'采用 A 吗？'}]};
  expect(collectActionItems([s],now).map(i=>i.kind)).toEqual(['decision','context']);
  expect(collectActionItems([{...source,contextWindow:sampleContext(undefined,5000000,null,now)}],now)).toEqual([]);
  for(const changed of [{online:false},{openTurn:false,state:'done'},{turnStartedAt:now+2},{contextWindow:{...window,verified:false}}])
    expect(collectActionItems([{...source,contextWindow:window,...changed}],now+3)).toEqual([]);
  expect(collectActionItems([{...source,contextWindow:window}],now+180000)[0].notifyEligible).toBe(false);
});

test('system notifications survive restart without re-ringing, escalate once and rearm only below 75%',async()=>{
  const file=join(dir,'monitor.sqlite'),sink=native(true);
  let db=openStore(file),inbox=new AttentionInbox(db,sink);
  let window=sampleContext(undefined,176,200,now)!;
  const tick=async(at:number,used:number)=>{
    window=sampleContext(window,used,200,at)!;
    inbox.sync(collectActionItems([{...source,contextWindow:window}],at),at);
    await inbox.dispatch('http://127.0.0.1');
  };
  await tick(now,176);expect(sink.send).toHaveBeenCalledTimes(0);
  await tick(now+1,131);await tick(now+2,176);await tick(now+3,180);expect(sink.send).toHaveBeenCalledTimes(1);
  const id=inbox.visible()[0].id;
  inbox.close();db.close();db=openStore(file);inbox=new AttentionInbox(db,sink);
  await tick(now+4,185);expect(inbox.visible()[0].id).toBe(id);
  await tick(now+5,192);await tick(now+6,164);await tick(now+7,191);await tick(now+8,150);
  expect(sink.send).toHaveBeenCalledTimes(2);
  await tick(now+9,149);expect(inbox.visible()).toHaveLength(0);
  await tick(now+10,172);expect(sink.send).toHaveBeenCalledTimes(3);inbox.close();db.close();
});

test('robot subscriptions work independently of macOS and send the documented payloads exactly once',async()=>{
  const file=join(dir,'monitor.sqlite'),db=openStore(file),inbox=new AttentionInbox(db,native());
  const http=vi.fn<typeof fetch>(async u=>Response.json(String(u).includes('oauth2')?{accessToken:'temporary-token',expireIn:7200}:
    String(u).includes('feishu')?{code:0}:{processQueryKey:'accepted-by-platform'}));
  const robots=new RobotChannels(db,file,http),old=risk(176,now-1000),item=risk(192,now+10);
  const sync=(items:ActionItem[],at:number)=>{inbox.sync(items,at);robots.sync(inbox.visible(),at);};
  try{
    sync([old],now);robots.save('feishu',fei,now+1);robots.save('dingtalk',ding,now+1);
    sync([old],now+2);await robots.dispatch('feishu');expect(http).not.toHaveBeenCalled();
    sync([old,item],now+11);
    await Promise.all([robots.dispatch('feishu',now+11),robots.dispatch('dingtalk',now+11),robots.dispatch('feishu',now+11)]);
    expect(http).toHaveBeenCalledTimes(3);
    const feiCall=http.mock.calls.find(([url])=>String(url).includes('feishu'))!;
    const body=JSON.parse(String(feiCall[1]!.body));expect(body.sign).toBe(createHmac('sha256',body.timestamp+'\n'+fei.secret).update('').digest('base64'));
    expect(body.content.text).toContain('接口联调');
    const d=http.mock.calls.find(([u])=>String(u).endsWith('/robot/groupMessages/send'))!;
    expect(d[1]!.headers).toMatchObject({'x-acs-dingtalk-access-token':'temporary-token'});
    expect(JSON.parse(String(d[1]!.body))).toMatchObject({robotCode:'bot',openConversationId:'cid-test',msgKey:'sampleText'});
    expect(robots.receipts([old.id])).toEqual([]);
    expect(robots.receipts([item.id]).map(r=>r.state)).toEqual(['accepted','accepted']);
    const reopened=new RobotChannels(db,file,http);reopened.sync([item],now+20);await reopened.dispatch('feishu',now+20);expect(http).toHaveBeenCalledTimes(3);
    const publicData=JSON.stringify(reopened.list());for(const secret of [fei.secret,fei.webhook,ding.appSecret]){expect(publicData).not.toContain(secret);expect(JSON.stringify(db.prepare('SELECT config FROM robot_channels').all())).not.toContain(secret);}
    expect(statSync(file+'.channels.key').mode&0o777).toBe(0o600);
    reopened.close();
  }finally{robots.close();inbox.close();db.close();}
});

test('explicit rejection backs off, ambiguous submissions stay unconfirmed and changed settings cancel pending sends',async()=>{
  const db=openStore(':memory:'),inbox=new AttentionInbox(db,native()),http=vi.fn<typeof fetch>();
  const robot=new RobotChannels(db,':memory:',http);
  try {
    inbox.sync([],now);robot.sync([],now);robot.save('feishu',fei,now);
    const a=risk(180,now+100);
    const sync=(item:ActionItem)=>{inbox.sync([item],item.at);robot.sync(inbox.visible(),item.at);};
    sync(a);http.mockResolvedValueOnce(new Response('',{status:429})).mockRejectedValueOnce(new Error(fei.webhook));
    await robot.dispatch('feishu',now+100);await robot.dispatch('feishu',now+200);
    expect(http).toHaveBeenCalledTimes(1);expect(robot.receipts([a.id])[0].state).toBe('queued');
    await robot.dispatch('feishu',now+6000);await robot.dispatch('feishu',now+40000);
    expect(http).toHaveBeenCalledTimes(2);expect(robot.receipts([a.id])[0].state).toBe('unknown');
    expect(JSON.stringify(robot.receipts([a.id]))).not.toContain(fei.webhook);
    const b=risk(192,now+50000);sync(b);
    robot.save('feishu',{...fei,enabled:false,webhook:'',secret:''},now+50001);
    await robot.dispatch('feishu',now+50002);expect(robot.receipts([b.id])[0].state).toBe('withdrawn');
    expect(()=>robot.save('feishu',{...fei,webhook:'https://example.org/redirect'})).toThrow();
  }finally{robot.close();inbox.close();db.close();}
});

test('clocks separate the session and turn, freeze completion, keep a confirmed human wait and avoid inventing idle time',()=>{
  const ui=runInNewContext(readFileSync('overview/sentinel.js','utf8')+'\nSentinel');
  const s={...source,createdAt:now-3600000,turnStartedAt:now-30000};
  expect(ui.vitals(s,[],now)).toMatchObject({total:'1时 0分',turn:'30秒',wait:'—'});
  expect(ui.vitals({...s,createdAt:undefined},[],now).total).toBe('未提供');
  const closed={...s,state:'done',endedAt:now-10000};
  expect(ui.vitals(closed,[{kind:'review',at:now-5000}],now+3000)).toMatchObject({turn:'20秒',wait:'8秒',who:'等你验收'});
  expect(ui.vitals({...s,state:'unknown'},[{kind:'decision',at:now-300000}],now+60000).wait).toBe('6分 00秒');
  expect(ui.vitals({...s,toolWait:{at:now-5000}},[],now)).toMatchObject({wait:'5秒',who:'等工具返回'});
  expect(ui.vitals({...s,online:false},[],now+300000).total).toBe('1时 0分');
  expect(ui.handoff({...s,facts:[{kind:'result',turn:'another',text:'其他轮次私有信息'}]})).not.toContain('私有信息');
});
