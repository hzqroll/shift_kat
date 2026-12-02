import { appendFileSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { constants, zstdCompressSync } from 'node:zlib';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { readDsh, scanDsh } from '../src/dsh.js';
import { Engine } from '../src/engine.js';
import { dshOverview } from '../src/overview.js';

const rows = readFileSync(new URL('../verification/fixtures/dsh-approval.jsonl', import.meta.url), 'utf8')
  .trimEnd().split('\n');
const frame = (text: string) => zstdCompressSync(Buffer.from(text), { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
const wholeFrame = (...lines: string[]) => frame(lines.join('\n') + '\n');
let folder: string;
let db: string;
let input: string;
let engine: Engine;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'shiftkat-dsh-test-'));
  db = join(folder, 'shiftkat.sqlite');
  input = join(folder, 'session.v4.jsonl.zstd');
  engine = new Engine(db);
});

afterEach(() => {
  engine.close();
  rmSync(folder, { recursive: true, force: true });
});

test('reads only complete frames and lines, clears the matched approval, and can replay after restart', () => {
  const firstPart = wholeFrame(...rows.slice(0, 4));
  const approval = wholeFrame(rows[4]);
  const almostComplete = approval.subarray(0, -1);
  writeFileSync(input, Buffer.concat([firstPart, almostComplete]));
  expect(scanDsh(engine, input)).toMatchObject({ ingested: 4, incomplete: true });
  expect(engine.snapshot().pendingQuestions).toEqual([]);
  appendFileSync(input, approval.subarray(-1));
  expect(scanDsh(engine, input)).toMatchObject({ ingested: 1, incomplete: false });

  const now = 1795824010000;
  expect(dshOverview(engine, now, true)).toMatchObject({
    sessions: [{ state: 'waiting', title: '确认示例操作' }],
    notices: [{ answered: false }],
  });

  const split = Math.floor(rows[5].length / 2);
  appendFileSync(input, frame(rows[5].slice(0, split)));
  expect(scanDsh(engine, input)).toMatchObject({ ingested: 0, incomplete: true });
  appendFileSync(input, frame(rows[5].slice(split) + '\n'));
  expect(scanDsh(engine, input)).toMatchObject({ ingested: 1, incomplete: false });
  expect(engine.snapshot().pendingQuestions).toHaveLength(1);

  appendFileSync(input, wholeFrame(...rows.slice(6)));
  expect(scanDsh(engine, input)).toMatchObject({ ingested: 2, incomplete: false });
  const snapshot = engine.snapshot();
  expect(snapshot).toMatchObject({
    uniqueEvents: 8,
    cursors: [{ source: 'dsh:session-approval-example', position: 8 }],
    pendingQuestions: [],
    answeredQuestions: [{ openedEventId: 3, answeredEventId: 5 }],
    logicalNotifications: 1,
    deliveries: [],
  });
  expect(dshOverview(engine, now, true)).toMatchObject({
    sessions: [{ state: 'done' }],
    notices: [{ answered: true }],
  });
  engine.close();
  engine = new Engine(db);
  expect(scanDsh(engine, input)).toMatchObject({ ingested: 0, incomplete: false });
  expect(engine.snapshot()).toEqual(snapshot);
});

test('first scan quietly reconciles approvals answered within the initial history', () => {
  writeFileSync(input, wholeFrame(...rows));
  scanDsh(engine, input);
  expect(engine.snapshot()).toMatchObject({ pendingQuestions: [], logicalNotifications: 0 });
});

test('rejects a shorter or rewritten journal without advancing or altering the committed snapshot', () => {
  writeFileSync(input, wholeFrame(...rows));
  scanDsh(engine, input);
  const before = engine.snapshot();
  truncateSync(input, 0);
  writeFileSync(input, wholeFrame(...rows.slice(0, 5)));
  expect(() => scanDsh(engine, input)).toThrow('shorter than its committed cursor');
  writeFileSync(input, wholeFrame(...rows.map((line, index) => index === 2 ? line.replace('确认示例操作', '改写标题') : line)));
  expect(() => scanDsh(engine, input)).toThrow('changed the event at position 3');
  expect(engine.snapshot()).toEqual(before);
});

