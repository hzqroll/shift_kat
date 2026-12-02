import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import Database from 'better-sqlite3';
import { expect, test, vi } from 'vitest';
import { groundedConsequence, WorkAnalysis } from '../src/analysis.js';
import { artifactsFor } from '../src/artifact.js';
import { applyActionBrief, collectActionItems, type AttentionSession } from '../src/attention.js';
import { claudeSource } from '../src/claude.js';
import { codexSource } from '../src/codex.js';
import { scanDsh } from '../src/dsh.js';
import { Engine } from '../src/engine.js';
import { reviewRequest, type Fact, type WorkQuestion } from '../src/evidence.js';
import { recentWindow } from '../src/native-session.js';
import { dshOverview } from '../src/overview.js';
import { scanZCode } from '../src/zcode.js';

const now = 1_800_000_000_000;
const base: AttentionSession = {client:'Codex', id:'one', title:'登录兼容', turn:'t1', lastAt:now, online:true, state:'running'};
const q: WorkQuestion = {id:'q1', text:'旧入口保留 7 天还是 30 天？', at:now-100, turn:'t1'};
const items = (s: Partial<AttentionSession>) => collectActionItems([{...base,...s}],now);

test('a pending source question stays actionable while its agent is working, until its own answer', () => {
  const first = items({openTurn:true, questions:[q]})[0];
  expect(first).toMatchObject({kind:'decision', title:q.text, questionId:q.id, notifyEligible:true});
  expect(first.id).toMatch(/^[a-f0-9]{64}$/);
  const other = {...q,id:'other',at:now};
  const reopened = items({title:'新标题', questions:[{...q,text:'同一请求的新展示标题'}, other]});
  expect(reopened[0].id).toBe(first.id);
  expect(reopened[1].id).not.toBe(first.id);
  expect(items({id:'other-session',questions:[q]})[0].id).not.toBe(first.id);
  expect(items({questions:[{...q,answeredAt:now},other]}).map(i=>i.questionId)).toEqual(['other']);
  expect(items({questions:[{...q,resolution:'dismissed'}]})).toEqual([]);
  expect(items({online:false,questions:[q]})).toEqual([]);
  expect(items({questions:[{...q,at:now+1000}]})).toEqual([]);
  expect(items({turn:'t2',questions:[{...q,at:now-recentWindow}]})).toMatchObject([{kind:'decision',notifyEligible:false}]);
  expect(items({state:'done',questions:[{...q,mode:'blocking'}]})).toEqual([]);
  expect(items({client:'DSH',state:'waiting',ended:true,questions:[q]})).toEqual([]);
  expect(items({turn:'t2',questions:[{...q,mode:'blocking'}]})).toEqual([]);
  expect(items({state:'done',questions:[{...q,mode:'async'}]})).toMatchObject([{kind:'decision'}]);
});

test('the native permission and provided options take precedence over a placeholder reason', () => {
  const approval = {...q,text:'DSH 等待你确认是否允许 Bash',reason:'示例'};
  expect(items({client:'DSH',questions:[approval]})[0]).toMatchObject({title:'允许 DSH 运行 Bash 吗？',
    context:'用途未说明，请到 DSH 核对后决定。',actionLabel:'查看会话位置'});
  expect(items({client:'DSH',questions:[{...approval,reason:'示例 · 读取历史样本验证附件文件名'}]})[0].context)
    .toBe('读取历史样本验证附件文件名');
  expect(items({questions:[{...q, text:'旧入口保留多久？',options:['7 天','30 天']}]})[0])
    .toMatchObject({options:['7 天','30 天'],context:'可选「7 天」或「30 天」。'});
});

