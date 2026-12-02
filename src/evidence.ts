import { basename, isAbsolute } from 'node:path';

export interface Fact {
  id: string;
  turn: string;
  at: number;
  kind: 'goal' | 'action' | 'result' | 'note';
  text: string;
  files?: string[];
  startedAt?: number;
  testStage?: 'start' | 'result';
  handoff?: true;
}

export interface WorkQuestion {
  id: string;
  callId?: string;
  field?: string;
  text: string;
  at: number;
  turn: string;
  heading?: string;
  reason?: string;
  options?: string[];
  optionDescriptions?: Record<string, string>;
  multiple?: boolean;
  mode?: 'blocking' | 'async';
  answeredAt?: number;
  resolution?: 'dismissed';
}

export interface WorkStop {
  id: string;
  turn: string;
  at: number;
  reason?: string;
}

export interface WorkContext {
  workspace?: string;
  turn?: string;
  facts?: Fact[];
  questions?: WorkQuestion[];
  reviewHint?: string;
  stopped?: WorkStop;
  lastWorkspaceEditAt?: number;
}

export function excerpt(value: unknown, limit = 200): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit) : '';
}

export function contentText(value: unknown): string {
  if (typeof value === 'string') return excerpt(value);
  if (!Array.isArray(value)) return '';
  return excerpt(value.filter(p => p && ['text','input_text','output_text'].includes(p.type))
    .map(p => p.text).join(' '));
}

export function outputText(output: unknown): string {
  if (typeof output === 'string') return output;
  if (!Array.isArray(output)) return '';
  return output.filter(p => p && ['text','input_text','output_text'].includes(p.type) && typeof p.text === 'string')
    .map(p => p.text).join('\n');
}

export function closingQuestion(text: string) {
  const sentences = text.slice(-1600).split(/(?<=[。！？?])|\n/);
  const last = sentences.findLast(s => /(?:请你(?:确认|选择|决定|提供)|需要你(?:确认|选择|决定|提供)|你(?:希望|倾向|选择|决定)|(?:你想|你要).{0,30}[？?]|(?:can|could) you (?:confirm|choose|provide)|which .{0,35} (?:do|would) you)/iu.test(s));
  return last ? excerpt(last) : undefined;
}

