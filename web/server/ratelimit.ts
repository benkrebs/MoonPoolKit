// In-memory login protection: token buckets (requests per minute) and an exponential lockout after repeated
// failures. Both are bounded: the least recently used key is evicted once `maxKeys` is reached.

export type RateDecision = { ok: true } | { ok: false; retryAfterSeconds: number };

interface Bucket {
  tokens: number;
  at: number;
}

/** Re-inserts `key` so Map order is least → most recently used, evicting the oldest entry when full. */
function touch<V>(map: Map<string, V>, key: string, value: V, maxKeys: number): void {
  map.delete(key);
  if (map.size >= maxKeys) {
    const oldest = map.keys().next();
    if (!oldest.done) map.delete(oldest.value);
  }
  map.set(key, value);
}

export class RateLimiter {
  /** Requests per minute, also the burst size; 0 = unlimited. */
  readonly perMinute: number;
  private readonly maxKeys: number;
  private readonly now: () => number;
  private readonly buckets = new Map<string, Bucket>();

  constructor(perMinute: number, options: { maxKeys?: number; now?: () => number } = {}) {
    this.perMinute = perMinute;
    this.maxKeys = options.maxKeys ?? 50_000;
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.buckets.size;
  }

  take(key: string): RateDecision {
    if (this.perMinute <= 0) return { ok: true };
    const now = this.now();
    const perMs = this.perMinute / 60_000;
    const existing = this.buckets.get(key);
    const bucket: Bucket = existing
      ? { tokens: Math.min(this.perMinute, existing.tokens + (now - existing.at) * perMs), at: now }
      : { tokens: this.perMinute, at: now };
    touch(this.buckets, key, bucket, this.maxKeys);
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return { ok: true };
    }
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((1 - bucket.tokens) / perMs / 1000)) };
  }
}

export interface LockoutPolicy {
  /** Failures that are free before the first lockout. */
  freeFailures: number;
  /** First lockout; doubles with every further failure. */
  baseMs: number;
  maxMs: number;
  /** A key without failures for this long starts over. */
  forgetMs: number;
}

interface FailureState {
  failures: number;
  lockedUntil: number;
  lastFailure: number;
}

/** Consecutive failures per key; after `freeFailures` every failure locks the key for base·2^(n−free−1)… up to max. */
export class FailureLockout {
  private readonly policy: LockoutPolicy;
  private readonly maxKeys: number;
  private readonly now: () => number;
  private readonly states = new Map<string, FailureState>();

  constructor(policy: LockoutPolicy, options: { maxKeys?: number; now?: () => number } = {}) {
    this.policy = policy;
    this.maxKeys = options.maxKeys ?? 50_000;
    this.now = options.now ?? Date.now;
  }

  private state(key: string): FailureState | undefined {
    const state = this.states.get(key);
    if (state && this.now() - state.lastFailure > this.policy.forgetMs) {
      this.states.delete(key);
      return undefined;
    }
    return state;
  }

  check(key: string): RateDecision {
    const state = this.state(key);
    const wait = state ? state.lockedUntil - this.now() : 0;
    return wait > 0 ? { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(wait / 1000)) } : { ok: true };
  }

  failures(key: string): number {
    return this.state(key)?.failures ?? 0;
  }

  /** Records a failure; returns the lockout (in ms) it caused, 0 if none. */
  fail(key: string): number {
    const now = this.now();
    const state = this.state(key) ?? { failures: 0, lockedUntil: 0, lastFailure: now };
    state.failures++;
    state.lastFailure = now;
    const over = state.failures - this.policy.freeFailures;
    const lockMs = over > 0 ? Math.min(this.policy.maxMs, this.policy.baseMs * 2 ** Math.min(over - 1, 30)) : 0;
    if (lockMs > 0) state.lockedUntil = now + lockMs;
    touch(this.states, key, state, this.maxKeys);
    return lockMs;
  }

  reset(key: string): void {
    this.states.delete(key);
  }
}