test('a long native prompt leads with its complete decision and preserves conditions in the original', () => {
  const long = '我们已经整理了兼容方案。' + '团队正在核对不同版本的登录记录。'.repeat(5) + q.text;
  expect(items({questions:[{...q,text:long}]})[0]).toMatchObject({title:q.text,originalQuestion:long});
  const conditional = '这一项只有在旧客户端无法更新时才适用。' + '此前已经整理了版本使用记录。'.repeat(5) + q.text;
  expect(items({questions:[{...q,text:conditional}]})[0].title).not.toBe(q.text);
});

test('an optional model consequence changes only the explanation of its own current decision', async () => {
  const login = {...q,id:'private-question',options:['7 天','30 天'],reason:'旧入口的兼容期限由你决定。'};
  const shell = {...q,id:'private-approval',text:'DSH 等待你确认是否允许 Bash',reason:'示例'};
  const session = {...base,id:'private-session',client:'DSH',inCurrentView:true,questions:[login,shell]};
  const consequence = '你的选择决定旧入口保留多久。';
  const requests: string[] = [];
  const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    requests.push(String(init?.body));
    return Response.json({choices:[{message:{content:JSON.stringify({progress:'整理登录兼容',attention:'progress',reason:'有原生提问',
      refs:['q0','q1'],briefs:[{ref:'q0',consequence},{ref:'q1',consequence:'允许在生产环境执行命令。'}]})}}]});
  });
  const model = new WorkAnalysis('https://mock.invalid','fixture',undefined,fetcher);
  const off = new WorkAnalysis('','',undefined,fetcher);
  const native = collectActionItems([session],now);
  const original = native.find(i=>i.questionId===login.id)!;
  const permission = native.find(i=>i.questionId===shell.id)!;
  try {
    expect(applyActionBrief(original,off.observe(session))).toBe(original);
    expect(fetcher).not.toHaveBeenCalled();
    expect(applyActionBrief(original,model.observe(session))).toBe(original);
    await vi.waitFor(()=>expect(model.observe(session).status).toBe('ready'));
    const ready = model.observe(session);
    const improved = applyActionBrief(original,ready);
    expect(improved).toEqual({...original, context:consequence,nativeContext:original.context,briefRef:'q0'});
    expect(applyActionBrief(permission,ready)).toBe(permission);
    for (const invented of ['旧入口将保留 90 天。','旧入口将保留 7 天。','你的选择决定是否删除生产数据。','整个团队停工。']) {
      const view = {...ready,report:{...ready.report!,briefs:[{ref:'q0',consequence:invented}]}};
      expect(applyActionBrief(original,view)).toBe(original);
    }
    expect(groundedConsequence('会删除旧用户数据。',{...q,text:'是否更新登录期限？',reason:'不会删除旧用户数据。'})).toBe(false);
    expect(applyActionBrief({...original,sessionId:'elsewhere'},ready).context).toBe(original.context);
    expect(applyActionBrief({...original,originalQuestion:'新问题？'},ready).context).toBe(original.context);
    expect(applyActionBrief({...original,options:['14 天','90 天']},ready).context).toBe(original.context);
    expect(applyActionBrief(improved,off.observe(session))).toEqual(original);
    const next = {...session,questions:[{...login,id:'replacement-id'},shell]};
    expect(model.observe(next).status).toBe('pending');
    expect(applyActionBrief(collectActionItems([next],now).find(i=>i.questionId==='replacement-id')!,ready).briefRef).toBeUndefined();
    expect(requests[0]).not.toMatch(/private-(?:session|question|approval)/);
    expect(requests[0]).toContain('30 天');
  } finally { model.close(); off.close(); }
});

test('only an explicit unrecovered terminal failure interrupts; a historical stop stays quiet', () => {
  const stop = {id:'native-stop',turn:'t1',at:now-500,reason:'请求超时'};
  expect(items({state:'error',stopped:stop})[0]).toMatchObject({kind:'stopped',title:'请求超时，本轮已停止'});
  expect(items({state:'error'})).toEqual([]);
  expect(items({state:'running',openTurn:true,stopped:stop})).toEqual([]);
  expect(items({state:'error',stopped:{...stop,turn:'old'}})).toEqual([]);
  expect(items({state:'error',online:false,stopped:stop})).toEqual([]);
  expect(items({state:'error',stopped:{...stop,at:now-recentWindow}})[0].notifyEligible).toBe(false);
  expect(items({state:'running',facts:[{id:'retry',at:now,turn:'t1',kind:'action',text:'正在重试同一项测试'}]})).toEqual([]);
});

