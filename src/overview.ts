import type { Engine } from './engine.js';
import { freshWindow, recentWindow, since, type NativeClient } from './native-session.js';
import type { TurnUsage } from './usage.js';
import { addFact, type Fact, type WorkQuestion, type WorkStop } from './evidence.js';

interface Session {
  turnTokens?: number;
  previousTurns: TurnUsage[];
  id: string;
  title: string;
  createdAt?: number;
  endedAt?: number;
  turnStartedAt?: number;
  startedAt: number;
  lastAt: number;
  ended: boolean;
  hasOpenTurn: boolean;
  activity: string;
  workspace?: string;
  turn?: string;
  facts: Fact[];
  questions: WorkQuestion[];
  stopped?: WorkStop;
}

export function dshOverview(engine: Engine, now: number, available: boolean | ReadonlySet<string>, scope?: ReadonlySet<string>) {
  const sessions = new Map<string, Session>();
  const timestampByEvent = new Map<string, number>();
  const openingInfo = new Map<string, string>();
  const tools = new Map<string, string>();
  const outstanding = new Map<string,Map<string,{at:number;label:string}>>();
  const filesByCall = new Map<string,string[]>();
  for (const event of engine.readDshEvents(scope)) {
    const at = event.timestamp ?? 0;
    timestampByEvent.set(JSON.stringify([event.session, event.eventId]), at);
    let session = sessions.get(event.session);
    if (!session) {
      session = { id: event.session, title: `DSH · ${event.session.slice(0, 22)}`,
        previousTurns: [], startedAt: at, lastAt: 0, ended: false, hasOpenTurn: false, activity: '已读到会话记录',
        facts: [], questions: [] };
      sessions.set(event.session, session);
    }
    session.lastAt = Math.max(session.lastAt, at);
    const info = event.info;
    if (info?.workspace) session.workspace = info.workspace;
    const call = JSON.stringify([event.session, event.turn, info?.callId]);
    const fact = (kind: Fact['kind'], text: string) => addFact(session.facts,
      { id: String(event.eventId), turn: event.turn, at, kind, text });
    if (event.type === 'question.opened') {
      const reason = [info?.reason, info?.callId ? tools.get(call) : undefined].filter(Boolean).join(' · ');
      if (reason) openingInfo.set(JSON.stringify([event.session, event.eventId]), reason);
    }
    if (event.type === 'question.answered') session.activity = '已在 DSH 处理确认';
    if (event.type !== 'session.observed') continue;
    if (event.activity === 'opened' && at > 0) session.createdAt ??= at;
    if (info?.goal && !session.facts.some(f => f.turn === event.turn && ['action','goal'].includes(f.kind)))
      fact('goal', info.goal);
    if (info?.result) {
      if (info.callId) outstanding.get(session.id)?.delete(call);
      const action = info.callId ? tools.get(call) : undefined;
      session.activity = (action || '工具') + (info.failed ? '返回错误' : '已返回结果');
      const files = info.callId && info.failed === false ? filesByCall.get(call) : undefined;
      addFact(session.facts,{id:String(event.eventId), turn:event.turn, at, kind:'result', text:session.activity,
        ...(files?.length ? { files } : {})});
    }
    if (event.activity === 'title' && event.label) session.title = event.label;
    if (event.stepTokens !== undefined) session.turnTokens = (session.turnTokens ?? 0) + event.stepTokens;
    if (event.activity === 'started') {
      if (session.turnTokens !== undefined) {
        session.previousTurns.push({ startedAt: session.startedAt, tokens: session.turnTokens });
      }
      session.turnTokens = undefined;
      session.turnStartedAt = session.startedAt = at;
      session.endedAt = undefined;
      outstanding.delete(session.id);
      session.turn = event.turn;
      session.stopped = undefined;
      session.ended = false;
      session.hasOpenTurn = true;
      session.activity = 'DSH 已开始这一轮';
    }
    if (event.activity === 'ended') {
      session.ended = true;
      session.endedAt = at;
      outstanding.delete(session.id);
      session.hasOpenTurn = false;
      session.activity = '这一轮已结束';
      if (info?.failed) {
        session.stopped = {id:String(event.eventId),turn:event.turn,at,reason:info.reason};
        session.activity = info.reason || '本轮出错，已停止';
      }
    }
    if (event.activity === 'tool' && event.label) {
      session.activity = info?.action || 'DSH 请求运行 ' + event.label;
      if (info?.callId && session.hasOpenTurn && session.turn === event.turn) {
        const calls = outstanding.get(session.id) ?? new Map();
        calls.set(call,{at,label:info.action || event.label});
        outstanding.set(session.id,calls);
      }
      if (info?.action && info.callId) tools.set(call, info.action);
      if (info?.files?.length && info.callId) filesByCall.set(call,info.files);
      fact('action', session.activity);
    }
  }
  const snapshot = engine.snapshot();
  const pendingBySession = new Map<string, string[]>();
  const questions = new Map([...snapshot.pendingQuestions, ...snapshot.answeredQuestions].map(q => [q.id, q]));
  for (const q of questions.values()) {
    const session = sessions.get(q.session);
    if (!session || q.source !== 'dsh:' + q.session) continue;
    const opened = JSON.stringify([q.session, q.openedEventId]);
    session.questions.push({ id: q.id, text: q.text, at: timestampByEvent.get(opened) ?? 0, turn: q.turn,
      reason: openingInfo.get(opened), answeredAt: q.answeredEventId === null ? undefined :
        timestampByEvent.get(JSON.stringify([q.session, q.answeredEventId])) });
  }
  for (const q of snapshot.pendingQuestions) {
    if (!sessions.has(q.session) || q.source !== `dsh:${q.session}`) continue;
    const pending = pendingBySession.get(q.session) ?? [];
    pending.push(q.text);
    pendingBySession.set(q.session, pending);
  }
  return {
    asOf: now,
    sessions: [...sessions.values()].map(session => {
      const pending = pendingBySession.get(session.id) ?? [];
      const ageMs = now - session.lastAt;
      const withinLastHour = ageMs >= 0 && ageMs < 3_600_000;
      const online = typeof available === 'boolean' ? available : available.has(session.id);
      const active = online && session.hasOpenTurn && ageMs >= 0 && ageMs < 120_000;
      const state = pending.length ? 'waiting' : session.stopped ? 'error' : session.ended ? 'done' : active ? 'running' : 'unknown';
      const inCurrentView = state === 'waiting' || state === 'running' || (withinLastHour && (session.hasOpenTurn || state === 'error'));
      let step = session.activity;
      if (pending.length) step = pending.join(' · ');
      else if (state === 'unknown' && session.hasOpenTurn) step = `本轮尚未收到结束记录。上次活动：${step}`;
      return { ...session, openTurn:session.hasOpenTurn, toolWait:outstanding.get(session.id)?.values().next().value, state, step, withinLastHour, inCurrentView, online };
    }),
    notices: snapshot.notices.flatMap(n => {
      const q = questions.get(n.questionId);
      if (!q || q.source !== `dsh:${q.session}` || !sessions.has(q.session)) return [];
      return [{ id: n.questionId, session: q.session, text: n.text,
        at: timestampByEvent.get(JSON.stringify([q.session, n.openedEventId])) ?? 0,
        answered: q.answeredEventId !== null }];
    }).reverse(),
  };
}

export function nativeOverview(engine: Engine, now: number, connected: ReadonlyMap<NativeClient, boolean>) {
  return engine.readNativeSessions().flatMap(session => {
    if (!connected.has(session.client)) return [];
    const withinLastHour = since(session.lastAt, now, recentWindow);
    const online = !!connected.get(session.client) && !session.observedOffline;
    const running = online && session.openTurn && !session.awaitingActivity && since(session.lastAt, now, freshWindow);
    const state = session.terminal ?? (running ? 'running' : 'unknown');
    const pending = session.questions?.some(q => q.answeredAt === undefined);
    const inCurrentView = Boolean(pending) || state === 'running' ||
      (withinLastHour && (session.openTurn || state === 'error' || Boolean(session.reviewHint)));
    const step = state === 'unknown' && session.openTurn
      ? `本轮暂无结束记录。上次活动：${session.activity}` : session.activity;
    return [{ ...session, state, inCurrentView, withinLastHour, step, online }];
  });
}
