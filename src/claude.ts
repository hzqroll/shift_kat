import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { addFact, argumentsObject, closingQuestion, contentText, excerpt, failureReason, outputText, registerQuestions,
  reviewRequest, toolAction, workspacePath, writtenFiles } from './evidence.js';
import { recentWindow, type NativeScan, type NativeSession } from './native-session.js';

function filesIn(root: string) {
  const files: string[] = [];
  for (const project of readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const dir = join(root, project.name);
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (item.isFile() && item.name.endsWith('.jsonl')) files.push(join(dir, item.name));
      if (!item.isDirectory()) continue;
      const subdir = join(dir, item.name, 'subagents');
      try {
        for (const child of readdirSync(subdir, { withFileTypes: true })) {
          if (child.isFile() && /^agent-.+\.jsonl$/.test(child.name)) files.push(join(subdir, child.name));
        }
      } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    }
  }
  return files;
}

function transcript(path: string): NativeSession | undefined {
  if (statSync(path).size > 64 * 1024 * 1024) throw new Error('Claude transcript exceeds the scan limit');
  const input = readFileSync(path, 'utf8');
  const fileId = basename(path, '.jsonl');
  const child = fileId.startsWith('agent-');
  const s: NativeSession = { client: 'Claude Code', id: fileId, title: '', startedAt: 0, lastAt: 0, previousTurns: [],
    activity: '已读到会话记录', openTurn: false, terminal: null, facts: [], questions: [] };
  const calls = new Map<string, {action: string; files: string[]; at:number; human:boolean}>();
  for (const line of input.slice(0, input.lastIndexOf('\n') + 1).split('\n')) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    if (!child && r.sessionId && r.sessionId !== fileId) continue;
    if (r.type === 'ai-title' || r.type === 'custom-title') {
      s.title = excerpt(r.customTitle ?? r.aiTitle) || s.title;
      continue;
    }
    if (!['user','assistant'].includes(r.type) || r.isMeta) continue;
    const at = Date.parse(r.timestamp);
    if (!Number.isFinite(at) || !r.message || !r.uuid) continue;
    if (!s.createdAt && r.parentUuid === null && !r.isCompactSummary && r.type === 'user') s.createdAt = at;
    if (child && r.sessionId) { s.parentId = r.sessionId; s.relation = 'spawn'; s.id = r.sessionId + '/' + fileId; }
    s.workspace = workspacePath(r.cwd) ?? s.workspace;
    s.lastAt = Math.max(s.lastAt, at);
    const blocks = Array.isArray(r.message.content) ? r.message.content : [];
    const results = blocks.filter((b: {type?: string}) => b.type === 'tool_result');
    if (r.type === 'user' && !results.length) {
      const goal = contentText(r.message.content);
      if (!goal || goal.startsWith('<')) continue;
      s.turn = r.uuid;
      s.reviewHint = undefined;
      s.stopped = undefined;
      s.turnStartedAt = s.startedAt = at;
      s.endedAt = undefined;
      calls.clear();
      s.openTurn = true;
      s.terminal = null;
      s.title ||= excerpt(goal, 80);
      s.activity = '正在处理本轮任务';
      addFact(s.facts!, { id: r.uuid, at, turn: r.uuid, kind: 'goal', text: goal });
    }
    const turn = s.turn ?? 'unknown';
    for (const result of results) {
      const answers = argumentsObject(r.toolUseResult?.answers);
      const structured = Object.keys(answers).length > 0;
      const declined = result.is_error && /(?:the user (?:doesn't want to proceed|rejected|declined|cancelled|canceled)|user (?:rejected|declined) (?:this|the) tool)/i.test(outputText(result.content));
      for (const q of s.questions!.filter(q => (q.callId ?? q.id) === result.tool_use_id && q.answeredAt === undefined)) {
        if (declined) { q.answeredAt = at; q.resolution = 'dismissed'; }
        else if (!result.is_error && (!structured || Object.hasOwn(answers,q.text) || Object.hasOwn(answers,q.field ?? ''))) q.answeredAt = at;
      }
      const call = calls.get(result.tool_use_id);
      if (!call) continue;
      s.activity = call.action + (result.is_error ? '，工具返回错误' : '，已收到结果');
      addFact(s.facts!, { id: result.tool_use_id + '/result', turn, at, kind: 'result', text: s.activity,
        ...(call.action === '运行测试' ? {testStage:'result'} : {}),
        ...(!result.is_error && call.files.length ? {files: call.files} : {}) });
      if (!result.is_error && call.files.length) s.lastWorkspaceEditAt=at;
      calls.delete(result.tool_use_id);
    }
    if (r.type !== 'assistant') continue;
    if (!r.isApiErrorMessage && s.stopped) { s.stopped = undefined; s.openTurn = true; s.terminal = null; }
    for (const block of blocks) {
      if (block.type !== 'tool_use' || !block.id || typeof block.name !== 'string') continue;
      const args = argumentsObject(block.input);
      const action = toolAction(block.name, args) || '调用 ' + excerpt(block.name);
      calls.set(block.id, {action, at, human:block.name === 'AskUserQuestion', files: writtenFiles(block.name, args)});
      if (action.startsWith('编辑 ')) s.lastWorkspaceEditAt=at;
      s.activity = action;
      s.openTurn = true;
      s.terminal = null;
      addFact(s.facts!, { id: block.id, turn, at, kind: 'action', text: action,
        ...(action==='运行测试'?{testStage:'start'}:{}) });
      if (block.name === 'AskUserQuestion') registerQuestions(s.questions!, block.id, args, turn, at, 'Claude Code');
    }
    if (r.isApiErrorMessage || ['end_turn','stop_sequence'].includes(r.message.stop_reason)) {
      s.openTurn = false;
      s.endedAt = at;
      s.terminal = r.isApiErrorMessage ? 'error' : 'done';
      s.activity = r.isApiErrorMessage ? 'Claude Code 记录请求失败' : '这一轮已结束';
      if (r.isApiErrorMessage) {
        const reason = failureReason(r.error?.message ?? r.error ?? outputText(r.message.content));
        s.stopped = {id:r.uuid, turn, at, ...(reason ? {reason} : {})};
      }
      const note = !r.isApiErrorMessage && contentText(r.message.content);
      if (note) addFact(s.facts!, { id: r.uuid, turn, at, kind: 'note', text: note });
      const handoff = !r.isApiErrorMessage && reviewRequest(outputText(r.message.content));
      if (handoff) addFact(s.facts!, {id:r.uuid+'/handoff',turn,at,kind:'note',text:handoff,handoff:true});
      s.reviewHint = r.isApiErrorMessage ? undefined : closingQuestion(outputText(r.message.content));
      if (s.reviewHint) addFact(s.facts!, {id:r.uuid+'/last-question',turn,at,kind:'note',text:s.reviewHint});
    }
  }
  if (!s.lastAt) return;
  s.title ||= 'Claude Code · ' + fileId.slice(0, 12);
  const pending = s.openTurn && [...calls.values()].find(call => !call.human);
  if (pending) s.toolWait = {at:pending.at, label:pending.action};
  if (s.openTurn) s.endedAt = undefined;
  s.startedAt ||= s.lastAt;
  return s;
}

export function claudeSource(root: string) {
  const cache = new Map<string, { signature: string; session?: NativeSession }>();
  return (now: number, pending = new Set<string>()): NativeScan => {
    const sessions: NativeSession[] = [];
    let unreadable = 0;
    const retained = new Set<string>();
    for (const file of filesIn(root)) {
      const previous = cache.get(file);
      try {
        const stat = statSync(file);
        const nativeId = basename(dirname(file)) === 'subagents' ?
          basename(dirname(dirname(file)))+'/'+basename(file,'.jsonl') : basename(file,'.jsonl');
        if (stat.mtimeMs <= now - recentWindow && !previous?.session?.questions?.some(q => q.answeredAt === undefined)
            && !pending.has(nativeId) && !pending.has(previous?.session?.id ?? '')) continue;
        retained.add(file);
        const signature = [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('/');
        const session = previous?.signature === signature ? previous.session : transcript(file);
        cache.set(file, { signature, session });
        if (session) sessions.push(session);
      } catch { unreadable++; if (previous?.session) sessions.push({...previous.session, observedOffline: true}); }
    }
    for (const file of cache.keys()) if (!retained.has(file)) cache.delete(file);
    return { sessions, unreadable };
  };
}
