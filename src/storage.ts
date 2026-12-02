import Database from 'better-sqlite3';

export function openStore(path: string, readOnly = false) {
  const db = new Database(path, { readonly: readOnly, fileMustExist: readOnly });
  try {
    db.pragma('foreign_keys = ON');
    if (!readOnly) db.pragma('journal_mode = WAL');
    db.transaction(() => {
      const version = Number(db.pragma('user_version', { simple: true }));
      if (version === 8 || (readOnly && [1,2,3,4,5,6,7].includes(version))) return;
      if (![0,1,2,3,4,5,6,7].includes(version) || readOnly) throw new Error(`Unsupported ShiftKat schema: ${version}`);
      if (version === 0) db.exec(`
        CREATE TABLE source_cursors (
          source TEXT PRIMARY KEY,
          position INTEGER NOT NULL
        ) STRICT;

        CREATE TABLE events (
          seq INTEGER PRIMARY KEY,
          source TEXT NOT NULL,
          session TEXT NOT NULL,
          position INTEGER NOT NULL,
          event_id TEXT NOT NULL,
          type TEXT NOT NULL,
          question_id TEXT,
          answers_event_id TEXT,
          body TEXT NOT NULL,
          needs_route INTEGER NOT NULL,
          UNIQUE (source, position),
          UNIQUE (source, session, event_id)
        ) STRICT;
        CREATE INDEX events_route ON events(seq) WHERE needs_route = 1;
        CREATE INDEX events_replies_by_id ON events(source, session, answers_event_id)
          WHERE answers_event_id IS NOT NULL;

        CREATE TABLE questions (
          id TEXT PRIMARY KEY,
          opened_seq INTEGER NOT NULL REFERENCES events(seq),
          answered_seq INTEGER REFERENCES events(seq),
          version INTEGER NOT NULL DEFAULT 1
        ) STRICT;

        CREATE TABLE notices (
          question_id TEXT PRIMARY KEY REFERENCES questions(id),
          question_version INTEGER NOT NULL
        ) STRICT;

        CREATE TABLE deliveries (
          question_id TEXT NOT NULL REFERENCES notices(question_id),
          channel TEXT NOT NULL CHECK(channel IN ('system', 'dingtalk')),
          state TEXT NOT NULL CHECK(state IN ('queued', 'sending', 'accepted', 'rejected', 'unknown', 'withdrawn')),
          PRIMARY KEY (question_id, channel)
        ) STRICT;

      `);
      if (version < 2) db.exec(`
        CREATE TABLE native_sessions (
          client TEXT NOT NULL,
          id TEXT NOT NULL,
          body TEXT NOT NULL,
          PRIMARY KEY (client, id)
        ) STRICT;
        PRAGMA user_version = 2;
      `);
      if (version < 3) db.exec('CREATE TABLE native_facts (client TEXT, session TEXT, turn TEXT, event TEXT, at INTEGER NOT NULL, ' +
        'body TEXT NOT NULL, PRIMARY KEY(client, session, turn, event)) STRICT; ' +
        'CREATE INDEX native_fact_time ON native_facts(client, session, at); PRAGMA user_version = 3');
      if (version < 4) db.exec(`
        CREATE TABLE native_questions (client TEXT, session TEXT, turn TEXT, request TEXT, body TEXT NOT NULL,
          PRIMARY KEY(client,session,turn,request)) STRICT;
        INSERT OR IGNORE INTO native_questions
          SELECT s.client, s.id, json_extract(q.value,'$.turn'), json_extract(q.value,'$.id'), q.value
          FROM native_sessions s, json_each(s.body,'$.questions') q;
        CREATE TABLE dsh_files (path TEXT PRIMARY KEY, session TEXT NOT NULL, last_at INTEGER NOT NULL) STRICT;
        PRAGMA user_version = 4;
      `);
      if (version < 5) db.exec(`
        CREATE TABLE workspace_changes (workspace TEXT PRIMARY KEY, at INTEGER NOT NULL) STRICT;
        INSERT INTO workspace_changes
          SELECT json_extract(s.body,'$.workspace'), MAX(f.at) FROM native_facts f
          JOIN native_sessions s ON s.client=f.client AND s.id=f.session
          WHERE json_extract(s.body,'$.workspace') IS NOT NULL
            AND (json_array_length(f.body,'$.files')>0 OR
              (json_extract(f.body,'$.kind')='action' AND json_extract(f.body,'$.text') LIKE '编辑 %'))
          GROUP BY json_extract(s.body,'$.workspace');
        PRAGMA user_version = 5;
      `);
      if (version < 6) db.exec(`
        CREATE TABLE live_attention (
          id TEXT PRIMARY KEY, client TEXT NOT NULL, session TEXT NOT NULL, kind TEXT NOT NULL,
          ticket TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1, acknowledged INTEGER NOT NULL DEFAULT 0,
          delivery TEXT NOT NULL DEFAULT 'pending', retry_at INTEGER NOT NULL DEFAULT 0,
          withdraw INTEGER NOT NULL DEFAULT 0
        ) STRICT;
        CREATE INDEX live_attention_active ON live_attention(active) WHERE active=1;
        CREATE TABLE monitor_settings (key TEXT PRIMARY KEY, value INTEGER NOT NULL) STRICT;
        PRAGMA user_version = 6;
      `);
      if (version < 7) db.exec(`
        ALTER TABLE live_attention ADD COLUMN at INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE live_attention ADD COLUMN title TEXT NOT NULL DEFAULT '';
        ALTER TABLE live_attention ADD COLUMN context TEXT NOT NULL DEFAULT '';
        CREATE INDEX live_attention_recent ON live_attention(at DESC);
        PRAGMA user_version = 7;
      `);
      if (version < 8) db.exec(`
        ALTER TABLE live_attention ADD COLUMN session_title TEXT NOT NULL DEFAULT '';
        CREATE TABLE robot_channels (
          id TEXT PRIMARY KEY, revision INTEGER NOT NULL, enabled_at INTEGER NOT NULL, config TEXT NOT NULL
        ) STRICT;
        CREATE TABLE robot_receipts (
          channel TEXT NOT NULL, event TEXT NOT NULL REFERENCES live_attention(id), revision INTEGER NOT NULL,
          state TEXT NOT NULL, next_at INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
          detail TEXT NOT NULL DEFAULT '', PRIMARY KEY(channel,event)
        ) STRICT;
        CREATE INDEX robot_ready ON robot_receipts(state,next_at);
        PRAGMA user_version = 8;
      `);
    })[readOnly ? 'deferred' : 'immediate']();
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
