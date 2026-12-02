import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Engine, type Notice } from '../src/engine.js';
import { dispatch, type Receivers } from '../src/outbox.js';
import { readSource, type SourceEvent } from '../src/source.js';

const fixture = fileURLToPath(new URL('../verification/fixtures/two-questions.jsonl', import.meta.url));
const cursor = [{ source: 'test-source', position: 5 }];

describe('ShiftKat replay', () => {
  let folder: string;
  let db: string;
  let engine: Engine;
  let system: Notice[];
  let dingtalk: Notice[];
  let receivers: Receivers;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'shiftkat-test-'));
    db = join(folder, 'replay.sqlite');
    engine = new Engine(db);
    system = [];
    dingtalk = [];
    receivers = {
      system: notice => { system.push(notice); return 'accepted'; },
      dingtalk: notice => { dingtalk.push(notice); return 'accepted'; },
    };
  });

  afterEach(() => {
    engine.close();
    rmSync(folder, { recursive: true, force: true });
  });

  function restart() {
    engine.close();
    engine = new Engine(db);
    engine.recoverInterrupted();
  }

  function deliver(event: SourceEvent) {
    engine.receive(event);
    engine.route();
    dispatch(engine, receivers);
  }

  test('a duplicate opening, ordinary input and a late reply leave only the second question', () => {
    const events = readSource(fixture);
    const pendingByStep = [[41], [41], [], [49], [49], [49]];
    const noticesByStep = [1, 1, 1, 2, 2, 2];
    for (const [step, event] of events.entries()) {
      deliver(event);
      const snapshot = engine.snapshot();
      expect(snapshot.pendingQuestions.map(q => q.openedEventId)).toEqual(pendingByStep[step]);
      expect(snapshot.logicalNotifications).toBe(noticesByStep[step]);
    }
    const before = engine.snapshot();
    expect(before).toMatchObject({
      uniqueEvents: 5,
      cursors: cursor,
      answeredQuestions: [{ openedEventId: 41, answeredEventId: 42, version: 2 }],
    });
    expect(before.pendingQuestions[0].id).not.toBe(before.answeredQuestions[0].id);

    restart();
    for (const event of events) deliver(event);
    expect(engine.snapshot()).toEqual(before);
    expect(system.map(n => n.openedEventId)).toEqual([41, 49]);
    expect(dingtalk.map(n => n.openedEventId)).toEqual([41, 49]);
  });

  const base = { source: 'race', session: 's1', turn: 't1' };

  test.each([false, true])('answer committed with Router paused, lost system receipt = %s', lostReceipt => {
    engine.receive({ ...base, position: 1, eventId: 'B', type: 'question.opened', text: 'B?' });
    engine.receive({ ...base, position: 2, eventId: 'C', type: 'question.opened', text: 'C?' });
    engine.route();
    if (lostReceipt) {
      const claimed = engine.claim('system');
      expect(claimed?.openedEventId).toBe('B');
      receivers.system(claimed!);
    }
    engine.receive({ ...base, position: 3, eventId: 'answer-B', type: 'question.answered', answersEventId: 'B' });
    restart();

    // The sender can run first, even if the router never resumes.
    dispatch(engine, receivers);
    expect(system.map(n => n.openedEventId)).toEqual(lostReceipt ? ['B', 'C'] : ['C']);
    expect(dingtalk.map(n => n.openedEventId)).toEqual(['C']);
    const snapshot = engine.snapshot();
    const [answered] = snapshot.answeredQuestions;
    expect(answered).toMatchObject({ openedEventId: 'B', answeredEventId: 'answer-B' });
    expect(snapshot.pendingQuestions.map(q => q.openedEventId)).toEqual(['C']);
    expect(snapshot.deliveries.filter(d => d.questionId === answered.id)).toEqual([
      { questionId: answered.id, channel: 'dingtalk', state: 'withdrawn' },
      { questionId: answered.id, channel: 'system', state: lostReceipt ? 'unknown' : 'withdrawn' },
    ]);
    expect(snapshot.logicalNotifications).toBe(2);
    engine.route();
    dispatch(engine, receivers);
    expect(engine.snapshot()).toEqual(snapshot);
  });

  test('an earlier observed answer prevents a later opening from creating a reminder', () => {
    deliver({ ...base, position: 1, eventId: 9, type: 'question.answered', answersEventId: 8 });
    deliver({ ...base, position: 2, eventId: 8, type: 'question.opened', requestId: 'native', text: 'B?' });
    deliver({ ...base, position: 3, eventId: 10, type: 'question.opened', requestId: 'native', text: 'B?' });
    expect(engine.snapshot()).toMatchObject({
      uniqueEvents: 3,
      pendingQuestions: [],
      answeredQuestions: [{ openedEventId: 8, answeredEventId: 9 }],
      logicalNotifications: 0,
      deliveries: [],
    });
  });

  test('an invalid intake does not move the cursor or skip the missing event', () => {
    const [first, , answer, second] = readSource(fixture);
    deliver(first);
    expect(() => engine.receive(second)).toThrow('expected position 2');
    expect(() => engine.receive({ ...first, turn: 'other' })).toThrow('changed the event');
    expect(engine.snapshot()).toMatchObject({ uniqueEvents: 1, cursors: [{ source: 'test-source', position: 1 }] });
    deliver(answer);
    deliver(second);
    expect(engine.snapshot().pendingQuestions.map(q => q.openedEventId)).toEqual([49]);
  });

  test('the CLI and its two independent receipt files survive a separate replay process', () => {
    const cli = fileURLToPath(new URL('../dist/src/cli.js', import.meta.url));
    const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [cli, ...args, '--db', db], {
      encoding: 'utf8',
    }));
    const first = run('replay', '--input', fixture);
    expect(first).toMatchObject({
      uniqueEvents: 5,
      cursors: cursor,
      pendingQuestions: [{ openedEventId: 49 }],
      logicalNotifications: 2,
      simulatedReceipts: { system: 2, dingtalk: 2 },
    });
    expect(run('replay', '--input', fixture)).toEqual(first);
    expect(run('status')).toEqual(first);
  });
});
