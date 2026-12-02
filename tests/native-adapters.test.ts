import Database from 'better-sqlite3';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { codexSource } from '../src/codex.js';
import { scanZCode } from '../src/zcode.js';
import { Engine } from '../src/engine.js';
import { nativeOverview } from '../src/overview.js';

const now = 1795860000000;
let folder: string;

beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'shiftkat-native-test-')); });
afterEach(() => { rmSync(folder, { recursive: true, force: true }); });

function codexFixture() {
  const path = join(folder, 'state_5.sqlite');
  const db = new Database(path);
  const root = join(folder, 'sessions', '2026', '11', '26');
  mkdirSync(root, { recursive: true });
  db.exec(`
    CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, title TEXT, created_at INTEGER, updated_at INTEGER,
      created_at_ms INTEGER, updated_at_ms INTEGER, archived INTEGER, thread_source TEXT);
    CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT PRIMARY KEY);
  `);
  const journal = join(root, 'rollout-example.jsonl');
  db.prepare('INSERT INTO threads VALUES (?, ?, ?, NULL, NULL, ?, ?, 0, ?)').run(
    'example', journal, '我的 Codex 会话', now - 86_400_000, now - 2000, 'user');
  const line = (offset: number, type: string, payload: object) =>
    JSON.stringify({ timestamp: new Date(now + offset).toISOString(), type, payload }) + '\n';
  const start = line(-5000, 'session_meta', { id: 'example' }) +
    line(-3000, 'event_msg', { type: 'task_started', turn_id: 'current' });
  const finish = line(-1000, 'event_msg', { type: 'task_complete', turn_id: 'current' });
  return { db, path, journal, start, finish, line };
}

test('Codex follows an older rollout, waits for complete records, and matches completion by turn', () => {
  const { db, path, journal, start, finish, line } = codexFixture();
  try {
    writeFileSync(journal, start +
      line(-2500, 'event_msg', { type: 'task_complete', turn_id: 'previous' }) +
      line(-2000, 'response_item', { type: 'function_call', name: 'exec_command', arguments: 'private' }) +
      finish.slice(0, -1));
    const scan = codexSource(path);
    expect(scan(now)).toMatchObject({
      unreadable: 0, sessions: [{ id: 'example', openTurn: true, terminal: null, activity: 'Codex 请求运行 exec_command' }],
    });
    appendFileSync(journal, '\n');
    expect(scan(now).sessions[0]).toMatchObject({ openTurn: false, terminal: 'done', lastAt: now - 1000 });
  } finally {
    db.close();
  }
});

test('Codex reads concatenated compressed rollouts and retains explicit child relationships', () => {
  const { db, path, journal, start, finish } = codexFixture();
  try {
    const compressed = journal + '.zst';
    db.prepare('UPDATE threads SET rollout_path = ?').run(compressed);
    db.prepare('INSERT INTO thread_spawn_edges VALUES (?, ?)').run('main-thread', 'example');
    writeFileSync(compressed, Buffer.concat([zstdCompressSync(start), zstdCompressSync(finish)]));
    expect(codexSource(path)(now).sessions[0]).toMatchObject({ terminal: 'done', parentId: 'main-thread' });
  } finally {
    db.close();
  }
});

test('pairs tool results with their own call and keeps unanswered questions independent of running work', () => {
  const {db, path, journal, start, line} = codexFixture();
  const item = (ms: number, payload: object) => line(ms, 'response_item', payload);
  try {
    writeFileSync(journal,start + line(-2800,'turn_context',{cwd:'/projects/example'}) +
      line(-2750,'event_msg',{type:'user_message',message:'验证导出文件名'}) +
      item(-2700,{type:'function_call',name:'functions.request_user_input',call_id:'q1',
        arguments:JSON.stringify({questions:[{question:'是否使用旧样本？'}]})}) +
      item(-2500,{type:'function_call',name:'exec_command',call_id:'check',arguments:'{"cmd":"npm test"}'}) +
      item(-2000,{type:'function_call_output',call_id:'check',output:'Process exited with code 0\n Tests  6 passed (6)'}));
    const scan=codexSource(path);
    let s=scan(now).sessions[0];
    expect(s).toMatchObject({workspace:'/projects/example', openTurn:true,activity:'本次测试报告 6 项通过',
      questions:[{id:'q1',text:'是否使用旧样本？'}]});
    expect(s.questions![0].answeredAt).toBeUndefined();
    appendFileSync(journal,item(-1400,{type:'function_call_output',call_id:'q1',output:'{"answers":{"use":{"answers":["继续"]}}}'}));
    s=scan(now).sessions[0];expect(s.questions![0].answeredAt).toBe(now-1400);
    appendFileSync(journal,line(-1100,'event_msg',{type:'task_started',turn_id:'next'})+
      item(-900,{type:'function_call_output',call_id:'check',output:'Process exited with code 0\n Tests  88 passed'}));
    expect(scan(now).sessions[0].facts?.filter(f=>f.turn==='next')).toEqual([]);
  } finally {db.close();}
});