test('review needs an explicit handoff and its readable artifact from the current turn', () => {
  const send: Fact = {id:'final',kind:'note',turn:'t1',at:now-50,text:'请审阅报告 report.md',handoff:true};
  const file = {label:'report.md',url:'/api/artifacts/report',at:now-100,turn:'t1',available:true};
  const s = {state:'done',facts:[send],artifacts:[file]};
  expect(items(s)[0]).toMatchObject({kind:'review',title:'请审阅「report.md」',actionLabel:'打开交付文件',artifactUrl:file.url});
  expect(items({...s, facts:[{...send,text:'已完成',handoff:undefined}]})).toEqual([]);
  expect(items({...s, facts:[{...send,text:'请审阅旧版 old-report.md'}]})).toEqual([]);
  expect(items({...s, facts:[{...send,text:'请验收'}]})).toEqual([]);
  expect(items({...s, artifacts:[{...file,available:false}]})).toEqual([]);
  expect(items({...s, artifacts:[{...file,at:now}]})).toEqual([]);
  expect(items({...s, artifacts:[{...file,modifiedAt:now}]})).toEqual([]);
  expect(items({...s,lastWorkspaceEditAt:now})).toEqual([]);
  expect(items({...s, artifacts:[{...file,modifiedAt:now-100}],lastWorkspaceEditAt:now})).toHaveLength(1);
  expect(items({...s, turn:'next'})).toEqual([]);
  expect(items({...s, openTurn:true})).toEqual([]);
  expect(items({...s,online:false})).toEqual([]);
  expect(reviewRequest('如果检查通过，请验收 report.md。')).toBeUndefined();
  expect(reviewRequest('> 请验收 report.md\n当前没做完。')).toBeUndefined();
  expect(reviewRequest('文件在 report.md。请验收。')).toContain('report.md');
});

test('Claude keeps each option and resolves the matching question, then verifies the handed-off file', () => {
  const root = mkdtempSync(join(tmpdir(),'shiftkat-ask-'));
  try {
    const dir = join(root,'project');
    mkdirSync(dir);
    const file = join(dir,'session.jsonl');
    const liveNow = Date.now();
    let seq = 0;
    const record = (type:string,message:object,extra:object={}) => {
      seq++;
      appendFileSync(file, JSON.stringify({type,message,uuid:'msg'+seq,timestamp:new Date(liveNow-100+seq).toISOString(),
        sessionId:'session',cwd:dir,...extra})+'\n');
    };
    const read = claudeSource(root);
    const live = () => {
      const session = read(liveNow).sessions[0];
      return collectActionItems([{...session, state:session.terminal ?? 'running', online:true, artifacts:artifactsFor(session,new Map())}],liveNow);
    };
    record('user',{content:'准备发布说明'});
    record('assistant',{content:[{type:'tool_use',id:'call',name:'AskUserQuestion',input:{questions:[
      {question:'旧入口保留多久？',options:[{label:'7 天',description:'保留一周'},{label:'30 天'}]},
      {question:'告知哪些用户？',options:[{label:'旧版用户'},{label:'所有用户'}]}]}}]});
    expect(Object.fromEntries(live().map(a=>[a.questionId,a.options]))).toEqual({
      call:['7 天','30 天'], 'call#1':['旧版用户','所有用户'],
    });
    expect(live().find(a=>a.questionId==='call')?.optionDescriptions).toEqual({'7 天':'保留一周'});
    record('user',{content:[{type:'tool_result',tool_use_id:'call',content:'保留 7 天'}]},
      {toolUseResult:{answers:{'旧入口保留多久？':'7 天'}}});
    expect(live().map(a=>a.questionId)).toEqual(['call#1']);
    record('user',{content:[{type:'tool_result',tool_use_id:'call',is_error:true,content:'The user declined this tool.'}]});
    expect(live()).toEqual([]);
    record('assistant',{content:[{type:'tool_use',id:'write',name:'Write',input:{file_path:join(dir,'report.md')}}]});
    writeFileSync(join(dir,'report.md'),'交付文件');
    const written = new Date(liveNow-100+seq);
    utimesSync(join(dir,'report.md'),written,written);
    record('user',{content:[{type:'tool_result',tool_use_id:'write',content:'已写入'}]});
    record('assistant',{content:[{type:'text',text:'交付文件是 report.md。请审阅。'}],stop_reason:'end_turn'});
    expect(live()).toMatchObject([{kind:'review',title:'请审阅「report.md」'}]);
    renameSync(join(dir,'report.md'), join(dir,'archived.md'));
    expect(live()).toEqual([]);
    record('user',{content:'运行发布检查'});
    record('assistant',{content:[{type:'text',text:'API Error: connection reset'}]},{isApiErrorMessage:true});
    expect(live()).toMatchObject([{kind:'stopped',title:'连接失败，本轮已停止'}]);
    record('assistant',{content:[{type:'tool_use',id:'retry',name:'Bash',input:{command:'npm test'}}]});
    expect(live()).toEqual([]);
  } finally { rmSync(root,{force:true,recursive:true}); }
});

