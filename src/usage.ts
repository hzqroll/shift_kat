export interface TurnUsage {
  startedAt: number;
  tokens: number;
}

export interface LimitWindow {
  minutes: number;
  usedPercent: number;
  resetsAt: number;
}

export interface AccountLimits {
  observedAt: number;
  windows: LimitWindow[];
}

export interface SessionUsage {
  turnTokens?: number;
  previousTurns?: TurnUsage[];
  lastCallTokens?: number;
  accountLimits?: AccountLimits;
}

export function tokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

// The latest call footprint and its effective window must come from the same
// source sample. An episode survives hysteresis, turn changes and journal replay.
export interface ContextWindow {
  used: number;
  capacity: number;
  observedAt: number;
  verified: boolean;
  level: 'normal' | 'warning' | 'critical';
  episodeAt?: number;
  raisedAt?: number;
}

export function sampleContext(previous: ContextWindow | undefined, used: unknown, capacity: unknown, at: number): ContextWindow | undefined {
  if (previous && at < previous.observedAt) return previous;
  if (!tokenCount(used) || !tokenCount(capacity) || !capacity) {
    return previous ? { ...previous, verified: false } : undefined;
  }
  const ratio = used / capacity;
  let level = previous?.level ?? 'normal';
  let episodeAt = previous?.episodeAt;
  let raisedAt = previous?.raisedAt;
  if (ratio < .75) {
    level = 'normal';
    episodeAt = raisedAt = undefined;
  } else if (ratio >= .95 && level !== 'critical') {
    episodeAt ??= at;
    raisedAt = at;
    level = 'critical';
  } else if (ratio >= .85 && level === 'normal') {
    level = 'warning';
    episodeAt = raisedAt = at;
  }
  return { used, capacity, observedAt: at, verified: true, level, episodeAt, raisedAt };
}
