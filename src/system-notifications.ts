import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { access, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { homedir, release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const sourceDirectory = fileURLToPath(new URL(
  existsSync(new URL('../native/macos/build.sh', import.meta.url)) ? '../native/macos/' : '../../native/macos/',
  import.meta.url,
));
const unsupported = '本机系统提醒支持 macOS 12 及以上版本。待处理问题仍会保留在工作清单。';

export interface SystemNotificationStatus {
  permission: 'granted' | 'notDetermined' | 'denied' | 'unavailable';
  detail: string;
}

export interface SystemNotice {
  id: string;
  title: string;
  body: string;
  url: string;
}

export interface SystemNotifications {
  status(refresh?: boolean): Promise<SystemNotificationStatus>;
  enable(): Promise<SystemNotificationStatus>;
  send(notice: SystemNotice): Promise<void>;
  withdraw(id: string): Promise<void>;
  updateTarget?(id: string, url: string): Promise<void>;
  close(): void;
}

export class SystemNotificationError extends Error {
  constructor(message: string, readonly outcome: 'rejected' | 'unknown') {
    super(message);
  }
}

type Command = { operation: 'status' | 'enable' } | { operation: 'withdraw'; id: string }
  | { operation: 'send'; id: string; title: string; body: string };
interface Reply { ok: boolean; permission?: SystemNotificationStatus['permission']; detail?: string }
type Exchange = (request: Command) => Promise<Reply>;

function systemID(id: string) {
  if (!id.trim()) throw new SystemNotificationError('提醒缺少问题编号。', 'rejected');
  return createHash('sha256').update(id).digest('hex');
}

function validateTarget(url: string) {
  const match = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/notice\/[a-f0-9]{48}$/.exec(url);
  if (!match || Number(match[1]) < 1 || Number(match[1]) > 65535)
    throw new SystemNotificationError('提醒需要有效的本机问题链接。', 'rejected');
}

function plainText(text: string, limit: number) {
  return Array.from(text.replace(/\s+/gu, ' ').trim()).slice(0, limit).join('');
}

function code(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code;
}

async function buildHelper(support: string): Promise<string> {
  const inputs = ['Info.plist', 'main.swift', 'ShiftKat.icns', 'build.sh'];
  const hash = createHash('sha256');
  for (const bytes of await Promise.all(inputs.map(name => readFile(join(sourceDirectory, name))))) hash.update(bytes);
  const sourceHash = hash.digest('hex');
  const archive = join(sourceDirectory, 'ShiftKat-macOS.zip');
  const manifest = JSON.parse(await readFile(join(sourceDirectory, 'bundle.json'), 'utf8').catch(() => '{}'));
  // Local source edits opt back into a Swift build. The release archive runs on Intel and Apple Silicon.
  const bundled = manifest.sources === sourceHash;
  const builds = join(support, 'Helpers');
  const version = join(builds, sourceHash.slice(0, 20) + (bundled ? '-universal' : '-' + process.arch));
  const app = join(version, 'ShiftKat.app');
  if (existsSync(join(app, 'Contents/MacOS/ShiftKat'))) return app;

  await mkdir(builds, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(builds, '.build-'));
  try {
    if (bundled) {
      const digest = createHash('sha256').update(await readFile(archive)).digest('hex');
      if (digest !== manifest.archive) throw Error('archive hash mismatch');
      await run('/usr/bin/ditto', ['-x', '-k', archive, staging], { timeout: 20_000 });
      await run('/usr/bin/codesign', ['--verify', '--strict', join(staging, 'ShiftKat.app')], { timeout: 20_000 });
    } else {
      await run('/bin/sh', [join(sourceDirectory, 'build.sh'), join(staging, 'ShiftKat.app')], { timeout: 240_000 });
    }
    try {
      await rename(staging, version);
    } catch (error) {
      // Another monitor may have finished the same build while swiftc was running.
      if (code(error) !== 'ENOTEMPTY' && code(error) !== 'EEXIST') throw error;
      await access(join(app, 'Contents/MacOS/ShiftKat'));
    }
    return app;
  } catch {
    const detail = bundled ? '随附的 ShiftKat 通知助手展开或签名校验失败。请重新获取完整的应用文件。' :
      '无法从源码构建 ShiftKat 通知助手。请安装 Xcode 命令行工具后重试。';
    throw new SystemNotificationError(detail, 'rejected');
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

function nativeExchange(support: string, signal: AbortSignal): Exchange {
  let bundle: Promise<string> | undefined;
  return async request => {
    bundle ??= buildHelper(support).catch(error => { bundle = undefined; throw error; });
    const app = await bundle;
    const directory = await mkdtemp(join(tmpdir(), 'shiftkat-notice-'));
    try {
      await writeFile(join(directory, 'request.json'), JSON.stringify(request), { mode: 0o600 });
      // Launch Services associates banners and later clicks with this bundle, independent of the browser.
      await run('/usr/bin/open', ['-g', '-n', '-W', app, '--args', '--exchange', directory],
        { signal, timeout: request.operation === 'enable' ? 120_000 : 20_000 });
      const reply: Reply = JSON.parse(await readFile(join(directory, 'response.json'), 'utf8'));
      if (typeof reply?.ok !== 'boolean') throw Error();
      return reply;
    } catch {
      throw new SystemNotificationError('macOS 通知助手未返回结果。请确认已登录图形桌面，再查看系统通知设置。', 'unknown');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };
}

/** Keeps issue-scoped return URLs outside macOS notification payloads. Both the server and the
 * relaunched app can resolve a click after a restart, even when a different port was selected. */
function notificationLinks(support: string) {
  const directory = join(support, 'NotificationLinks');
  let initialized: Promise<void> | undefined;
  async function initialize() {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const cutoff = Date.now() - 7 * 86_400_000;
    // Leave recently answered links available for a click already in progress.
    for (const name of await readdir(directory)) {
      if (!/^[a-f0-9]{64}\.resolved$/.test(name)) continue;
      const path = join(directory, name);
      const info = await stat(path).catch(() => null);
      if (info && info.mtimeMs < cutoff) await rm(path, { force: true });
    }
  }
  async function ready() {
    initialized ??= initialize().catch(error => { initialized = undefined; throw error; });
    await initialized;
  }
  return {
    async set(id: string, url: string) {
      validateTarget(url);
      await ready();
      const target = join(directory, id);
      if ((await readFile(target, 'utf8').catch(() => null)) === url) return;
      const temp = target + '.' + randomUUID();
      try {
        await writeFile(temp, url, { mode: 0o600, flag: 'wx' });
        await rename(temp, target);
      } finally {
        await rm(temp, { force: true });
      }
    },
    async retire(id: string) {
      await ready();
      const path = join(directory, id);
      try {
        await rename(path, path + '.resolved');
        const now = new Date();
        await utimes(path + '.resolved', now, now);
      } catch (error) {
        if (code(error) !== 'ENOENT') throw error;
      }
    },
  };
}

export function createSystemNotifications(options: {
  platform?: NodeJS.Platform; supportDirectory?: string; exchange?: Exchange;
} = {}): SystemNotifications {
  const supported = (options.platform ?? process.platform) === 'darwin' &&
    (options.exchange !== undefined || Number.parseInt(release(), 10) >= 21);
  const support = options.supportDirectory ?? join(homedir(), 'Library/Application Support/ShiftKat');
  const controller = new AbortController();
  const exchange = options.exchange ?? nativeExchange(support, controller.signal);
  const links = notificationLinks(support);
  let cached: { until: number; value: SystemNotificationStatus } | undefined;
  let checking: Promise<SystemNotificationStatus> | undefined;
  let enabling: Promise<SystemNotificationStatus> | undefined;

  function checkAvailable() {
    if (!supported) throw new SystemNotificationError(unsupported, 'rejected');
    if (controller.signal.aborted) throw new SystemNotificationError('本机通知服务已关闭。', 'rejected');
  }
  async function request(command: Command) {
    checkAvailable();
    const reply = await exchange(command);
    if (!reply.ok) {
      cached = undefined;
      throw new SystemNotificationError(reply.detail ?? 'macOS 未接受这条提醒。', 'rejected');
    }
    return reply;
  }
  async function permission(operation: 'status' | 'enable'): Promise<SystemNotificationStatus> {
    let value: SystemNotificationStatus;
    try {
      const reply = await request({ operation });
      if (!reply.permission || !['granted', 'notDetermined', 'denied', 'unavailable'].includes(reply.permission) || !reply.detail)
        throw new Error('无法确认 macOS 通知权限。');
      value = { permission: reply.permission, detail: reply.detail };
    } catch (error) {
      value = { permission: 'unavailable', detail: error instanceof Error ? error.message : '本机通知助手无法启动。' };
    }
    cached = { until: Date.now() + 15_000, value };
    return value;
  }
  async function updateTarget(id: string, url: string) {
    checkAvailable();
    try {
      await links.set(systemID(id), url);
    } catch (error) {
      if (error instanceof SystemNotificationError) throw error;
      throw new SystemNotificationError('无法保存提醒的返回地址。请确认当前用户可写入本地通知目录。', 'rejected');
    }
  }
  return {
    status(refresh = false) {
      if (enabling) return enabling;
      if (!refresh && cached && cached.until > Date.now()) return Promise.resolve(cached.value);
      checking ??= permission('status').finally(() => { checking = undefined; });
      return checking;
    },
    enable() {
      // The initial status probe and an explicit authorization request must not race.
      enabling ??= (async () => {
        if (checking) await checking;
        return permission('enable');
      })().finally(() => { enabling = undefined; });
      return enabling;
    },
    async send(notice) {
      const title = plainText(notice.title, 88), body = plainText(notice.body, 220);
      if (!title || !body) throw new SystemNotificationError('提醒缺少标题或正文。', 'rejected');
      await updateTarget(notice.id, notice.url);
      const hash = systemID(notice.id);
      await request({ operation: 'send', id: hash, title, body });
    },
    async withdraw(id) {
      const hash = systemID(id);
      await request({ operation: 'withdraw', id: hash });
      await links.retire(hash);
    },
    updateTarget,
    close() { cached = undefined; controller.abort(); },
  };
}