test('DSH keeps a deferred Bash approval outstanding and reports a failure only at its own terminal event', () => {
  const root = mkdtempSync(join(tmpdir(),'shiftkat-dsh-stopped-'));
  const engine = new Engine(join(root,'state.sqlite'));
  try {
    const path = join(root,'journal.zstd');
    const records = readFileSync('verification/fixtures/dsh-approval.jsonl','utf8').trim().split('\n').map(line => JSON.parse(line));
    const checked = records.at(-1).time + 100;
    const scan = (count: number) => {
      const data = records.slice(0,count).map(record => JSON.stringify(record)).join('\n')+'\n';
      writeFileSync(path,zstdCompressSync(Buffer.from(data)));
      scanDsh(engine,path);
      const sessions = dshOverview(engine,checked,true).sessions.map(s => ({...s,client:'DSH'}));
      return collectActionItems(sessions,checked);
    };
    const first = scan(5)[0];
    expect(first).toMatchObject({title:'允许 DSH 运行 Bash 吗？',notifyEligible:true});
    expect(scan(6).map(a=>a.id)).toEqual([first.id]);
    expect(scan(7)).toEqual([]);
    records.at(-1).data.reason = {kind:'error',message:'Request timed out'};
    expect(scan(8)).toMatchObject([{kind:'stopped',title:'请求超时，本轮已停止'}]);
  } finally { engine.close(); rmSync(root,{recursive:true,force:true}); }
});

