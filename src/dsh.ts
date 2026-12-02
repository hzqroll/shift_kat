import { readFileSync, statSync } from 'node:fs';
import { z } from 'zod';
import { resolve } from 'node:path';
import { Engine } from './engine.js';
import type { SourceEvent } from './source.js';
import { decodeCompleteFrames } from './zstd-frames.js';
import { tokenCount } from './usage.js';
import { argumentsObject, contentText, excerpt, failureReason, toolAction, workspacePath, writtenFiles } from './evidence.js';

const time = z.number().int().nonnegative().safe();
const headerSchema = z.object({
  type: z.literal('session'), version: z.literal(4), id: z.string().min(1), createdAt: time,
  cwd: z.string().optional(),
});
const recordSchema = z.object({
  type: z.string().min(1), seq: time, time, data: z.record(z.unknown()),
});
const detail = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 120) : '';
const request = z.string().min(1);

function normalize(session: string, record: z.infer<typeof recordSchema>, currentTurn: string): SourceEvent {
  const { type, data, seq } = record;
  const base = {
    source: `dsh:${session}`, session, position: seq + 2, eventId: seq,
    timestamp: record.time, turn: currentTurn,
  };
  switch (type) {
    case 'approval/asked': {
      const requestId = request.parse(data.id);
      const tool = detail(data.toolName);
      const reason = excerpt(data.reason);
      return { ...base, type: 'question.opened', requestId, info: { reason: reason || undefined, callId: detail(data.callId) || undefined },
        text: tool ? `DSH 等待你确认是否允许 ${tool}` : 'DSH 等待你确认工具权限' };
    }
    case 'approval/decided':
      return { ...base, type: 'question.answered', requestId: request.parse(data.id) };
    case 'turn/start':
      return { ...base, type: 'session.observed', activity: 'started' };
    case 'turn/end': {
      const outcome = argumentsObject(data.reason);
      const current = data.turn !== undefined && String(data.turn) === currentTurn;
      const failed = current && (outcome.kind === 'failed' || outcome.kind === 'error');
      return { ...base, type: 'session.observed', activity: 'ended',
        ...(failed ? { info: {failed:true, reason:failureReason(outcome.message)} } : {}) };
    }
    case 'session/title':
      return { ...base, type: 'session.observed', activity: 'title', label: detail(data.title) };
    case 'user/message': {
      const goal = contentText(data.content);
      return { ...base, type: 'session.observed', activity: 'recorded', ...(goal ? { info: { goal } } : {}) };
    }
    case 'assistant/message': {
      const usage = data.usage;
      let stepTokens: number | undefined;
      if (usage && typeof usage === 'object' && String(data.turn) === currentTurn && currentTurn !== 'unknown') {
        const u = usage as Record<string, unknown>;
        const parts = [u.inputTokens, u.outputTokens, u.cacheReadTokens ?? 0, u.cacheWriteTokens ?? 0];
        if (tokenCount(u.totalTokens)) stepTokens = u.totalTokens;
        else if (parts.every(tokenCount)) stepTokens = parts.reduce((a, b) => a + b, 0);
      }
      return { ...base, type: 'session.observed', activity: 'recorded',
        ...(tokenCount(stepTokens) ? { stepTokens } : {}) };
    }
    case 'tool/call': {
      const name = detail(data.name);
      const args = argumentsObject(data.arguments);
      const action = toolAction(name, args);
      const files = writtenFiles(name,args);
      return { ...base, type: 'session.observed', activity: 'tool', label: name,
        info: { callId: detail(data.callId) || undefined, action: action || undefined, files:files.length ? files : undefined } };
    }
    case 'tool/result': {
      const message = argumentsObject(data.message);
      const callId = detail(message.tool_call_id ?? message.toolCallId ?? data.callId);
      return { ...base, type: 'session.observed', activity: 'recorded',
        info: { callId: callId || undefined, result: '工具执行已返回',
          failed: typeof message.isError === 'boolean' ? message.isError : undefined } };
    }
    default:
      return { ...base, type: 'session.observed', activity: 'recorded' };
  }
}

export function readDsh(path: string) {
  if (statSync(path).size > 64 * 1024 * 1024) throw new Error('DSH journal exceeds the compressed size limit');
  const { decoded, incompleteFrame } = decodeCompleteFrames(readFileSync(path));
  const lastLine = decoded.lastIndexOf(10);
  const events: SourceEvent[] = [];
  if (lastLine < 0) return { events, incomplete: true };
  const lines = decoded.subarray(0, lastLine).toString('utf8').split(/\r?\n/);
  const header = headerSchema.parse(JSON.parse(lines[0]));
  events.push({
    source: `dsh:${header.id}`, session: header.id, position: 1, eventId: 'header', turn: 'unknown',
    type: 'session.observed', activity: 'opened', timestamp: header.createdAt,
    ...(workspacePath(header.cwd) ? { info: { workspace: header.cwd } } : {}),
  });
  let turn = 'unknown';
  for (const [index, line] of lines.slice(1).entries()) {
    const record = recordSchema.parse(JSON.parse(line));
    if (record.seq !== index) throw new Error(`DSH journal expected seq ${index}, got ${record.seq}`);
    if (record.type === 'turn/start' && Number.isSafeInteger(record.data.turn)) turn = String(record.data.turn);
    events.push(normalize(header.id, record, turn));
  }
  return { events, incomplete: incompleteFrame || lastLine + 1 < decoded.length };
}

export function scanDsh(engine: Engine, path: string) {
  const { events, incomplete } = readDsh(path);
  if (!events.length) return { ingested: 0, incomplete };
  const source = events[0].source;
  const ingested = engine.receiveDsh(events, source, resolve(path));
  return { source, ingested, incomplete };
}
