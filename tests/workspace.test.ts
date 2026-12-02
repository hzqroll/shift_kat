import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { claudeSource } from '../src/claude.js';
import { WorkAnalysis } from '../src/analysis.js';
import { artifactsFor, readArtifact, type FileTarget } from '../src/artifact.js';
import { Engine } from '../src/engine.js';
import { dshOverview, nativeOverview } from '../src/overview.js';
import { DshMonitor } from '../src/dsh-monitor.js';
import { zstdCompressSync } from 'node:zlib';
import { runInNewContext } from 'node:vm';
import Database from 'better-sqlite3';
import type { Fact } from '../src/evidence.js';

let dir: string;
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'shiftkat-web-'));});
afterEach(()=>{rmSync(dir,{recursive:true,force:true});});
const now=Date.now();
const fact: Fact={id:'a', kind:'action',turn:'t',at:now,text:'运行测试'};

test('v2 native snapshots remain readable and survive extension of the evidence store',()=>{
  const path=join(dir,'v2.sqlite'),old=new Database(path);
  old.exec('CREATE TABLE native_sessions (client TEXT,id TEXT,body TEXT,PRIMARY KEY(client,id)); PRAGMA user_version=2');
  const s={client:'Codex',id:'original',title:'已记录的任务',openTurn:true,activity:'运行中',previousTurns:[],startedAt:now,lastAt:now,terminal:null};
  old.prepare('INSERT INTO native_sessions VALUES(?,?,?)').run('Codex','original',JSON.stringify(s));old.close();
  const read=new Engine(path,true);
  try{expect(read.readNativeSessions()[0]).toMatchObject(s);}finally{read.close();}
  const migrated=new Engine(path);
  try{expect(migrated.readNativeSessions()[0]).toMatchObject(s);expect(migrated.workspaceChanges().size).toBe(0);}finally{migrated.close();}
});

test('automatic discovery keeps identical DSH request IDs in different sessions independent',()=>{
  const db=new Engine(join(dir,'state.sqlite'));
  const original=readFileSync('verification/fixtures/dsh-approval.jsonl','utf8').trim().split('\n').map(s=>JSON.parse(s));
  const files: string[]=[];
  const frame=(rows:object[])=>zstdCompressSync(Buffer.from(rows.map(r=>JSON.stringify(r)).join('\n')+'\n'));
  for(const id of ['session-one','session-two']){
    const folder=join(dir,'sessions','project',id);mkdirSync(folder,{recursive:true});
    const path=join(folder,'session.v4.jsonl.zstd');files.push(path);
    writeFileSync(path,frame([{...original[0],id},...original.slice(1,5)]));
  }
  try {
    const monitor=new DshMonitor(db,undefined,join(dir,'sessions'));monitor.tick(now);
    expect(monitor.online().size).toBe(2);expect(db.snapshot().pendingQuestions).toHaveLength(2);
    appendFileSync(files[0],frame(original.slice(5)));monitor.tick(now+500);
    expect(db.snapshot().pendingQuestions.map(q=>q.session)).toEqual(['session-two']);
  } finally{db.close();}
});

test('public PNG and private results agree when tests are superseded by a new turn or a later edit',()=>{
  const work=runInNewContext(readFileSync('overview/result-status.js','utf8')+'\nWorkResults');
  const passed={...fact,kind:'result',text:'本次测试报告 4 项通过'};
  const s={turn:'t',facts:[passed]};
  expect(work.publicText(s,false)).toBe('4 项测试通过');
  for(const newer of [{...s,turn:'new'}, {...s,facts:[passed,{...fact,id:'change',at:now+1,text:'编辑 export.ts'}]}]){
    expect(work.publicText(newer,false)).toBe('');expect(work.listText(newer,false)).toContain('当前版本待复验');
  }
  const tested={...s,workspace:'/work/one',facts:[{...passed,startedAt:now-50}]};
  const edited={workspace:'/work/one',facts:[{...fact,at:now-10,text:'编辑 export.ts'}]};
  expect(work.publicText(tested,false,[edited])).toBe('');
  expect(work.publicText(tested,false,[{...edited,workspace:'/work/two'}])).toBe('4 项测试通过');
  const failed={...s,facts:[passed,{...fact,kind:'result',at:now+2,text:'运行测试未成功，退出码 1'}]};
  expect(work.publicText(failed,false)).toBe('');expect(work.listText(failed,false)).toContain('待复验');
});