// Only a direct handoff in the final answer can ask for review. Quoted examples,
// plans and conditional instructions must not turn a successful write into an alert.
export function reviewRequest(text: string): string | undefined {
  const plain = text.replace(/```[\s\S]*?(?:```|$)/g, '')
    .split('\n').filter(line => !/^\s*>/.test(line)).join('\n');
  const sentences = plain.split(/[。！？!?\n]+|(?<=\.)\s+/u);
  const direct = /(?:^|[，,：:；;]\s*)\s*(?:请(?:你|您)?(?:帮忙)?(?:验收|审阅|审核|过目)|(?:已(?:经)?|现已)?(?:可以|可供)(?:你|您)?(?:验收|审阅)|please (?:review|approve)\b|ready for (?:your )?review\b)/iu;
  const conditional = /如果|假如|一旦|(?:等|待).{1,32}(?:之后|以后|完成后|通过后)|尚未|暂不|请勿|(?:^|\s)(?:if|once|unless|after|not yet|do not)\b/i;
  const index = sentences.findLastIndex(part => !conditional.test(part) && direct.test(part.replace(/^\s*[-*#]+\s+/, '')));
  if (index < 0) return;
  const prior = sentences[index - 1] || '';
  // "报告在 report.md。请验收。" names the delivery in the preceding sentence.
  const namedFile = /[\p{L}\d_-]+\.[a-z][a-z\d]{0,8}\b|《[^》]+》/iu;
  const textWithTarget = namedFile.test(prior) && !namedFile.test(sentences[index]) && !conditional.test(prior) ?
    excerpt(prior, 180) + '。' + sentences[index] : sentences[index];
  return excerpt(textWithTarget, 420);
}

// Keep only reasons that can be shown in a desktop notification without
// forwarding free-form API errors, request bodies, credentials or paths.
export function failureReason(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  if (/\betimedout\b|\btimed?\s*out\b|\btimeout\b|请求超时/i.test(value)) return '请求超时';
  if (/\brate[_ -]limit(?:ed|ing|_exceeded)?\b|\btoo many requests\b|请求频率受限/i.test(value)) return '请求频率受限';
  if (/\bunauthorized\b|\bauthentication[_ ](?:failed|error)\b|\binvalid[_ ]api[_ ]key\b|身份验证失败/i.test(value)) return '身份验证失败';
  if (/\bconnection (?:refused|reset)\b|\beconn(?:refused|reset)\b|连接被拒绝|连接已重置/i.test(value)) return '连接失败';
}

export function codexWorkAction(name: string, args: Record<string, unknown>, input: unknown): string {
  const action = toolAction(name,args);
  if (action || name !== 'exec' || typeof input !== 'string') return action;
  // Recognize one literal nested command from the desktop tool wrapper. Never execute its input.
  if ([...input.matchAll(/\btools\.\w+\s*\(/g)].length !== 1) return '';
  const literal = /\btools\.exec_command\s*\(\s*\{\s*cmd\s*:\s*(["'])([^"'$\x60\\\n]+)\1/.exec(input);
  return literal ? toolAction('exec_command',{cmd:literal[2]}) : '';
}

export function argumentsObject(value: unknown): Record<string, unknown> {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
}

export function addFact(facts: Fact[], fact: Fact) {
  if (!fact.text || facts.some(item => item.id === fact.id && item.turn === fact.turn)) return;
  facts.push(fact);
  // Keep the latest goal even during a long sequence of tool calls.
  if (facts.length > 32) {
    const goal = facts.findLast(item => item.kind === 'goal' && item.turn === fact.turn);
    const removal = facts.findIndex(item => item !== goal);
    facts.splice(removal, 1);
  }
}

export function workspacePath(value: unknown): string | undefined {
  return typeof value === 'string' && isAbsolute(value) ? value : undefined;
}

export function toolAction(name: string, args: Record<string, unknown>): string {
  const path = args.file_path ?? args.path;
  const file = typeof path === 'string' ? excerpt(basename(path), 80) : '';
  if (/^(Read|Edit|Write|read_file|edit_file|write_file)$/i.test(name) && file)
    return (/read/i.test(name) ? '读取 ' : '编辑 ') + file;
  const desc = excerpt(args.description);
  if (desc) return desc;
  const cmd = typeof (args.cmd ?? args.command) === 'string' ? String(args.cmd ?? args.command).trim() : '';
  if (/^(npm (?:run )?test|pnpm (?:run )?test|yarn test|(?:npx )?vitest|pytest|cargo test|go test|mvn test|node --test)(?:\s|$)/.test(cmd)) return '运行测试';
  if (/^git (?:diff|status)(?:\s|$)/.test(cmd)) return '检查代码改动';
  if (/^(?:rg|grep)(?:\s|$)/.test(cmd)) return '查找项目中的相关代码';
  return '';
}

export function toolResult(action: string, output: unknown): string {
  const text = outputText(output);
  if (/(?:Process running with session ID|Script running with cell ID)/i.test(text)) return (action || '工具') + '，仍在执行';
  const exit = /(?:Process exited with code|Exit code:|"exit_code"\s*:)\s*(-?\d+)/i.exec(text);
  if (!exit) return action ? action + '已返回结果' : '工具已返回结果';
  if (Number(exit[1])) return (action || '工具') + '未成功，退出码 ' + exit[1];
  if (action === '运行测试') {
    const passed = /(?:Tests\s+|# pass\s+)(\d+)(?:\s+passed|\s|$)/i.exec(text) ?? /(?:^|\s)(\d+) passed(?:[,\s]|$)/im.exec(text);
    return passed ? '本次测试报告 ' + passed[1] + ' 项通过' : '测试命令执行成功，覆盖范围待核对';
  }
  return (action || '工具') + '执行成功';
}

export function registerQuestions(list: WorkQuestion[], callId: string, args: Record<string, unknown>, turn: string, at: number,
  source: 'Codex' | 'Claude Code' = 'Codex', mode: WorkQuestion['mode'] = 'blocking') {
  if (!Array.isArray(args.questions)) return;
  args.questions.forEach((q,i,items) => {
    if (!q || typeof q !== 'object') return;
    const text = excerpt(q.question ?? q.title,420);
    const heading = excerpt(q.header ?? (q.question ? q.title : undefined), 60);
    // Claude's previous importer used the call id for a whole question group.
    // Keeping it for the first question prevents a duplicate pending row after an upgrade.
    const id = items.length === 1 || source === 'Claude Code' && i === 0 ? callId : callId + '#' + i;
    const choices: {label: string; description: string}[] = Array.isArray(q.options) ? q.options.map((o: unknown) => {
      const value = argumentsObject(o);
      return {label:excerpt(typeof o === 'string' ? o : value.label, 240), description:excerpt(value.description, 400)};
    }).filter((o: {label: string}) => o.label) : [];
    const descriptions = Object.fromEntries(choices.filter(o => o.description).map(o => [o.label, o.description]));
    if (text && !list.some(item => item.id === id))
      list.push({id, callId, field:typeof q.id === 'string' ? q.id : String(i), text, turn, at, mode,
        ...(heading && heading !== text ? {heading} : {}),
        ...(choices.length ? {options:choices.map(o => o.label)} : {}), ...(q.multiSelect === true ? {multiple:true} : {}),
        ...(Object.keys(descriptions).length ? {optionDescriptions:descriptions} : {})});
  });
}

export function applyAsyncAnswers(questions: WorkQuestion[], value: unknown, at: number) {
  const reply = /^\s*<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>\s*$/.exec(outputText(value));
  if (!reply) return false;
  try {
    const answers = JSON.parse(reply[1]);
    if (!Array.isArray(answers)) return true;
    for (const a of answers) {
      if (!a?.answer || typeof a.questionItemId !== 'string') continue;
      const [tool,call,index] = JSON.parse(a.questionItemId);
      if (tool !== 'request_user_input_async' || typeof call !== 'string' || !Number.isInteger(index)) continue;
      const q = questions.find(q => q.callId === call && (q.id === call && index === 0 || q.id === call+'#'+index));
      if (q && q.answeredAt === undefined) q.answeredAt = at;
    }
  } catch { /* A partial or different envelope cannot establish a matching answer. */ }
  return true;
}

export function writtenFiles(name: string, args: Record<string, unknown>, patch?: unknown): string[] {
  const path = args.file_path ?? args.filePath ?? args.path;
  if (/^(write|edit|write_file|edit_file)$/i.test(name) && typeof path === 'string') return [path];
  if (name !== 'apply_patch' || typeof patch !== 'string') return [];
  return [...patch.matchAll(/^\*\*\* (?:Add|Update) File: (.+)$/gm)].slice(0, 16).map(match => match[1].trim());
}
