import type { ContextWindow, SessionUsage } from './usage.js';
import type { WorkContext } from './evidence.js';

export const recentWindow = 3_600_000;
export const freshWindow = 120_000;
export type NativeClient = 'Codex' | 'ZCode' | 'Claude Code';

export interface NativeSession extends SessionUsage, WorkContext {
  client: NativeClient;
  id: string;
  title: string;
  parentId?: string;
  relation?: 'spawn';
  createdAt?: number;
  endedAt?: number;
  turnStartedAt?: number;
  toolWait?: { at: number; label: string };
  contextWindow?: ContextWindow;
  startedAt: number;
  lastAt: number;
  openTurn: boolean;
  terminal: 'done' | 'error' | null;
  activity: string;
  observedOffline?: boolean;
  awaitingActivity?: boolean;
}

export interface NativeScan {
  sessions: NativeSession[];
  unreadable: number;
}

export function displayLabel(value: string | null, fallback: string): string {
  return value?.trim().slice(0, 160) || fallback;
}

export function since(timestamp: number, now: number, window: number): boolean {
  return timestamp > 0 && now >= timestamp && now - timestamp < window;
}
