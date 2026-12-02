import { createHash } from 'node:crypto';
import { groundedConsequence, type AnalysisView } from './analysis.js';
import { excerpt, type WorkContext, type WorkQuestion } from './evidence.js';
import type { ContextWindow } from './usage.js';
import { freshWindow, recentWindow, since } from './native-session.js';

interface ReviewArtifact {
  label: string;
  url: string;
  at: number;
  turn?: string;
  available?: boolean;
  modifiedAt?: number;
}

export interface AttentionSession extends WorkContext {
  client: string;
  id: string;
  title: string;
  state: string;
  online: boolean;
  openTurn?: boolean;
  ended?: boolean;
  turnStartedAt?: number;
  contextWindow?: ContextWindow;
  lastAt: number;
  artifacts?: readonly ReviewArtifact[];
}

export interface ActionItem {
  id: string;
  kind: 'decision' | 'stopped' | 'review' | 'context';
  client: string;
  sessionId: string;
  sessionTitle: string;
  turn: string;
  at: number;
  title: string;
  context: string;
  actionLabel: string;
  notifyEligible: boolean;
  severity?: 'warning' | 'critical';
  questionId?: string;
  originalQuestion?: string;
  originalReason?: string;
  options?: string[];
  optionDescriptions?: Record<string, string>;
  multiple?: boolean;
  artifactUrl?: string;
  nativeContext?: string;
  briefRef?: string;
}

function validTime(at: number, now: number) {
  return Number.isSafeInteger(at) && at > 0 && at <= now;
}

function identify(session: AttentionSession, kind: ActionItem['kind'], nativeId: string, turn: string, at: number, now: number) {
  const id = createHash('sha256').update(JSON.stringify([session.client, session.id, kind, turn, nativeId])).digest('hex');
  return {id, kind, client:session.client, sessionId:session.id, sessionTitle:session.title,
    turn, at, notifyEligible:since(at, now, recentWindow)};
}

function questionTitle(session: AttentionSession, q: WorkQuestion) {
  const full = excerpt(q.text,420);
  if (full.length <= 48) return full;
  const sentences = full.split(/(?<=[。！？?])\s*|(?<=\.)\s+(?=[A-Z])/u).filter(Boolean);
  const final = sentences.at(-1) ?? '';
  const preceding = sentences.slice(0,-1).join(' ');
  const conditional = /如果|假如|除非|仅当|只(?:有|允许)|前提|(?:^|\s)(?:if|unless|only if)\b/i;
  const generic = /^(?:请问|那么|所以)?(?:你|您)?(?:选哪(?:项|个)|怎么看|同意吗|可以吗|是否同意|怎么选|选什么)[呢吗]?[？?]$/u;
  if (sentences.length > 1 && final.length >= 5 && final.length <= 85 && /[？?]$/.test(final) &&
      !conditional.test(preceding) && !/[？?]/.test(preceding) && !generic.test(final))
    return final;
  if (full.length <= 120) return full;
  const subject = q.heading || excerpt(session.title,32);
  return subject ? '「' + subject + '」有一项待答问题' : '有一项详细问题需要答复';
}

