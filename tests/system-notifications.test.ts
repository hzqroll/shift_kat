import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createSystemNotifications, SystemNotificationError } from '../src/system-notifications.js';

let supportDirectory: string;
beforeEach(async () => { supportDirectory = await mkdtemp(join(tmpdir(), 'shiftkat-test-notices-')); });
afterEach(async () => { await rm(supportDirectory, { recursive: true, force: true }); });

const url = 'http://127.0.0.1:39117/notice/' + 'a'.repeat(48);
const id = 'agent-turn-3/question-2';
const hash = createHash('sha256').update(id).digest('hex');
const notice = { id, title: '  Codex 等你选图片格式  ', body: 'PNG  \n 或 JPG', url };

test('checking permission has no authorization side effect, and concurrent explicit enables prompt once', async () => {
  const exchange = vi.fn(async ({ operation }: { operation: string }) => operation === 'status'
    ? { ok: true, permission: 'notDetermined' as const, detail: '待授权' }
    : { ok: true, permission: 'granted' as const, detail: '允许' });
  const channel = createSystemNotifications({ platform: 'darwin', exchange, supportDirectory });
  const [first, second] = await Promise.all([channel.status(), channel.status()]);
  expect(first).toEqual(second);
  expect(first.permission).toBe('notDetermined');
  expect(exchange.mock.calls.map(([c]) => c.operation)).toEqual(['status']);
  await Promise.all([channel.enable(), channel.enable()]);
  expect((await channel.status()).permission).toBe('granted');
  expect(exchange.mock.calls.map(([c]) => c.operation)).toEqual(['status', 'enable']);
  channel.close();
});

test('opaque identifiers retrieve the exact local case after restart and after a crossing answer', async () => {
  const exchange = vi.fn(async (_command: { operation: string }) => ({ ok: true }));
  const channel = createSystemNotifications({ platform: 'darwin', exchange, supportDirectory });
  await channel.send(notice);
  expect(exchange).toHaveBeenCalledWith({ operation: 'send', id: hash, title: 'Codex 等你选图片格式', body: 'PNG 或 JPG' });
  const path = join(supportDirectory, 'NotificationLinks', hash);
  expect(await readFile(path, 'utf8')).toBe(url);
  expect((await stat(path)).mode & 0o077).toBe(0);
  channel.close();

  const restarted = createSystemNotifications({ platform: 'darwin', exchange, supportDirectory });
  const next = url.replace('39117', '41089');
  await restarted.updateTarget!(id, next);
  expect(exchange).toHaveBeenCalledTimes(1);
  expect(await readFile(path, 'utf8')).toBe(next);
  await restarted.withdraw(id);
  expect(exchange).toHaveBeenLastCalledWith({ operation: 'withdraw', id: hash });
  expect(await readFile(path + '.resolved', 'utf8')).toBe(next);
  restarted.close();
});

test('foreign targets, arbitrary localhost paths, and embedded credentials never reach the system', async () => {
  const exchange = vi.fn(async () => ({ ok: true }));
  const channel = createSystemNotifications({ platform: 'darwin', exchange, supportDirectory });
  const invalid = [url.replace('127.0.0.1', 'example.org'), url + '?token=x', url + '#fragment',
    url.replace('39117', '99999'), url.replace('notice', 'connect'), url.replace('127.0.0.1', 'x@127.0.0.1')];
  for (const address of invalid)
    await expect(channel.send({ ...notice, url: address })).rejects.toMatchObject({ outcome: 'rejected' });
  expect(exchange).not.toHaveBeenCalled();
  expect(await readdir(supportDirectory)).toEqual([]);
  channel.close();
});

test('denial and unsupported platforms are visible without a false delivery', async () => {
  const exchange = vi.fn(async ({ operation }: { operation: string }) => operation === 'send'
    ? { ok: false, detail: '系统已关闭通知' } : { ok: true, permission: 'denied' as const, detail: '在系统设置中开启' });
  const channel = createSystemNotifications({ platform: 'darwin', exchange, supportDirectory });
  expect((await channel.status()).permission).toBe('denied');
  await expect(channel.send(notice)).rejects.toMatchObject({ outcome: 'rejected', message: '系统已关闭通知' });
  exchange.mockClear();
  const linux = createSystemNotifications({ platform: 'linux', exchange, supportDirectory });
  expect((await linux.status()).permission).toBe('unavailable');
  expect((await linux.enable()).permission).toBe('unavailable');
  await expect(linux.send(notice)).rejects.toMatchObject({ outcome: 'rejected' });
  expect(exchange).not.toHaveBeenCalled();
  channel.close();
  linux.close();
});

test('a missing acknowledgement remains ambiguous and never triggers a second send', async () => {
  const exchange = vi.fn(async () => { throw new SystemNotificationError('未收到回执', 'unknown'); });
  const channel = createSystemNotifications({ platform: 'darwin', exchange, supportDirectory });
  await expect(channel.send(notice)).rejects.toMatchObject({ outcome: 'unknown' });
  expect(exchange).toHaveBeenCalledTimes(1);
  expect(await readFile(join(supportDirectory, 'NotificationLinks', hash), 'utf8')).toBe(url);
  channel.close();
});

test('the included macOS archive matches the current helper source so end users need no compiler', async () => {
  const directory = new URL('../native/macos/', import.meta.url);
  const digest = async (names: string[]) => {
    const sum = createHash('sha256');
    for (const name of names) sum.update(await readFile(new URL(name, directory)));
    return sum.digest('hex');
  };
  const manifest = JSON.parse(await readFile(new URL('bundle.json', directory), 'utf8'));
  expect(manifest.sources).toBe(await digest(['Info.plist', 'main.swift', 'ShiftKat.icns', 'build.sh']));
  expect(manifest.archive).toBe(await digest(['ShiftKat-macOS.zip']));
});
