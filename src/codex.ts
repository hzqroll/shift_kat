import Database from 'better-sqlite3';
import { closeSync, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { decodeCompleteFrames } from './zstd-frames.js';
import { displayLabel, recentWindow, type NativeScan } from './native-session.js';
import { sampleContext, tokenCount, type ContextWindow, type AccountLimits, type LimitWindow, type TurnUsage } from './usage.js';
import { addFact, applyAsyncAnswers, argumentsObject, closingQuestion, codexWorkAction, contentText, excerpt, failureReason, outputText,
  registerQuestions, reviewRequest, toolResult, workspacePath, writtenFiles,
  type Fact, type WorkQuestion, type WorkStop } from './evidence.js';

interface CodexThread {
  id: string;
  rollout_path: string;
  title: string | null;
  created: number;
  updated: number;
  parent: string | null;
}

interface RolloutState {
  id?: string;
  lastTotal?: number;
  contextWindow?: ContextWindow;
  endedAt?: number;
  turnTokens?: number;
  lastCallTokens?: number;
  previousTurns: TurnUsage[];
  accountLimits?: AccountLimits;
  lastTurn?: string;
  open: boolean;
  terminal: 'done' | 'error' | null;
  startedAt: number;
  lastAt: number;
  activity: string;
  workspace?: string;
  facts: Fact[];
  questions: WorkQuestion[];
  calls: Map<string, {action: string; files: string[]; signature: string; startedAt: number; tool?: string}>;
  lastFailed?: string;
  finalHandoff?: string;
  stopped?: WorkStop;
  reviewHint?: string;
  lastWorkspaceEditAt?: number;
}

interface CachedRollout {
  key: string;
  size: number;
  modified: number;
  offset: number;
  tail: Buffer;
  state: RolloutState;
}

function readLimitWindow(value: unknown): LimitWindow[] {
  if (!value || typeof value !== 'object') return [];
  const { window_minutes, used_percent, resets_at } = value as Record<string, unknown>;
  if (!tokenCount(window_minutes) || !window_minutes || typeof used_percent !== 'number' ||
      !Number.isFinite(used_percent) || used_percent < 0 || used_percent > 100 ||
      !tokenCount(resets_at) || !resets_at || !Number.isSafeInteger(resets_at * 1000)) return [];
  return [{ minutes: window_minutes, usedPercent: used_percent, resetsAt: resets_at * 1000 }];
}

function applyLine(state: RolloutState, line: string) {
  const record = JSON.parse(line);
  if (!record || typeof record !== 'object' || !record.payload || typeof record.payload !== 'object') return;
  const { type, payload } = record;
  const at = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
  if (!Number.isFinite(at)) return;
  if (type === 'session_meta') {
    if (typeof payload.id === 'string') state.id = payload.id;
    state.workspace = workspacePath(payload.cwd) ?? state.workspace;
    return;
  }
  if ((type === 'compacted' || type === 'event_msg' && payload.type === 'context_compacted') && state.contextWindow)
    state.contextWindow = {...state.contextWindow, verified:false};
  if (type === 'turn_context') state.workspace = workspacePath(payload.cwd) ?? state.workspace;
  if (type === 'event_msg' && payload.type === 'token_count') {
    const quota = payload.rate_limits;
    if (quota && (quota.limit_id == null || quota.limit_id === 'codex')) {
      const windows = [quota.primary, quota.secondary].flatMap(readLimitWindow);
      if (windows.length) state.accountLimits = { observedAt: at, windows };
    }
    const total = payload.info?.total_token_usage?.total_tokens;
    const last = payload.info?.last_token_usage?.total_tokens;
    if (payload.info) {
      const previous = state.contextWindow;
      state.contextWindow = sampleContext(previous,last,payload.info.model_context_window,at);
      if (state.open && state.contextWindow?.verified && (last !== previous?.used || state.contextWindow.capacity !== previous?.capacity))
        state.lastAt = Math.max(state.lastAt,at);
    }
    if (tokenCount(total)) {
      // Repeated cumulative snapshots also occur after compaction and at turn boundaries.
      const previous = state.lastTotal;
      state.lastTotal = total;
      if (state.open && total !== previous) {
        const delta = previous !== undefined && total >= previous ? total - previous
          : total === last ? total : undefined;
        if (tokenCount(delta)) state.turnTokens = (state.turnTokens ?? 0) + delta;
        if (tokenCount(delta) && tokenCount(last)) state.lastCallTokens = last;
        state.lastAt = Math.max(state.lastAt, at);
      }
    }
    return;
  }
  if (type === 'event_msg' && typeof payload.turn_id === 'string') {
    if (payload.type === 'task_started' && payload.turn_id !== state.lastTurn) {
      if (state.turnTokens !== undefined) {
        state.previousTurns.push({ startedAt: state.startedAt, tokens: state.turnTokens });
      }
      state.turnTokens = undefined;
      state.lastCallTokens = undefined;
      state.open = true;
      state.lastTurn = payload.turn_id;
      state.calls.clear();
      state.lastFailed = undefined;
      state.finalHandoff = undefined;
      state.stopped = undefined;
      state.reviewHint = undefined;
      state.endedAt = undefined;
      state.startedAt = at;
      state.lastAt = Math.max(state.lastAt, at);
      state.terminal = null;
      state.activity = 'Codex 已开始这一轮';
    } else if (['task_complete', 'turn_aborted'].includes(payload.type) && payload.turn_id === state.lastTurn) {
      state.open = false;
      state.endedAt = at;
      state.lastAt = Math.max(state.lastAt, at);
      const outcome = payload.status ?? payload.outcome ?? payload.reason?.kind ?? payload.reason;
      const failed = outcome === 'failed' || outcome === 'error';
      state.terminal = failed ? 'error' : 'done';
      state.activity = failed ? 'Codex 记录本轮失败' : payload.type === 'turn_aborted' ? '这一轮已中止' : '这一轮已结束';
      if (failed) {
        const reason = failureReason(payload.error?.message ?? payload.message ?? payload.reason?.message);
        state.stopped = {id:payload.turn_id+'/failure', turn:payload.turn_id, at, ...(reason ? {reason} : {})};
      } else if (payload.type === 'task_complete') {
        const handoff = typeof payload.last_agent_message === 'string' ?
          reviewRequest(payload.last_agent_message) : state.finalHandoff;
        if (handoff) addFact(state.facts, {id:payload.turn_id+'/handoff',turn:payload.turn_id,at,kind:'note',text:handoff,handoff:true});
      }
    }
  }
  const turn = state.lastTurn ?? 'unknown';
  const add = (id: string, kind: Fact['kind'], text: string) => addFact(state.facts, { id, turn, at, kind, text });
  if (type === 'event_msg' && payload.type === 'user_message' ||
      type === 'response_item' && payload.type === 'message' && payload.role === 'user') {
    const value = payload.message ?? payload.content;
    if (applyAsyncAnswers(state.questions,value,at)) return;
    const goal = contentText(value);
    if (state.open && goal && !/^(?:<|# (?:AGENTS\.md|Environment|Instructions))/i.test(goal) &&
        !state.facts.some(f => f.kind === 'goal' && f.turn === turn)) add('goal', 'goal', goal);
  }
  if (state.open && type === 'response_item' &&
      ['function_call', 'custom_tool_call', 'function_call_output', 'custom_tool_call_output', 'message'].includes(payload.type)) {
    state.lastAt = Math.max(state.lastAt, at);
    if (['function_call', 'custom_tool_call'].includes(payload.type) && typeof payload.name === 'string') {
      state.activity = `Codex 请求运行 ${displayLabel(payload.name, '工具')}`;
      const name = payload.name.split('.').at(-1);
      const args = argumentsObject(payload.arguments);
      const files = writtenFiles(name,args,payload.input);
      const action = codexWorkAction(name,args,payload.input) ||
        (files.length ? '编辑 '+files.slice(0,3).map(f=>basename(f)).join('、') : '');
      const call = typeof payload.call_id === 'string' ? payload.call_id : undefined;
      const signature = JSON.stringify([name,args.cmd ?? args.command ?? payload.input ?? '']);
      if (action) state.activity = action === '运行测试' && state.lastFailed === signature ? '正在重试同一项测试' : action;
      if (call) {
        state.calls.set(call, {action, files, signature, startedAt:at,
          tool: ['request_user_input','request_user_input_async','send_message_to_user_async'].includes(name) ? undefined : (action || name)});
        if (state.calls.size > 256) state.calls.delete(state.calls.keys().next().value!);
        addFact(state.facts,{id:call+'/call',turn,at,kind:'action',text:state.activity,
          ...(action === '运行测试' ? {testStage:'start'} : {})});
        if (files.length || action.startsWith('编辑 ')) state.lastWorkspaceEditAt = at;
        if (name === 'request_user_input' || name === 'request_user_input_async')
          registerQuestions(state.questions,call,args,turn,at,'Codex',name === 'request_user_input_async' ? 'async' : 'blocking');
      }
    } else if (payload.type.endsWith('_output')) {
      const call = payload.call_id;
      const raw = outputText(payload.output);
      const body = argumentsObject(raw);
      const related = state.questions.filter(q => q.callId === call);
      const answers = argumentsObject(body.answers);
      for (const q of related) {
        const answer = answers[q.field ?? ''] ?? (related.length === 1 ? Object.values(answers)[0] : undefined);
        const choices = argumentsObject(answer).answers;
        if (q.answeredAt === undefined && Array.isArray(choices) && choices.length) q.answeredAt = at;
      }
      const request = state.calls.get(call);
      if (request) {
        const meta = argumentsObject(body.metadata);
        const code = typeof meta.exit_code === 'number' ? meta.exit_code : body.exit_code;
        const output = typeof body.output === 'string' && typeof code === 'number'
          ? 'Exit code: ' + code + '\n' + body.output : raw;
        state.activity = toolResult(request.action, output);
        if (state.activity.includes('未成功，退出码')) state.lastFailed = request.signature;
        else if (state.lastFailed === request.signature) state.lastFailed = undefined;
        const success = typeof code === 'number' ? code === 0 :
          /(?:Process exited with code 0\b|^Success\. Updated the following files:)/m.test(output);
        if (success && request.files.length) state.lastWorkspaceEditAt=at;
        addFact(state.facts, { id: call + '/result', turn, at, startedAt:request.startedAt, kind: 'result', text: state.activity,
          ...(request.action==='运行测试'?{testStage:'result'}:{}),
          ...(success && request.files.length ? {files: request.files} : {}) });
        state.calls.delete(call);
      }
    } else if (payload.type === 'message' && payload.role === 'assistant') {
      const progress = contentText(payload.content);
      if (progress) { add(String(at) + '/message', 'note', progress); state.activity = progress; }
      if (payload.phase === 'final_answer') {
        state.finalHandoff = reviewRequest(outputText(payload.content));
        state.reviewHint = closingQuestion(outputText(payload.content));
        if (state.reviewHint) add(String(at)+'/last-question','note',state.reviewHint);
      }
    }
  }
}

function readBytes(fd: number, length: number, position: number) {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const read = readSync(fd, buffer, offset, length - offset, position + offset);
    if (!read) throw new Error('Codex rollout was shortened during the read');
    offset += read;
  }
  return buffer;
}

function readRollout(path: string, current: CachedRollout | undefined): CachedRollout {
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    const key = `${stat.dev}:${stat.ino}`;
    const modified = Math.max(stat.ctimeMs, stat.mtimeMs);
    if (current?.key === key && current.size === stat.size && current.modified === modified) return current;
    const compressed = path.endsWith('.zst');
    const append = !compressed && current?.key === key && stat.size > current.size &&
      current.tail.equals(readBytes(fd, current.tail.length, current.offset - current.tail.length));
    const offset = append ? current.offset : 0;
    if (stat.size - offset > 64 * 1024 * 1024) throw new Error('Codex rollout exceeds the scan size limit');
    const raw = readBytes(fd, stat.size - offset, offset);
    const decoded = compressed ? decodeCompleteFrames(raw).decoded : raw;
    const state: RolloutState = append ? { ...current.state, previousTurns: [...current.state.previousTurns],
      facts: [...current.state.facts], questions: current.state.questions.map(q => ({...q})), calls: new Map(current.state.calls) } :
      { previousTurns: [], facts: [], questions: [], calls: new Map(), open: false, terminal: null,
        startedAt: 0, lastAt: 0, activity: '已读到 Codex 会话索引' };
    const lastLine = decoded.lastIndexOf(10);
    if (lastLine >= 0) {
      const text = decoded.subarray(0, lastLine).toString('utf8');
      for (const line of text.split('\n')) if (line.trim()) applyLine(state, line);
    }
    const resumeAt = compressed ? 0 : offset + lastLine + 1;
    const tailLength = Math.min(64, resumeAt);
    const tail = readBytes(fd, tailLength, resumeAt - tailLength);
    return { key, size: stat.size, modified, state, offset: resumeAt, tail };
  } finally {
    closeSync(fd);
  }
}