test('a resumed ZCode tool with retry_count takes precedence over its previous failed turn', () => {
  const root = mkdtempSync(join(tmpdir(),'shiftkat-zcode-stopped-'));
  const path = join(root,'zcode.sqlite');
  const db = new Database(path);
  try {
    db.exec(`
      CREATE TABLE session (id TEXT, parent_id TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, last_outcome TEXT, time_deleted INTEGER, time_archived INTEGER);
      CREATE TABLE session_runtime_presence (session_id TEXT);
      CREATE TABLE turn_usage (session_id TEXT, turn_id TEXT, started_at INTEGER, completed_at INTEGER, status TEXT);
      CREATE TABLE tool_usage (session_id TEXT, turn_id TEXT, tool_name TEXT, started_at INTEGER, completed_at INTEGER, status TEXT, retry_count INTEGER);
      CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
      INSERT INTO session_runtime_presence VALUES ('s');
    `);
    db.prepare('INSERT INTO session VALUES (?,NULL,?,?,?, ?,NULL,NULL)').run('s','同步队列',now-1000,now-100,'error');
    db.prepare('INSERT INTO turn_usage VALUES (?,?,?,?,?)').run('s','old',now-1000,now-200,'error');
    const current = () => {
      const s = scanZCode(path,now).sessions[0];
      return collectActionItems([{...s,state:s.terminal ?? 'running',online:true}],now);
    };
    expect(current()).toMatchObject([{kind:'stopped'}]);
    db.prepare('INSERT INTO tool_usage VALUES (?,?,?,?,NULL,?,?)').run('s','new','Bash',now-100,'running',1);
    expect(scanZCode(path,now).sessions[0].activity).toBe('正在重试 Bash');
    expect(current()).toEqual([]);
  } finally { db.close(); rmSync(root,{recursive:true,force:true}); }
});

test('Codex can keep asynchronous questions, stop a failed turn, and hand off an explicitly named artifact', () => {
  const root = mkdtempSync(join(tmpdir(),'shiftkat-codex-handoff-'));
  const index = join(root,'index.sqlite');
  const db = new Database(index);
  try {
    const dir = join(root,'sessions');
    mkdirSync(dir);
    const jsonl = join(dir,'rollout-fixture.jsonl');
    db.exec(`
      CREATE TABLE threads (id TEXT, rollout_path TEXT, title TEXT, created_at INTEGER, updated_at INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER, archived INTEGER, thread_source TEXT);
      CREATE TABLE thread_spawn_edges (child_thread_id TEXT, parent_thread_id TEXT);
    `);
    db.prepare('INSERT INTO threads VALUES (?,?,?,NULL,NULL,?,?,0,NULL)').run('s',jsonl,'登录兼容',now-200,now-100);
    let at = now-200;
    const record = (type:string,payload:object) =>
      appendFileSync(jsonl,JSON.stringify({timestamp:new Date(++at).toISOString(),type,payload})+'\n');
    const source = codexSource(index,dir);
    const current = () => {
      const s = source(now).sessions[0];
      return collectActionItems([{...s,state:s.terminal ?? 'running',online:true,artifacts:artifactsFor(s,new Map())}],now);
    };
    record('session_meta',{id:'s',cwd:root});
    record('event_msg',{type:'task_started',turn_id:'first'});
    for (const name of ['request_user_input','request_user_input_async'])
      record('response_item',{type:'function_call',name,call_id:name,arguments:JSON.stringify({questions:[{question:'保留多久？',options:['7 天','30 天']}]})});
    record('event_msg',{type:'turn_aborted',turn_id:'first',reason:'interrupted'});
    expect(current()).toMatchObject([{kind:'decision',questionId:'request_user_input_async',options:['7 天','30 天']}]);
    record('event_msg',{type:'task_started',turn_id:'second'});
    record('event_msg',{type:'task_complete',turn_id:'second',status:'failed',error:{message:'ETIMEDOUT'}});
    expect(current().map(i=>i.kind)).toEqual(['decision','stopped']);
    record('event_msg',{type:'task_started',turn_id:'third'});
    record('response_item',{type:'custom_tool_call',name:'apply_patch',call_id:'edit',input:'*** Add File: delivery.md'});
    writeFileSync(join(root,'delivery.md'),'交付内容');
    utimesSync(join(root,'delivery.md'),new Date(at),new Date(at));
    record('response_item',{type:'custom_tool_call_output',call_id:'edit',output:'{"exit_code":0,"output":"file written"}'});
    record('event_msg',{type:'task_complete',turn_id:'third',last_agent_message:'请验收 delivery.md。'});
    expect(current()).toMatchObject([{kind:'decision'},{kind:'review',title:'请验收「delivery.md」'}]);
  } finally { db.close(); rmSync(root,{recursive:true,force:true}); }
});
