// In-memory token buckets keyed by client IP or relay token. Bounded: the least recently used bucket is
// evicted once `maxKeys` is reached (an evicted bucket simply starts full again).

export type RateDecision = { ok: true } | { ok: false; retryAfterSeconds: number };

interface Bucket {
  tokens: number;
  at: number;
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
    // Re-insert so Map order is least → most recently used.
    this.buckets.delete(key);
    if (this.buckets.size >= this.maxKeys) {
      const oldest = this.buckets.keys().next();
      if (!oldest.done) this.buckets.delete(oldest.value);
    }
    this.buckets.set(key, bucket);
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return { ok: true };
    }
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((1 - bucket.tokens) / perMs / 1000)) };
  }
}