export function codexSource(index: string, journals = resolve(dirname(index), 'sessions')) {
  const cache = new Map<string, CachedRollout>();
  return (now: number, pending = new Set<string>()): NativeScan => {
    const db = new Database(index, { readonly: true, fileMustExist: true, timeout: 300 });
    try {
      const threads = db.prepare(`
        SELECT t.id, t.rollout_path, t.title, COALESCE(t.created_at_ms, t.created_at * 1000) AS created,
          COALESCE(t.updated_at_ms, t.updated_at * 1000) AS updated, e.parent_thread_id AS parent
        FROM threads t LEFT JOIN thread_spawn_edges e ON e.child_thread_id = t.id
        WHERE t.archived = 0 AND COALESCE(t.thread_source, '') <> 'guardian_review'
          AND (COALESCE(t.updated_at_ms, t.updated_at * 1000) > ? OR t.id IN (SELECT value FROM json_each(?)))
        ORDER BY updated DESC
      `).all(now - recentWindow, JSON.stringify([...pending])) as CodexThread[];
      const root = realpathSync(journals);
      const seen = new Set<string>();
      let unreadable = 0;
      const sessions = threads.map(row => {
        let state: RolloutState | undefined;
        try {
          const path = realpathSync(row.rollout_path);
          const localPath = relative(root, path);
          if (isAbsolute(localPath) || localPath.startsWith('..'+sep) ||
              !/^(?:.*[\\/])?rollout-[^\\/]+\.jsonl(?:\.zst)?$/.test(localPath)) {
            throw new Error('Codex rollout outside the configured sessions directory');
          }
          seen.add(path);
          const result = readRollout(path, cache.get(path));
          if (result.state.id !== row.id) throw new Error('Codex thread id and rollout do not match');
          cache.set(path, result);
          state = result.state;
        } catch {
          unreadable++;
        }
        const outstanding = state?.open ? [...state.calls.values()].find(call => call.tool) : undefined;
        return {
          createdAt: row.created, endedAt:state?.endedAt, turnStartedAt:state?.startedAt || undefined,
          contextWindow:state?.contextWindow, toolWait:outstanding ? {at:outstanding.startedAt, label:outstanding.tool!} : undefined,
          client: 'Codex' as const, id: row.id, parentId: row.parent ?? undefined,
          relation: row.parent ? 'spawn' as const : undefined,
          title: displayLabel(row.title, `Codex · ${row.id.slice(0, 8)}`),
          startedAt: state?.startedAt || row.created, lastAt: state?.lastAt || row.updated,
          openTurn: state?.open ?? false, terminal: state?.terminal ?? null,
          turnTokens: state?.turnTokens, previousTurns: state?.previousTurns,
          lastCallTokens: state?.lastCallTokens, accountLimits: state?.accountLimits,
          activity: state?.activity ?? '已读到 Codex 会话索引，运行状态待确认',
          workspace: state?.workspace, turn: state?.lastTurn, facts: state?.facts ?? [], questions: state?.questions ?? [],
          reviewHint: state?.reviewHint, stopped:state?.stopped,
          lastWorkspaceEditAt: state?.lastWorkspaceEditAt,
          ...(state ? {} : { observedOffline: true }),
        };
      });
      for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path);
      return { sessions, unreadable };
    } finally {
      db.close();
    }
  };
}