test('Codex desktop unwraps command evidence and resolves only the answered item of an asynchronous request',()=>{
  const {db,path,journal,start,line}=codexFixture();
  const item=(t:number,payload:object)=>line(t,'response_item',payload);
  const msg=(text:string)=>({type:'message',role:'user',content:[{type:'input_text',text}]});
  const reply='<send_user_message_question_reply>\n'+JSON.stringify([{questionItemId:JSON.stringify(['request_user_input_async','two',1]),answer:'保留'}])+'\n</send_user_message_question_reply>';
  try {
    writeFileSync(journal,start+item(-2500,msg('检查导出用例'))+
      item(-2400,{type:'custom_tool_call',name:'exec',call_id:'tool',input:'await tools.exec_command({cmd:"npm test"})'})+
      item(-2300,{type:'custom_tool_call_output',call_id:'tool',output:[{type:'input_text',text:'{"exit_code":0,"output":"Tests  8 passed (8)"}'}]})+
      item(-2200,{type:'function_call',name:'request_user_input_async',call_id:'two',arguments:JSON.stringify({questions:[{title:'公开什么？'},{title:'保留样本吗？'}]})})+
      item(-2100,{type:'function_call_output',call_id:'two',output:'{"accepted":true}'})+item(-2000,msg(reply)));
    const s=codexSource(path)(now).sessions[0];expect(s.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({kind:'goal',text:'检查导出用例'}),expect.objectContaining({kind:'result',text:'本次测试报告 8 项通过'}),
    ]));
    expect(s.questions?.map(q=>[q.id,q.answeredAt])).toEqual([['two#0',undefined],['two#1',now-2000]]);
  } finally{db.close();}
});

test('ZCode distinguishes a new running tool from the previous completed turn', () => {
  const path = join(folder, 'zcode.sqlite');
  const db = new Database(path);
  try {
    db.exec(`
      CREATE TABLE session (id TEXT, parent_id TEXT, title TEXT, time_created INTEGER, time_updated INTEGER,
        last_outcome TEXT, time_deleted INTEGER, time_archived INTEGER);
      CREATE TABLE session_runtime_presence (session_id TEXT);
      CREATE TABLE turn_usage (session_id TEXT, turn_id TEXT, started_at INTEGER, completed_at INTEGER, status TEXT);
      CREATE TABLE tool_usage (session_id TEXT, turn_id TEXT, tool_name TEXT, started_at INTEGER, completed_at INTEGER, status TEXT);
      CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    `);
    db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)').run(
      'example', 'parent-id', '我的 ZCode 会话', now - 70_000, now - 1000, 'completed');
    db.prepare('INSERT INTO session_runtime_presence VALUES (?)').run('example');
    db.prepare('INSERT INTO turn_usage VALUES (?, ?, ?, ?, ?)').run(
      'example', 'previous', now - 50_000, now - 6000, 'completed');
    db.prepare('INSERT INTO tool_usage VALUES (?, ?, ?, ?, NULL, ?)').run(
      'example', 'new', 'Bash', now - 2000, 'running');
    const result = scanZCode(path, now);
    expect(result.sessions[0]).toMatchObject({
      client: 'ZCode', parentId: 'parent-id', openTurn: true, terminal: null, activity: 'ZCode 正在运行 Bash',
    });
    db.exec(`
      ALTER TABLE turn_usage ADD COLUMN computed_total_tokens INTEGER;
      UPDATE turn_usage SET computed_total_tokens = 125;
      CREATE TABLE model_usage (session_id TEXT, turn_id TEXT, parent_user_message_id TEXT,
        completed_at INTEGER, computed_total_tokens INTEGER);
    `);
    expect(scanZCode(path, now).sessions[0].turnTokens).toBeUndefined();
    db.prepare('INSERT INTO model_usage VALUES (?, ?, ?, ?, ?)').run('example','new','u2',now-1200,35);
    db.prepare('INSERT INTO model_usage VALUES (?, ?, ?, ?, ?)').run('example','previous','u1',now-8000,125);
    expect(scanZCode(path, now).sessions[0]).toMatchObject({
      turnTokens: 35, previousTurns: [{ startedAt: now - 50_000, tokens: 125 }],
    });
    const engine = new Engine(join(folder, 'shiftkat.sqlite'));
    try {
      expect(engine.replaceNativeSessions('ZCode', result.sessions)).toBe(1);
      expect(engine.replaceNativeSessions('ZCode', result.sessions)).toBe(0);
      expect(nativeOverview(engine, now, new Map([['ZCode', true]])).at(0)).toMatchObject({
        state: 'running', inCurrentView: true,
      });
      db.prepare('INSERT INTO turn_usage VALUES (?, ?, ?, ?, ?, ?)').run(
        'example', 'new', now - 2000, now - 500, 'completed', 35);
      expect(scanZCode(path, now).sessions[0].turnTokens).toBe(35);
    db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)').run('next-user','example',now,now,'{"role":"user"}');
    const next=scanZCode(path,now).sessions[0];
    expect(next).toMatchObject({turn:'next-user',terminal:null,openTurn:true,awaitingActivity:true});
    expect(next.facts?.some(f=>f.kind==='result')).toBe(false);
    db.prepare('DELETE FROM message WHERE id = ?').run('next-user');
      engine.replaceNativeSessions('ZCode', scanZCode(path, now).sessions);
      expect(nativeOverview(engine, now, new Map([['ZCode', true]])).at(0)).toMatchObject({
        state: 'done', inCurrentView: false, withinLastHour: true,
      });
    } finally {
      engine.close();
    }
  } finally {
    db.close();
  }
});