test('an ended session counts in the past hour from its last event, based on the server clock', () => {
  writeFileSync(input, wholeFrame(...rows));
  scanDsh(engine, input);
  const lastAt = JSON.parse(rows.at(-1)!).time;
  for (const [now, recent] of [
    [lastAt, true],
    [lastAt + 3_600_000 - 1, true],
    [lastAt + 3_600_000, false],
    [lastAt - 1, false],
  ] as const) {
    expect(dshOverview(engine, now, true)).toMatchObject({
      asOf: now,
      sessions: [{ state: 'done', withinLastHour: recent }],
    });
  }
});

test('keeps an open turn visible when the DSH journal goes quiet during a long operation', () => {
  writeFileSync(input, wholeFrame(...rows.slice(0, 4)));
  scanDsh(engine, input);
  const lastAt = JSON.parse(rows[3]).time;
  expect(dshOverview(engine, lastAt + 119_000, true).sessions[0]).toMatchObject({
    state: 'running', hasOpenTurn: true, inCurrentView: true,
  });
  expect(dshOverview(engine, lastAt + 180_000, true).sessions[0]).toMatchObject({
    state: 'unknown', hasOpenTurn: true, inCurrentView: true, withinLastHour: true,
  });
  expect(dshOverview(engine, lastAt + 3_600_000, true).sessions[0]).toMatchObject({
    state: 'unknown', inCurrentView: false,
  });

  appendFileSync(input, wholeFrame(...rows.slice(4)));
  scanDsh(engine, input);
  expect(dshOverview(engine, lastAt + 180_000, true).sessions[0]).toMatchObject({
    state: 'done', hasOpenTurn: false, inCurrentView: false, withinLastHour: true,
  });
});

test('a journal header by itself does not establish a running turn', () => {
  writeFileSync(input, wholeFrame(rows[0]));
  scanDsh(engine, input);
  expect(dshOverview(engine, 1795824001000, true).sessions[0]).toMatchObject({
    state: 'unknown', hasOpenTurn: false, inCurrentView: false,
  });
});

test('keeps an approval and its evidence until the matching decision, including after a legacy rescan', () => {
  const evidenceRows = rows.map((line, i) => {
    const item = JSON.parse(line);
    if (i === 0) item.cwd = '/work/export';
    if (item.type === 'approval/asked') item.data.reason = '需要读取历史样本来验证附件文件名';
    return JSON.stringify(item);
  });
  writeFileSync(input, wholeFrame(...evidenceRows.slice(0, 6)));
  const legacy = readDsh(input).events.map(({info, ...event}) => event);
  engine.receiveDsh(legacy, legacy[0].source);
  scanDsh(engine, input);
  expect(dshOverview(engine, Date.now(), true).sessions[0]).toMatchObject({
    workspace: '/work/export', questions: [{ reason: '需要读取历史样本来验证附件文件名' }],
  });
  appendFileSync(input, wholeFrame(...evidenceRows.slice(6)));
  scanDsh(engine, input);
  expect(dshOverview(engine, Date.now(), true).sessions[0].questions[0].answeredAt).toBeTruthy();
});

test('enriches older DSH events in place and totals input, output and cache once per turn', () => {
  const log = (seq: number, type: string, data: object) => JSON.stringify({ seq, type, time: 1795824010000 + seq, data });
  const message = (seq: number, usage: object) => log(seq, 'assistant/message', { turn: 1, step: seq, usage });
  writeFileSync(input, wholeFrame(rows[0], rows[1], message(1, { inputTokens: 12, outputTokens: 4, cacheReadTokens: 8 }),
    message(2, { totalTokens: 8, inputTokens: 4, outputTokens: 4 })));
  const legacy = readDsh(input).events.map(event => {
    if (event.type !== 'session.observed') return event;
    const { stepTokens, ...old } = event;
    return old;
  });
  engine.receiveDsh(legacy, legacy[0].source);
  expect(scanDsh(engine, input).ingested).toBe(0);
  expect(dshOverview(engine, Date.now(), true).sessions[0].turnTokens).toBe(32);
  appendFileSync(input, wholeFrame(log(3, 'turn/start', { turn: 2 })));
  scanDsh(engine, input);
  const session = dshOverview(engine, Date.now(), true).sessions[0];
  expect(session.previousTurns).toEqual([{ startedAt: JSON.parse(rows[1]).time, tokens: 32 }]);
  expect(session.turnTokens).toBeUndefined();
  expect(scanDsh(engine, input).ingested).toBe(0);
});