test('the workspace edit remains newer than the tested input after the other session ages out and the service restarts',()=>{
  const path=join(dir,'changes.sqlite');
  let engine=new Engine(path);
  engine.replaceNativeSessions('Codex',[{client:'Codex',id:'writer',title:'编辑',startedAt:now,lastAt:now+2,
    openTurn:false,terminal:'done',previousTurns:[],activity:'结束',workspace:dir,facts:[{...fact,at:now+1,text:'编辑 export.ts'}]}]);
  engine.replaceNativeSessions('Codex',[]);engine.close();engine=new Engine(path);
  try {
    const previous={...fact,kind:'result',text:'本次测试报告 4 项通过'};
    const tested={turn:'t',workspace:dir,lastWorkspaceEditAt:engine.workspaceChanges().get(dir),facts:[previous]};
    const work=runInNewContext(readFileSync('overview/result-status.js','utf8')+'\nWorkResults');
    expect(tested.lastWorkspaceEditAt).toBe(now+1);expect(work.publicText(tested,false,[])).toBe('');
    expect(work.publicText({...tested,facts:[{...previous,at:now+3,startedAt:now+2}]},false,[])).toBe('4 项测试通过');
  } finally{engine.close();}
});

test('Claude transcript matches question identity, ignores partial lines, and preserves the last known pending session',()=>{
  mkdirSync(join(dir,'project'));
  const file=join(dir,'project','example.jsonl');
  const row=(n:number,type:string,message:object)=>JSON.stringify({type,message,uuid:'m'+n,sessionId:'example',cwd:dir,timestamp:new Date(now-1000+n).toISOString()})+'\n';
  const goal=row(1,'user',{role:'user',content:'检查导出'});
  const ask=row(2,'assistant',{role:'assistant',content:[{type:'tool_use',id:'q',name:'AskUserQuestion',input:{questions:[{question:'用哪份样本？'}]}}],stop_reason:'tool_use'});
  const reply=row(4,'user',{role:'user',content:[{type:'tool_result',tool_use_id:'q',content:'使用历史样本'}]});
  writeFileSync(file,goal+ask+row(3,'user',{content:[{type:'tool_result',tool_use_id:'other',content:'done'}]})+reply.slice(0,-1));
  const source=claudeSource(dir);
  const store=new Engine(join(dir,'monitor.sqlite'));
  try {
    const s=source(now).sessions[0];expect(s).toMatchObject({client:'Claude Code',workspace:dir,openTurn:true,questions:[{id:'q',text:'用哪份样本？'}]});
    expect(s.questions![0].answeredAt).toBeUndefined();
    store.replaceNativeSessions('Claude Code',[s]);store.replaceNativeSessions('Claude Code',[]);
    expect(nativeOverview(store,now,new Map([['Claude Code',true]]))[0]).toMatchObject({online:false,inCurrentView:true});
    appendFileSync(file,'\n'+row(5,'assistant',{content:[{type:'text',text:'已整理结果'}],stop_reason:'end_turn'}));
    const done=source(now).sessions[0];expect(done.questions![0].answeredAt).toBeTruthy();expect(done.terminal).toBe('done');
    store.replaceNativeSessions('Claude Code',[done]);expect(store.pendingNativeIds('Claude Code').size).toBe(0);
    store.replaceNativeSessions('Claude Code',[]);
    store.replaceNativeSessions('Claude Code',[s]);expect(store.pendingNativeIds('Claude Code').size).toBe(0);
    expect(store.readNativeSessions()[0].questions?.[0].answeredAt).toBe(done.questions![0].answeredAt);
  } finally {store.close();}
});

