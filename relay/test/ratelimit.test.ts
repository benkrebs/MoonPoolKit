import assert from "node:assert/strict";
import { test } from "node:test";
import { RateLimiter } from "../src/ratelimit.ts";

test("token bucket allows a burst of perMinute and refills continuously", () => {
  let now = 0;
  const limiter = new RateLimiter(60, { now: () => now });
  for (let i = 0; i < 60; i++) assert.deepEqual(limiter.take("ip"), { ok: true });
  assert.deepEqual(limiter.take("ip"), { ok: false, retryAfterSeconds: 1 });
  assert.deepEqual(limiter.take("other"), { ok: true }, "buckets are per key");
  now += 1000;
  assert.deepEqual(limiter.take("ip"), { ok: true });
  assert.equal(limiter.take("ip").ok, false);
  now += 10 * 60_000;
  for (let i = 0; i < 60; i++) assert.equal(limiter.take("ip").ok, true, "refill is capped at the burst size");
  assert.equal(limiter.take("ip").ok, false);
});

test("retry-after reflects the refill rate", () => {
  const limiter = new RateLimiter(2, { now: () => 0 });
  limiter.take("k");
  limiter.take("k");
  assert.deepEqual(limiter.take("k"), { ok: false, retryAfterSeconds: 30 });
});

test("zero disables the limit and the key count stays bounded (LRU)", () => {
  const off = new RateLimiter(0);
  for (let i = 0; i < 1000; i++) assert.equal(off.take("k").ok, true);
  assert.equal(off.size, 0);

  const limiter = new RateLimiter(1, { maxKeys: 3, now: () => 0 });
  limiter.take("a");
  limiter.take("b");
  limiter.take("c");
  assert.equal(limiter.take("a").ok, false, "a is now most recently used");
  limiter.take("d");
  assert.equal(limiter.size, 3);
  assert.equal(limiter.take("a").ok, false, "a survived, b was evicted");
  assert.equal(limiter.take("b").ok, true, "evicted bucket starts full");
});
