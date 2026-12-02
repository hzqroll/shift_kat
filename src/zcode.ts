import Database from 'better-sqlite3';
import { displayLabel, recentWindow, type NativeScan, type NativeSession } from './native-session.js';
import { tokenCount } from './usage.js';
import { addFact, excerpt, failureReason, workspacePath, type Fact } from './evidence.js';

interface SessionRow {
  directory?: string;
  id: string;
  parent_id: string | null;
  title: string | null;
  time_created: number;
  time_updated: number;
  last_outcome: string | null;
  live: number | null;
}

interface ToolRow {
  tool_call_id?: string;
  exit_code?: number;
  retry_count?: number;
  turn_id: string;
  tool_name: string | null;
  started_at: number;
  completed_at: number | null;
  status: string;
  turn_completed: number | null;
}

interface MessageRow {
  parent: string | null;
  error_message: string | null;
  time_created: number;
  time_updated: number;
  completed: number | null;
  finish: string | null;
}

interface TurnRow {
  turn_id: string;
  user_message_id?: string;
  computed_total_tokens?: number;
  started_at: number;
  completed_at: number | null;
  status: string;
}

export function scanZCode(path: string, now: number): NativeScan {
  const db = new Database(path, { readonly: true, fileMustExist: true, timeout: 300 });
  try {
    return db.transaction(() => {
      const columnsOf = (table: string) => new Set((db.pragma('table_info(' + table + ')') as {name: string}[]).map(c => c.name));
      const directory = columnsOf('session').has('directory') ? ', s.directory' : '';
      const toolExtras = ['tool_call_id','exit_code','retry_count'].filter(name => columnsOf('tool_usage').has(name))
        .map(name => ', tool.' + name).join('');
      const rows = db.prepare(`
        SELECT s.id, s.parent_id, s.title, s.time_created, s.time_updated, s.last_outcome${directory},
          EXISTS (SELECT 1 FROM session_runtime_presence p WHERE p.session_id = s.id) AS live
        FROM session s
        WHERE s.time_deleted IS NULL AND s.time_archived IS NULL
          AND s.time_updated > ?
        ORDER BY s.time_updated DESC
      `).all(now - recentWindow) as SessionRow[];
      const findTool = db.prepare(`
        SELECT tool.turn_id, tool.tool_name, tool.started_at, tool.completed_at, tool.status,
          turn.completed_at AS turn_completed${toolExtras}
        FROM tool_usage tool
        LEFT JOIN turn_usage turn ON turn.session_id = tool.session_id AND turn.turn_id = tool.turn_id
        WHERE tool.session_id = ? ORDER BY tool.started_at DESC LIMIT 1
      `);
      const findAssistant = db.prepare(`
        SELECT time_created, time_updated,
          json_extract(data, '$.time.completed') AS completed, json_extract(data, '$.finish') AS finish,
          json_extract(data, '$.parentID') AS parent, json_extract(data, '$.error.data.message') AS error_message
        FROM message
        WHERE session_id = ? AND json_extract(data, '$.role') = 'assistant'
        ORDER BY time_created DESC, id DESC LIMIT 1
      `);
      const findUser = db.prepare(`
        SELECT id, time_created FROM message WHERE session_id = ? AND json_extract(data, '$.role') = 'user'
        ORDER BY time_created DESC, id DESC LIMIT 1
      `);
      const findText = columnsOf('part').has('message_id') ? db.prepare(
        "SELECT substr(json_extract(data, '$.text'), 1, 240) AS text FROM part WHERE session_id = ? AND message_id = ? " +
        "AND json_extract(data, '$.type') = 'text' ORDER BY time_created LIMIT 1") : null;
      const turnColumns = new Set((db.pragma('table_info(turn_usage)') as { name: string }[]).map(c => c.name));
      const totalColumn = turnColumns.has('computed_total_tokens') ? 'computed_total_tokens' : 'NULL AS computed_total_tokens';
      const userColumn = turnColumns.has('user_message_id') ? 'user_message_id' : 'NULL AS user_message_id';
      const findTurns = db.prepare(`
        SELECT turn_id, started_at, completed_at, status, ${totalColumn}, ${userColumn}
        FROM turn_usage WHERE session_id = ? ORDER BY started_at DESC
      `);
      const columns = new Set((db.pragma('table_info(model_usage)') as { name: string }[]).map(c => c.name));
      const findCalls = ['session_id', 'turn_id', 'parent_user_message_id', 'computed_total_tokens', 'completed_at']
        .every(name => columns.has(name)) ? db.prepare(`
          SELECT SUM(computed_total_tokens) AS tokens FROM model_usage WHERE session_id = ?
          AND completed_at IS NOT NULL AND (turn_id = ? OR parent_user_message_id = ?)
        `) : null;
      const sessions = rows.map((row): NativeSession => {
        const tool = findTool.get(row.id) as ToolRow | undefined;
        const assistant = findAssistant.get(row.id) as MessageRow | undefined;
        const turns = findTurns.all(row.id) as TurnRow[];
        const turn = turns[0] as TurnRow | undefined;
        const user = findUser.get(row.id) as { id: string; time_created: number } | undefined;
        const completion = turn?.completed_at ?? 0;
        const newUser = Boolean(user && (!turn || user.id !== turn.user_message_id && user.time_created > completion &&
          user.time_created > turn.started_at));
        const userAt = newUser ? user!.time_created : 0;
        const runningTool = Boolean(tool && tool.status === 'running' && !tool.completed_at &&
          !tool.turn_completed && tool.started_at >= completion && tool.started_at >= userAt);
        const waitingForModel = Boolean(assistant && !assistant.completed && assistant.time_created >= completion && assistant.time_created >= userAt);
        const openTurn = Boolean(row.live && (runningTool || waitingForModel));
        let terminal: NativeSession['terminal'] = null;
        let activity = '已读到 ZCode 会话，运行状态待确认';
        if (openTurn) {
          activity = runningTool
            ? `ZCode 正在运行 ${displayLabel(tool?.tool_name ?? null, '工具')}`
            : 'ZCode 已开始生成回复';
        } else if (turn?.completed_at && (assistant?.time_created ?? 0) <= turn.completed_at &&
                   (tool?.started_at ?? 0) <= turn.completed_at) {
          terminal = turn.status === 'error' ? 'error' : 'done';
          activity = turn.status === 'error' ? 'ZCode 记录本轮失败'
            : turn.status === 'cancelled' ? '这一轮已中止' : '这一轮已结束';
        } else if (!runningTool && !waitingForModel &&
                   (!assistant || (assistant.completed && assistant.finish !== 'tool-calls'))) {
          if (['completed', 'error', 'interrupted'].includes(row.last_outcome ?? '')) {
            terminal = row.last_outcome === 'error' ? 'error' : 'done';
            activity = row.last_outcome === 'error' ? 'ZCode 记录任务失败'
              : row.last_outcome === 'interrupted' ? '这一轮已中止' : '这一轮已结束';
          }
        }
        const awaitingActivity = newUser && !runningTool && !waitingForModel;
        if (newUser) {
          terminal = null;
          if (awaitingActivity) activity = '已收到新的任务，等待本轮执行记录';
        }
        const newTool = Boolean(tool && tool.turn_id !== turn?.turn_id && tool.started_at > completion &&
          tool.started_at >= (turn?.started_at ?? 0));
        const newerTurn = newUser || newTool || Boolean(turn?.completed_at && assistant && assistant.time_created > completion);
        const currentSummary = newerTurn ? undefined : turn;
        let turnTokens = currentSummary?.computed_total_tokens;
        if (!currentSummary?.completed_at && findCalls) {
          const parent = newUser ? user?.id : undefined;
          const id = parent ? undefined : newTool ? tool?.turn_id : currentSummary?.turn_id;
          const calls = findCalls.get(row.id, id ?? null, parent ?? null) as { tokens: number | null };
          turnTokens = calls.tokens ?? (turnTokens && turnTokens > 0 ? turnTokens : undefined);
        }
        const previousTurns = turns.slice(currentSummary ? 1 : 0).reverse().flatMap(t =>
          tokenCount(t.computed_total_tokens) ? [{ startedAt: t.started_at, tokens: t.computed_total_tokens }] : []);
        const turnId = runningTool || newTool && tool!.started_at >= userAt ? tool!.turn_id :
          newUser ? user!.id : (currentSummary?.turn_id ?? tool?.turn_id ?? user?.id ?? 'unknown');
        const facts: Fact[] = [];
        const userId = newUser ? user?.id : currentSummary?.user_message_id;
        if (userId && findText) {
          const text = findText.get(row.id, userId) as { text: string } | undefined;
          if (text) addFact(facts, { id: userId, turn: turnId, at: user?.time_created ?? row.time_updated,
            kind: 'goal', text: excerpt(text.text) });
        }
        if (tool?.turn_id === turnId) {
          const name = displayLabel(tool.tool_name, '工具');
          const step = runningTool ? (tool.retry_count ? '正在重试 ' : '正在运行 ') + name :
            tool.completed_at ? name + (tool.exit_code === 0 ? ' 执行成功' : ' 已返回，状态 ' + tool.status) : '';
          if (step) {
            addFact(facts, { id: (tool.tool_call_id ?? String(tool.started_at)) + (runningTool ? '/call' : '/result'),
              turn: turnId, at: tool.completed_at ?? tool.started_at, kind: runningTool ? 'action' : 'result', text: step });
            if (tool.retry_count && runningTool) activity = step;
          }
        }
        const stopped = terminal === 'error' && currentSummary?.status === 'error' && currentSummary.completed_at ?
          {id:currentSummary.turn_id+'/failure',turn:currentSummary.turn_id,at:currentSummary.completed_at,
            reason:assistant?.parent && assistant.parent === currentSummary.user_message_id ? failureReason(assistant.error_message) : undefined} : undefined;
        return {
          createdAt:row.time_created, endedAt:terminal ? (currentSummary?.completed_at ?? undefined) : undefined,
          turnStartedAt:newUser ? userAt : currentSummary?.started_at,
          toolWait:openTurn && runningTool && tool ? {at:tool.started_at, label:displayLabel(tool.tool_name,'工具')} : undefined,
          client: 'ZCode', id: row.id, parentId: row.parent_id ?? undefined,
          workspace: workspacePath(row.directory), facts, turn: turnId, stopped,
          title: displayLabel(row.title, `ZCode · ${row.id.slice(0, 12)}`),
          startedAt: newUser ? userAt : openTurn ? (assistant?.time_created ?? tool?.started_at ?? row.time_updated)
            : (turn?.started_at ?? row.time_created),
          lastAt: Math.max(row.time_updated, userAt, assistant?.time_updated ?? 0,
            tool?.completed_at ?? tool?.started_at ?? 0, turn?.completed_at ?? 0),
          openTurn: openTurn || newUser, awaitingActivity, terminal, activity, previousTurns, turnTokens: tokenCount(turnTokens) ? turnTokens : undefined,
        };
      });
      return { sessions, unreadable: 0 };
    })();
  } finally {
    db.close();
  }
}
