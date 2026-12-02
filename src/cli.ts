import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync, renameSync, unlink, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Engine, type Channel, type Notice } from './engine.js';
import { readSource } from './source.js';
import { dispatch } from './outbox.js';
import { scanDsh } from './dsh.js';
import { startMonitorServer } from './server.js';

const usage = [
  'shiftkat replay --db FILE --input FILE.jsonl',
  'shiftkat status --db FILE',
  'shiftkat dsh-scan --db FILE --input session.v4.jsonl.zstd',
  'shiftkat serve-dsh --db FILE --input session.v4.jsonl.zstd [--port 0] [--open]',
  'shiftkat serve --db FILE [--dsh-log FILE | --dsh-root DIR] [--codex-db FILE] [--zcode-db FILE] [--claude-root DIR] [--port 0] [--open]',
].join('\n');

function openPairedDashboard(database: string, url: string) {
  const pairing = database + '.pairing';
  const temp = pairing + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, process.pid + ' ' + url + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(temp, pairing);
  } catch {
    unlink(temp, () => {}); // A failed write may have left a partial private file.
    console.error('Could not save the local pairing shortcut.');
  }
  execFile('open', [url], error => {
    if (error) {
      console.error('The browser could not open. Use the private link below.');
      console.log(url);
    }
  });
}

function receiverPath(db: string, channel: Channel): string {
  return `${db}.${channel}.jsonl`;
}

function countReceipts(path: string): number {
  try {
    return readFileSync(path, 'utf8').split('\n').filter(line => line.length > 0).length;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      db: { type: 'string' }, input: { type: 'string' }, port: { type: 'string' }, help: { type: 'boolean' },
      open: { type: 'boolean' },
      'dsh-log': { type: 'string' }, 'codex-db': { type: 'string' }, 'zcode-db': { type: 'string' },
      'dsh-root': { type: 'string' }, 'claude-root': { type: 'string' },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const [command] = positionals;
  const path = values.db;
  if (positionals.length !== 1 || !path) throw new Error(usage);
  const adapterOptions = [values['dsh-log'], values['codex-db'], values['zcode-db'], values['dsh-root'], values['claude-root']];
  if (command !== 'serve' && adapterOptions.some(value => value !== undefined)) throw new Error(usage);
  if ((command === 'serve-dsh' && values.input) || (command === 'serve' && values.input === undefined)) {
    const port = Number(values.port ?? 0);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid TCP port');
    const sources = command === 'serve-dsh' ? { dsh: values.input } : {
      dsh: values['dsh-log'],
      dshRoot: values['dsh-root'] ?? (values['dsh-log'] ? undefined : join(homedir(), '.dsh', 'sessions')),
      claude: values['claude-root'] ?? join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects'),
      codex: values['codex-db'] ?? join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'state_5.sqlite'),
      zcode: values['zcode-db'] ?? join(homedir(), '.zcode', 'cli', 'db', 'db.sqlite'),
    };
    const { server, token } = startMonitorServer(sources, path, port);
    server.once('listening', () => {
      const address = server.address();
      if (!address || typeof address === 'string') return;
      const url = `http://127.0.0.1:${address.port}/connect/${token}`;
      if (values.open && process.platform === 'darwin') openPairedDashboard(path, url);
      else console.log(url);
    });
    return;
  }
  if (values.port !== undefined || values.open) throw new Error(usage);
  if (command === 'dsh-scan' && values.input) {
    const engine = new Engine(path);
    try {
      const scan = scanDsh(engine, values.input);
      console.log(JSON.stringify({ scan, ...engine.snapshot() }, null, 2));
    } finally {
      engine.close();
    }
    return;
  }
  if (!((command === 'replay' && values.input) || (command === 'status' && !values.input))) throw new Error(usage);
  const events = command === 'replay' ? readSource(values.input!) : null;
  const system = receiverPath(path, 'system');
  const dingtalk = receiverPath(path, 'dingtalk');
  const receiver = (file: string) => (notice: Notice) => {
    appendFileSync(file, JSON.stringify(notice) + '\n', { mode: 0o600, flush: true });
    return 'accepted' as const;
  };

  const engine = new Engine(path, command === 'status');
  try {
    if (events) {
      // A replay invocation owns the local dispatcher. Status can be queried separately.
      engine.recoverInterrupted();
      const receivers = { system: receiver(system), dingtalk: receiver(dingtalk) };
      for (const event of events) {
        engine.receive(event);
        engine.route();
        dispatch(engine, receivers);
      }
      engine.route();
      dispatch(engine, receivers);
    }
    console.log(JSON.stringify({
      ...engine.snapshot(),
      simulatedReceipts: { system: countReceipts(system), dingtalk: countReceipts(dingtalk) },
    }, null, 2));
  } finally {
    engine.close();
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