function decision(session: AttentionSession, q: WorkQuestion, now: number): ActionItem {
  let title = questionTitle(session,q);
  const permission = session.client === 'DSH' && /^DSH 等待你确认是否允许 (.+)$/.exec(title);
  const generalPermission = session.client === 'DSH' && title === 'DSH 等待你确认工具权限';
  if (permission) title = permission[1] === 'Bash' ? '允许 DSH 运行 Bash 吗？' : '允许 DSH 使用 ' + permission[1] + ' 吗？';
  if (generalPermission) title = '允许 DSH 使用工具吗？';

  // An adapter can join a native reason and a matched tool action. A placeholder
  // from either part must never become the only explanation of the request.
  const reason = (q.reason || '').split(' · ').map(part => excerpt(part)).filter(part => part &&
    !/^(?:示例|测试|样例|无|未知|未说明|n\/?a|none|unknown|demo|example)[。.]?$/i.test(part) && part !== title).join(' · ');
  const options = q.options?.filter(Boolean);
  let context = reason;
  if (options?.length && !options.every(option => title.includes(option))) {
    const separator = options.length === 2 && !q.multiple ? '或' : '、';
    context = (q.multiple ? '可多选' : '可选') + options.slice(0, 3).map(option => '「' + option + '」').join(separator) +
      (options.length > 3 ? '等 ' + options.length + ' 项' : '') + '。';
  }
  if (!context) context = permission || generalPermission ? '用途未说明，请到 DSH 核对后决定。' :
    q.text.length > 120 && title.endsWith('待答问题') ? '原问题包含多个条件，请查看完整提问。' : '到 ' + session.client + ' 的原会话答复。';
  return {...identify(session, 'decision', q.id, q.turn, q.at, now), title, context,
    actionLabel:permission || generalPermission ? '查看会话位置' : '查看待答问题',
    questionId:q.id, originalQuestion:q.text, ...(q.reason ? {originalReason:q.reason} : {}),
    ...(options?.length ? {options} : {}), ...(q.optionDescriptions ? {optionDescriptions:q.optionDescriptions} : {}),
    ...(q.multiple ? {multiple:true} : {})};
}

export function applyActionBrief(item: ActionItem, view?: AnalysisView | null): ActionItem {
  let original = item;
  if (item.nativeContext !== undefined) {
    const {nativeContext, briefRef: _ref, ...rest} = item;
    original = {...rest,context:nativeContext};
  }
  const source = view?.source;
  if (original.kind !== 'decision' || view?.status !== 'ready' || !view.report?.briefs?.length || !source ||
      source.client !== original.client || source.sessionId !== original.sessionId || source.turn !== original.turn) return original;
  const index = source.questions.findIndex(q => q.id === original.questionId && q.turn === original.turn && q.at === original.at);
  const q = source.questions[index];
  if (!q || q.answeredAt != null || q.resolution || q.text !== original.originalQuestion || (q.reason || undefined) !== original.originalReason ||
      Boolean(q.multiple) !== Boolean(original.multiple) || JSON.stringify(q.options ?? []) !== JSON.stringify(original.options ?? []) ||
      JSON.stringify(q.optionDescriptions ?? {}) !== JSON.stringify(original.optionDescriptions ?? {})) return original;
  const ref = 'q' + index;
  const candidates = view.report.briefs.filter(b => b.ref === ref);
  const consequence = candidates[0]?.consequence;
  if (candidates.length !== 1 || !consequence || !view.report.refs.includes(ref) || !groundedConsequence(consequence,q) ||
      consequence === original.context || consequence === original.title) return original;
  return {...original, context:consequence, nativeContext:original.context, briefRef:ref};
}

function mentionsFile(text: string, label: string) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const boundary = '[^\\p{L}\\p{N}_.-]';
  return new RegExp('(?:^|' + boundary + '|(?:验收|审阅|审核|过目))' + escaped + '(?=$|' + boundary + ')', 'iu').test(text);
}