test('DSH keeps the pending session from its own unavailable journal across restart',()=>{
  const data=readFileSync('verification/fixtures/dsh-approval.jsonl','utf8').trim().split('\n').slice(0,5).join('\n')+'\n';
  const path=join(dir,'journal.zstd'),db=join(dir,'test.sqlite');
  writeFileSync(path,zstdCompressSync(Buffer.from(data)));
  let e=new Engine(db);
  const monitor=new DshMonitor(e,path);monitor.tick(now);expect(monitor.online().size).toBe(1);
  e.close();renameSync(path,path+'.old');e=new Engine(db);
  try {
    const restarted=new DshMonitor(e,path);restarted.tick(now);
    const view=dshOverview(e,now,restarted.online(),restarted.known());
    expect(view.sessions[0]).toMatchObject({online:false,questions:[{text:'DSH 等待你确认是否允许 Bash'}]});
    const other=new DshMonitor(e,join(dir,'different.zstd'));other.tick(now);
    expect(dshOverview(e,now,other.online(),other.known()).sessions).toEqual([]);
  } finally{e.close();}
});

test('a Claude user rejection closes only its matching prompt and keeps the reason',()=>{
  mkdirSync(join(dir,'project'));
  const line=(i:number,type:string,message:object)=>JSON.stringify({type,message,sessionId:'example',uuid:String(i),timestamp:new Date(now+i).toISOString()});
  const ask=(id:string)=>({type:'tool_use',id,name:'AskUserQuestion',input:{questions:[{question:'下一步？'}]}});
  writeFileSync(join(dir,'project','example.jsonl'),[
    line(0,'user',{content:'测试'}),line(1,'assistant',{content:[ask('first'),ask('other')],stop_reason:'tool_use'}),
    line(2,'user',{content:[{type:'tool_result',tool_use_id:'first',is_error:true,content:"The user doesn't want to proceed with this tool use."}]}),
  ].join('\n')+'\n');
  const qs=claudeSource(dir)(now+3).sessions[0].questions!;
  expect(qs[0]).toMatchObject({resolution:'dismissed',answeredAt:now+2});expect(qs[1].answeredAt).toBeUndefined();
});

test('late AI responses cannot replace newer evidence or reopen a closed question; invalid references fall back',async()=>{
  const callers: ((r:Response)=>void)[]=[];
  const fetcher=vi.fn(()=>new Promise<Response>(resolve=>callers.push(resolve)));
  const ai=new WorkAnalysis('http://localhost/model','test',undefined,fetcher);
  const base={id:'s',client:'Codex',turn:'t',inCurrentView:true,online:true,facts:[fact]};
  function result(text:string,ref:string){return Response.json({choices:[{message:{content:JSON.stringify({progress:text,attention:'progress',reason:'有记录',refs:[ref]})}}]});}
  try {
    expect(ai.observe({...base,questions:[{id:'q',turn:'t',at:now,text:'确认样本？'}]}).status).toBe('pending');
    expect(ai.observe(base).status).toBe('pending');
    callers[1](result('新的进展','e0'));await vi.waitFor(()=>expect(ai.observe(base).status).toBe('ready'));
    callers[0](result('旧问题','q0'));await Promise.resolve();
    expect(ai.observe(base).report?.progress).toBe('新的进展');
    const next={...base,turn:'t2',facts:[{...fact,turn:'t2'}]};
    ai.observe(next);callers[2](result('不受支持的结论','absent'));
    await vi.waitFor(()=>expect(ai.observe(next).status).toBe('unavailable'));
    expect(ai.observe(next).report).toBeUndefined();
  } finally {ai.close();}
});

test('artifact preview only opens recorded files under the task workspace',()=>{
  const root=join(dir,'work');mkdirSync(root);writeFileSync(join(root,'report.md'),'report');writeFileSync(join(dir,'outside.txt'),'private');
  symlinkSync(join(dir,'outside.txt'),join(root,'outside.txt'));
  const targets=new Map<string,FileTarget>();
  const files=artifactsFor({client:'Claude Code',id:'a',workspace:root,facts:[{...fact,kind:'result',files:['report.md','../outside.txt','outside.txt','.env']}]},targets);
  expect(files.map(f=>f.label)).toEqual(['report.md','outside.txt']);
  expect(readArtifact(targets.get(files[0].url.split('/').at(-1)!)!)?.data.toString()).toBe('report');
  expect(readArtifact(targets.get(files[1].url.split('/').at(-1)!)!)).toBeUndefined();
});
