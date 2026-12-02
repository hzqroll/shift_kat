import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

describe.skipIf(process.platform !== 'darwin')('macOS launcher', () => {
  let dir: string;
  let launcher: string;
  let env: NodeJS.ProcessEnv;

  function tool(name: string, body: string) {
    writeFileSync(join(dir, 'bin', name), '#!/bin/sh\nset -eu\n' + body + '\n', { mode: 0o755 });
  }
  function run() {
    return spawnSync('/bin/bash', [launcher], { cwd: tmpdir(), env, input: '', encoding: 'utf8', timeout: 6000 });
  }
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ShiftKat launcher '));
    launcher = join(dir, 'Start ShiftKat.command');
    copyFileSync(new URL('../Start%20ShiftKat.command', import.meta.url), launcher);
    mkdirSync(join(dir, 'src'));
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'src/cli.ts'), '');
    for (const name of ['package.json', 'package-lock.json']) writeFileSync(join(dir, name), '{}');
    env = { ...process.env, PATH: join(dir, 'bin') + ':/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' };
    tool('curl', 'exit 97');
    tool('open', 'exit 98');
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  test('a second click shares the startup lock, and a later launch reuses installed dependencies', async () => {
    tool('node', [
      'case "$1" in',
      '  -e) exit 0 ;;',
      '  -p) echo test-abi ;;',
      '  dist/src/cli.js) echo serve >> calls; exec /bin/cat ;;',
      '  *) exit 91 ;;',
      'esac',
    ].join('\n'));
    tool('npm', [
      'case "$1" in',
      '  --version) echo 11 ;;',
      '  ci) echo install >> calls; mkdir -p node_modules/.bin; touch node_modules/.bin/tsc; chmod +x node_modules/.bin/tsc ;;',
      '  run) echo build >> calls ;;',
      '  *) exit 92 ;;',
      'esac',
    ].join('\n'));
    const calls = join(dir, 'calls');
    const first = spawn('/bin/bash', [launcher], { cwd: tmpdir(), env });
    const finished = once(first, 'close');
    let errors = '';
    first.stderr.on('data', chunk => { errors += chunk; });
    try {
      await vi.waitFor(() => expect(readFileSync(calls, 'utf8'), errors).toContain('serve'), { timeout: 5000 });
      const second = run();
      expect(second.status).toBe(0);
      expect(second.stdout).toContain('first window');
      expect(readFileSync(calls, 'utf8')).toBe('install\nbuild\nserve\n');
    } finally {
      first.stdin.end();
      await finished;
    }
    expect(run().status).toBe(0);
    expect(readFileSync(calls, 'utf8')).toBe('install\nbuild\nserve\nbuild\nserve\n');
  }, 15000);

  test('a failed checksum stops before extraction and leaves the runtime download retryable', () => {
    tool('node', 'exit 1');
    tool('curl', 'while [ "$1" != -o ]; do shift; done\nprintf "incomplete archive" > "$2"');
    tool('tar', 'touch extracted');
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('FAILED');
    expect(existsSync(join(dir, 'extracted'))).toBe(false);
    expect(readdirSync(join(dir, '.local'))).toEqual(['launcher.lock']);
  });
});