function reviewItem(session: AttentionSession, now: number): ActionItem | undefined {
  const handoff = session.facts?.findLast(f => f.handoff && f.turn === session.turn && f.kind === 'note' && validTime(f.at, now));
  if (!handoff) return;
  const candidates = (session.artifacts || []).filter(a => a.available && a.turn === handoff.turn &&
    validTime(a.at, now) && a.at <= handoff.at && (a.modifiedAt ?? session.lastWorkspaceEditAt ?? 0) <= handoff.at && a.label && a.url);
  const named = candidates.filter(a => mentionsFile(handoff.text, a.label));
  // "Please review the attachment" identifies a unique file. "Please review"
  // alone could refer to a change, a workflow or an unrecorded deliverable.
  const attached = /^(?:请(?:你|您)?(?:帮忙)?(?:验收|审阅|过目)(?:这份(?:文件|报告|文档)|附件)|please review (?:the attachment|the attached (?:file|document)))[。.!！\s]*$/iu;
  const targets = named.length ? named : candidates.length === 1 && attached.test(handoff.text) ? candidates : [];
  if (!targets.length) return;
  const first = targets[0];
  const single = targets.length === 1;
  const verb = handoff.text.includes('验收') ? '验收' : /审核|\bapprove\b/i.test(handoff.text) ? '审核' : '审阅';
  const title = single ? '请' + verb + '「' + first.label + '」' : '请' + verb + ' ' + targets.length + ' 份交付文件';
  return {...identify(session, 'review', handoff.id, handoff.turn, handoff.at, now), title,
    context:single ? session.client + ' 已交付文件，等待你核对。' : targets.map(a => a.label).join('、'),
    actionLabel:single ? '打开交付文件' : '查看交付文件', ...(single ? {artifactUrl:first.url} : {})};
}

export function collectActionItems(sessions: readonly AttentionSession[], now: number): ActionItem[] {
  const items: ActionItem[] = [];
  for (const session of sessions) {
    if (!session.online) continue;
    const terminal = session.ended === true || session.state === 'done' || session.state === 'error';
    for (const q of session.questions ?? []) {
      // A terminal record can close a blocking interaction without answering it.
      // Preserve the original question in history. An explicitly asynchronous
      // prompt remains answerable independently of the agent's current turn.
      if (q.mode !== 'async' && (terminal && q.turn === session.turn ||
        q.mode === 'blocking' && session.turn && q.turn !== session.turn)) continue;
      if (q.id && q.text?.trim() && q.answeredAt == null && !q.resolution && validTime(q.at, now))
        items.push(decision(session, q, now));
    }
    const window = session.contextWindow;
    if (session.openTurn && !terminal && window?.verified && window.level !== 'normal' &&
        window.episodeAt && window.raisedAt && validTime(window.observedAt,now) &&
        window.observedAt >= (session.turnStartedAt ?? 0) && since(window.observedAt,now,recentWindow)) {
      const level = window.level;
      const percent = Math.floor(100 * window.used / window.capacity);
      const item = identify(session,'context',level,String(window.episodeAt),window.raisedAt,now);
      items.push({...item, turn:session.turn ?? '', severity:level,
        notifyEligible:since(window.raisedAt,now,freshWindow) && since(window.observedAt,now,freshWindow),
        title:percent < (level === 'critical'?95:85) ? '上下文已回落至 ' + percent + '%，仍需复查' :
          '上下文已用 ' + percent + '%，' + (level === 'critical'?'优先保存交接摘要':'先保存交接摘要'),
        context:'剩余 ' + Math.max(0,window.capacity-window.used).toLocaleString('zh-CN') + ' tokens。复制后到 ' + session.client + ' 压缩上下文。',
        actionLabel:'查看处理方案'});
    }
    if (session.openTurn) continue;
    const stop = session.stopped;
    if (stop && stop.turn === session.turn && validTime(stop.at, now) && (session.state === 'error' || session.ended)) {
      const title = stop.reason ? stop.reason + '，本轮已停止' : '「' + session.title + '」已停止';
      items.push({...identify(session, 'stopped', stop.id, stop.turn, stop.at, now),
        title, context:stop.reason ? '这轮运行已结束。请到 ' + session.client + ' 查看失败记录。' :
          session.client + ' 记录了本轮失败，具体原因待核对。', actionLabel:'查看失败记录'});
    }
    if (session.state === 'done' && !stop) {
      const review = reviewItem(session, now);
      if (review) items.push(review);
    }
  }
  const rank = (item:ActionItem) => item.kind === 'context' ? (item.severity === 'critical' ? -1 : 2) : {decision:0, stopped:1, review:3}[item.kind];
  return items.sort((a, b) => rank(a) - rank(b) || (a.kind === 'decision' ? a.at - b.at : b.at - a.at) ||
    a.id.localeCompare(b.id));
}