test('Codex assigns cumulative deltas to turns, ignoring repeated and inherited snapshots', () => {
  const { db, path, journal, start, finish, line } = codexFixture();
  const tokens = (n: number, last: number) => line(-1800, 'event_msg', {
    type: 'token_count', info: { total_token_usage: { total_tokens: n }, last_token_usage: { total_tokens: last } },
  });
  try {
    writeFileSync(journal, start + tokens(900, 85) + tokens(1000, 100) + tokens(1000, 100) + tokens(1040, 40) + finish);
    const scan = codexSource(path);
    expect(scan(now).sessions[0]).toMatchObject({ turnTokens: 140, lastCallTokens: 40, previousTurns: [] });
    appendFileSync(journal, line(-800, 'event_msg', { type: 'task_started', turn_id: 'next' }) + tokens(1040, 40));
    const next = scan(now).sessions[0];
    expect(next.turnTokens).toBeUndefined();
    expect(next.previousTurns).toEqual([{ startedAt: now - 3000, tokens: 140 }]);
    appendFileSync(journal, tokens(1050, 10) + line(-500, 'event_msg', {
      type: 'token_count', info: null, rate_limits: { primary: { window_minutes: 300, used_percent: 0, resets_at: 1900000000 },
        secondary: { window_minutes: 10080, used_percent: 99, resets_at: 1901000000 } },
    }));
    expect(scan(now).sessions[0]).toMatchObject({ turnTokens: 10, lastCallTokens: 10, accountLimits: {
      observedAt: now - 500, windows: [{ minutes: 300, usedPercent: 0, resetsAt: 1900000000000 },
        { minutes: 10080, usedPercent: 99, resetsAt: 1901000000000 }],
    } });
    expect(codexSource(path)(now)).toEqual(scan(now));
  } finally { db.close(); }
});

test('Codex uses matched call footprint and capacity, with stable context episodes and explicit tool and turn clocks', () => {
  const {db,path,journal,start,line}=codexFixture();
  try {
    const sample=(offset:number,last:number,max?:number)=>line(offset,'event_msg',{type:'token_count',info:{
      total_token_usage:{total_tokens:9000000+offset},last_token_usage:{total_tokens:last},model_context_window:max}});
    writeFileSync(journal,start+sample(-2700,100)+sample(-2500,176000,200000)+
      line(-2300,'response_item',{type:'function_call',name:'exec_command',call_id:'c',arguments:'{"cmd":"ls"}'}));
    const scan=codexSource(path), first=scan(now).sessions[0];
    expect(first).toMatchObject({createdAt:now-86400000,turnStartedAt:now-3000,toolWait:{at:now-2300},contextWindow:{used:176000,level:'warning',raisedAt:now-2500}});
    appendFileSync(journal,sample(-1900,192000,200000)+sample(-1700,164000,200000)+sample(-1500,150000,200000));
    const middle=scan(now).sessions[0].contextWindow;
    expect(middle).toMatchObject({used:150000,level:'critical',raisedAt:now-1900,episodeAt:now-2500});
    expect(codexSource(path)(now).sessions[0].contextWindow).toEqual(middle);
    appendFileSync(journal,sample(-1400,120000,200000)+sample(-1300,175000,200000)+line(-1200,'response_item',{type:'function_call_output',call_id:'c',output:'done'}));
    const later=scan(now).sessions[0];
    expect(later.toolWait).toBeUndefined();
    expect(later.contextWindow).toMatchObject({level:'warning',episodeAt:now-1300});
    appendFileSync(journal,sample(-1100,177000)+line(-1000,'event_msg',{type:'task_complete',turn_id:'current'}));
    expect(scan(now).sessions[0]).toMatchObject({endedAt:now-1000,openTurn:false,contextWindow:{verified:false}});
  } finally {db.close();}
});
