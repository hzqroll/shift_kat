import { isDeepStrictEqual } from 'node:util';
import { questionKey, type SourceEvent } from './source.js';
import { openStore } from './storage.js';
import type { NativeClient, NativeSession } from './native-session.js';
import type { Fact, WorkQuestion } from './evidence.js';

export const channels = ['system', 'dingtalk'] as const;
export type Channel = typeof channels[number];
type DeliveryState = 'queued' | 'sending' | 'accepted' | 'rejected' | 'unknown' | 'withdrawn';
export type DeliveryOutcome = Extract<DeliveryState, 'accepted' | 'rejected' | 'unknown'>;

interface EventRow {
  seq: number;
  question_id: string | null;
}

interface Question {
  id: string;
  source: string;
  session: string;
  turn: string;
  openedEventId: string | number;
  text: string;
  version: number;
  answeredEventId: string | number | null;
}

export interface Notice {
  questionId: string;
  openedEventId: string | number;
  text: string;
}

interface Delivery {
  questionId: string;
  channel: Channel;
  state: DeliveryState;
}

export class Engine {
  private readonly db;

  constructor(path: string, readOnly = false) {
    this.db = openStore(path, readOnly);
  }

  close() {
    this.db.close();
  }

  receive(event: SourceEvent, enrichDshUsage = false): boolean {
    return this.db.transaction(() => {
      const cursor = this.db.prepare('SELECT position FROM source_cursors WHERE source = ?')
        .pluck().get(event.source) as number | undefined;
      const position = cursor ?? 0;
      if (event.position <= position) {
        const previous = this.db.prepare('SELECT body FROM events WHERE source = ? AND position = ?')
          .pluck().get(event.source, event.position) as string | undefined;
        const stored = previous && JSON.parse(previous);
        const canonical = JSON.parse(JSON.stringify(event));
        if (previous && isDeepStrictEqual(stored, canonical)) return false;
        // A legacy reader can have stored the same immutable source record with fewer fields.
        if (enrichDshUsage && stored) {
          const comparable = { ...canonical };
          if (!Object.hasOwn(stored, 'info')) delete comparable.info;
          else if (stored.info && comparable.info) {
            comparable.info = {...comparable.info};
            for (const key of ['files','failed']) if (!Object.hasOwn(stored.info,key)) delete comparable.info[key];
          }
          if (!Object.hasOwn(stored, 'stepTokens')) delete comparable.stepTokens;
          if (isDeepStrictEqual(stored, comparable)) {
            this.db.prepare('UPDATE events SET body = ? WHERE source = ? AND position = ?')
              .run(JSON.stringify(event), event.source, event.position);
            return false;
          }
        }
        throw new Error(`Source ${event.source} changed the event at position ${event.position}`);
      }
      if (event.position !== position + 1) {
        throw new Error(`Source ${event.source} expected position ${position + 1}, got ${event.position}`);
      }

      const opening = event.type === 'question.opened';
      const id = opening
        ? event.requestId === undefined
          ? questionKey(event.source, event.session, 'event', event.eventId)
          : questionKey(event.source, event.session, 'request', event.requestId)
        : event.type === 'question.answered' && event.requestId !== undefined
          ? questionKey(event.source, event.session, 'request', event.requestId)
          : null;
      const target = event.type === 'question.answered' && event.answersEventId !== undefined
        ? JSON.stringify(event.answersEventId) : null;
      const seq = this.db.prepare(`
        INSERT INTO events (source, session, position, event_id, type, question_id, answers_event_id, body, needs_route)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(event.source, event.session, event.position, JSON.stringify(event.eventId), event.type,
        id, target, JSON.stringify(event), Number(opening)).lastInsertRowid;

      if (opening) {
        // A reply can reach intake before its opening event.
        const reply = this.db.prepare(`
          SELECT seq FROM events WHERE source = ? AND session = ? AND type = 'question.answered'
            AND (answers_event_id = ? OR question_id = ?)
          ORDER BY seq LIMIT 1
        `).pluck().get(event.source, event.session, JSON.stringify(event.eventId), id) as number | undefined;
        this.db.prepare('INSERT OR IGNORE INTO questions (id, opened_seq) VALUES (?, ?)').run(id, seq);
        if (reply !== undefined) this.answer(id, reply);
      } else if (event.type === 'question.answered') {
        const opened = id ?? this.db.prepare(`
          SELECT question_id FROM events WHERE source = ? AND session = ? AND event_id = ?
            AND type = 'question.opened'
        `).pluck().get(event.source, event.session, target) as string | undefined;
        this.answer(opened, seq);
      }

      this.db.prepare(`
        INSERT INTO source_cursors (source, position) VALUES (?, ?)
        ON CONFLICT(source) DO UPDATE SET position = excluded.position
      `).run(event.source, event.position);
      return true;
    }).immediate();
  }

  private answer(id: string | null | undefined, seq: number | bigint) {
    if (id == null) return;
    this.db.prepare(`
      UPDATE questions SET answered_seq = ?, version = version + 1
      WHERE id = ? AND answered_seq IS NULL
    `).run(seq, id);
    this.db.prepare("UPDATE deliveries SET state = 'withdrawn' WHERE question_id = ? AND state = 'queued'")
      .run(id);
  }

  receiveDsh(events: SourceEvent[], source: string, file?: string): number {
    return this.db.transaction(() => {
      const cursor = this.db.prepare('SELECT position FROM source_cursors WHERE source = ?')
        .pluck().get(source) as number | undefined;
      if ((cursor ?? 0) > events.length) throw new Error('DSH journal is shorter than its committed cursor');
      let ingested = 0;
      for (const event of events) if (this.receive(event, true)) ingested++;
      const workspace = events[0]?.info?.workspace;
      if (workspace) {
        let edited = 0;
        for (const event of events) if (event.info?.files?.length || event.info?.action?.startsWith('编辑 '))
          edited = Math.max(edited,event.timestamp ?? 0);
        this.rememberWorkspaceChange(workspace,edited);
      }
      // Route the complete observed prefix. Requests already answered in it remain in history.
      this.route(source, []);
      if (file && events.length) this.db.prepare('INSERT INTO dsh_files VALUES (?,?,?) ON CONFLICT(path) ' +
        'DO UPDATE SET session=excluded.session,last_at=excluded.last_at')
        .run(file,events[0].session,events.at(-1)?.timestamp ?? 0);
      return ingested;
    }).immediate();
  }

  dshFiles() {
    return this.db.prepare('SELECT path,session,last_at AS lastAt FROM dsh_files').all() as {
      path: string; session: string; lastAt: number;
    }[];
  }

  private rememberWorkspaceChange(workspace: string, at: number) {
    if (at > 0) this.db.prepare('INSERT INTO workspace_changes VALUES (?,?) ON CONFLICT(workspace) DO UPDATE SET at=excluded.at WHERE excluded.at > workspace_changes.at').run(workspace,at);
  }

  workspaceChanges(): Map<string,number> {
    const rows = this.db.prepare('SELECT workspace,at FROM workspace_changes').all() as {workspace:string;at:number}[];
    return new Map(rows.map(row=>[row.workspace,row.at]));
  }

  replaceNativeSessions(client: NativeClient, sessions: NativeSession[]): number {
    return this.db.transaction(() => {
      const previous = this.db.prepare('SELECT id, body FROM native_sessions WHERE client = ?')
        .all(client) as { id: string; body: string }[];
      const retained = new Set(sessions.map(session => session.id));
      const old = new Map(previous.map(row => [row.id, row.body]));
      const remove = this.db.prepare('DELETE FROM native_sessions WHERE client = ? AND id = ?');
      const keepLast = this.db.prepare('UPDATE native_sessions SET body = ? WHERE client = ? AND id = ?');
      let changed = 0;
      for (const row of previous) {
        if (retained.has(row.id)) continue;
        const last: NativeSession = JSON.parse(row.body);
        if (last.questions?.some(q => q.answeredAt === undefined)) {
          if (!last.observedOffline) changed += keepLast.run(JSON.stringify({...last, observedOffline: true}), client, row.id).changes;
        } else changed += remove.run(client, row.id).changes;
      }
      const upsert = this.db.prepare(`
        INSERT INTO native_sessions (client, id, body) VALUES (?, ?, ?)
        ON CONFLICT(client, id) DO UPDATE SET body = excluded.body WHERE body <> excluded.body
      `);
      const record = this.db.prepare("INSERT INTO native_facts VALUES (?,?,?,?,?,?) ON CONFLICT(client,session,turn,event) " +
        "DO UPDATE SET body=excluded.body WHERE json_extract(excluded.body,'$.handoff')=1 AND json_extract(native_facts.body,'$.handoff') IS NULL");
      const saveQuestion = this.db.prepare("INSERT INTO native_questions VALUES (?,?,?,?,?) ON CONFLICT(client,session,turn,request) " +
        "DO UPDATE SET body = excluded.body WHERE json_extract(native_questions.body,'$.answeredAt') IS NULL");
      const getQuestions = this.db.prepare("SELECT body FROM native_questions WHERE client = ? AND session = ? " +
        "ORDER BY json_extract(body,'$.at'),rowid").pluck();
      const trim = this.db.prepare('DELETE FROM native_facts WHERE rowid IN (SELECT rowid FROM native_facts ' +
        'WHERE client = ? AND session = ? ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET 64)');
      for (const session of sessions) {
        const previousBody = old.get(session.id);
        const prior: NativeSession | undefined = previousBody ? JSON.parse(previousBody) : undefined;
        const view = prior && (session.observedOffline || session.lastAt < prior.lastAt) ?
          {...prior, observedOffline:true} : {...session};
        for (const q of session.questions ?? []) {
          saveQuestion.run(client,session.id,q.turn,q.id,JSON.stringify(q));
        }
        if (session.questions || prior?.questions) view.questions = (getQuestions.all(client,session.id) as string[])
          .map(body => JSON.parse(body) as WorkQuestion);
        const written = upsert.run(client, session.id, JSON.stringify(view)).changes;
        if (!written) continue;
        changed += written;
        let modified = session.lastWorkspaceEditAt ?? 0;
        for (const f of session.facts ?? []) {
          record.run(client, session.id, f.turn, f.id, f.at, JSON.stringify(f));
          if (f.files?.length || f.kind==='action' && f.text.startsWith('编辑 ')) modified=Math.max(modified,f.at);
        }
        if (session.workspace) this.rememberWorkspaceChange(session.workspace,modified);
        trim.run(client, session.id);
      }
      return changed;
    }).immediate();
  }

  readNativeSessions(): NativeSession[] {
    const version = Number(this.db.pragma('user_version',{simple:true}));
    if (version < 2) return [];
    const facts = version >= 3 ? this.db.prepare('SELECT body FROM native_facts WHERE client = ? AND session = ? ORDER BY at, rowid').pluck() : undefined;
    return (this.db.prepare('SELECT body FROM native_sessions').pluck().all() as string[]).map(body => {
      const session: NativeSession = JSON.parse(body);
      if (facts) session.facts = (facts.all(session.client, session.id) as string[]).map(row => JSON.parse(row) as Fact);
      return session;
    });
  }

  pendingNativeIds(client: NativeClient): Set<string> {
    const rows = this.db.prepare("SELECT DISTINCT session FROM native_questions WHERE client = ? AND json_extract(body,'$.answeredAt') IS NULL").pluck().all(client);
    return new Set(rows as string[]);
  }

  readDshEvents(only?: ReadonlySet<string>): SourceEvent[] {
    const rows = only ? this.db.prepare('SELECT body FROM events WHERE source IN (SELECT value FROM json_each(?)) ORDER BY seq')
      .pluck().all(JSON.stringify([...only].map(id=>'dsh:'+id))) :
      this.db.prepare("SELECT body FROM events WHERE source GLOB 'dsh:*' ORDER BY seq").pluck().all();
    return (rows as string[]).map(body => JSON.parse(body) as SourceEvent);
  }

  route(source: string | null = null, enabledChannels: readonly Channel[] = channels): void {
    this.db.transaction(() => {
      const openings = this.db.prepare(`
        SELECT seq, question_id FROM events WHERE needs_route = 1 AND (? IS NULL OR source = ?) ORDER BY seq
      `).all(source, source) as EventRow[];
      for (const event of openings) {
        const notice = this.db.prepare(`
          INSERT OR IGNORE INTO notices (question_id, question_version)
          SELECT id, version FROM questions WHERE id = ? AND answered_seq IS NULL
        `).run(event.question_id);
        if (notice.changes) {
          const insert = this.db.prepare("INSERT INTO deliveries VALUES (?, ?, 'queued')");
          for (const channel of enabledChannels) insert.run(event.question_id, channel);
        }
        this.db.prepare('UPDATE events SET needs_route = 0 WHERE seq = ?').run(event.seq);
      }
    }).immediate();
  }

  claim(channel: Channel): Notice | undefined {
    return this.db.transaction(() => {
      const notice = this.db.prepare(`
        SELECT d.question_id AS questionId, json_extract(e.body, '$.eventId') AS openedEventId,
          json_extract(e.body, '$.text') AS text
        FROM deliveries d
        JOIN notices n ON n.question_id = d.question_id
        JOIN questions q ON q.id = n.question_id
        JOIN events e ON e.seq = q.opened_seq
        WHERE d.channel = ? AND d.state = 'queued'
          AND q.answered_seq IS NULL AND q.version = n.question_version
        ORDER BY q.opened_seq LIMIT 1
      `).get(channel) as Notice | undefined;
      if (notice) {
        this.db.prepare("UPDATE deliveries SET state = 'sending' WHERE question_id = ? AND channel = ?")
          .run(notice.questionId, channel);
      }
      return notice;
    }).immediate();
  }

  finish(questionId: string, channel: Channel, state: DeliveryOutcome): void {
    this.db.prepare(`
      UPDATE deliveries SET state = ? WHERE question_id = ? AND channel = ? AND state = 'sending'
    `).run(state, questionId, channel);
  }

  // Call only when taking over from a stopped dispatcher. Its outstanding effects are ambiguous.
  recoverInterrupted(): void {
    this.db.prepare("UPDATE deliveries SET state = 'unknown' WHERE state = 'sending'").run();
  }

  snapshot() {
    return this.db.transaction(() => {
      const questions = this.db.prepare(`
        SELECT q.id, e.source, e.session, json_extract(e.body, '$.turn') AS turn,
          json_extract(e.body, '$.eventId') AS openedEventId,
          json_extract(e.body, '$.text') AS text, q.version,
          json_extract(a.body, '$.eventId') AS answeredEventId
        FROM questions q JOIN events e ON e.seq = q.opened_seq
          LEFT JOIN events a ON a.seq = q.answered_seq ORDER BY q.opened_seq
      `).all() as Question[];
      const notices = this.db.prepare(`
        SELECT n.question_id AS questionId, json_extract(e.body, '$.eventId') AS openedEventId,
          json_extract(e.body, '$.text') AS text
        FROM notices n JOIN questions q ON q.id = n.question_id
          JOIN events e ON e.seq = q.opened_seq ORDER BY q.opened_seq
      `).all() as Notice[];
      return {
        uniqueEvents: this.db.prepare('SELECT count(*) FROM events').pluck().get() as number,
        cursors: this.db.prepare('SELECT source, position FROM source_cursors ORDER BY source')
          .all() as { source: string; position: number }[],
        pendingQuestions: questions.filter(q => q.answeredEventId === null),
        answeredQuestions: questions.filter(q => q.answeredEventId !== null),
        logicalNotifications: notices.length,
        notices,
        deliveries: this.db.prepare(`
          SELECT question_id AS questionId, channel, state FROM deliveries ORDER BY question_id, channel
        `).all() as Delivery[],
      };
    })();
  }
}
