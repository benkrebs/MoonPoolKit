import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Logger } from "../server/log.ts";
import { FailureLockout, RateLimiter } from "../server/ratelimit.ts";
import { hashId, SessionStore, type PendingChallenge } from "../server/sessions.ts";
import { tempDir } from "./helpers.ts";

const MIN = 60_000;
const DAY = 86_400_000;

function clock(start = 1_800_000_000_000): { now: () => number; advance: (ms: number) => void } {
  let t = start;
  return { now: () => t, advance: (ms) => (t += ms) };
}

function store(options: { file?: string | null; binding?: string; now: () => number; logs?: string[] }): SessionStore {
  const logs = options.logs ?? [];
  return new SessionStore({
    file: options.file ?? null,
    idleMs: 30 * MIN,
    maxMs: 2 * DAY,
    binding: options.binding ?? "binding-a",
    log: new Logger("debug", (line) => logs.push(line)),
    debounceMs: 5,
    now: options.now,
  });
}

const pending: PendingChallenge = { id: "c1", expiresAt: 0, pushDevices: 1, appClients: 0, resends: 0, lastChallengeAt: 0 };

test("idle expiry is extended by activity, absolute expiry is not", () => {
  const c = clock();
  const s = store({ now: c.now });
  const { id } = s.createAuthenticated("ben");
  assert.match(id, /^[A-Za-z0-9_-]{43}$/);
  for (let i = 0; i < 99; i++) {
    c.advance(29 * MIN);
    const session = s.get(id);
    assert.ok(session, `alive after ${i}`);
    s.touch(session);
  }
  // 100 × 29 min > 2 days: the absolute lifetime ends the session despite activity.
  c.advance(29 * MIN);
  assert.equal(s.get(id), null);

  const { id: idle } = s.createAuthenticated("ben");
  c.advance(30 * MIN);
  assert.equal(s.get(idle), null);
});

test("pre-auth sessions end after 5 minutes and are rotated on promotion", () => {
  const c = clock();
  const s = store({ now: c.now });
  const ended: string[] = [];
  s.onEnd = (hash) => ended.push(hash);
  const first = s.createPending("ben", pending);
  assert.equal(s.get(first.id)?.stage, "second_factor");
  c.advance(5 * MIN);
  assert.equal(s.get(first.id), null);
  assert.deepEqual(ended, [first.session.hash]);

  const second = s.createPending("ben", pending);
  const promoted = s.promote(second.session);
  assert.notEqual(promoted.id, second.id);
  assert.equal(s.get(second.id), null);
  assert.equal(s.get(promoted.id)?.stage, "ok");
  assert.equal(s.get(promoted.id)?.pending, null);
  assert.equal(s.get("not-a-session-id"), null);
});

test("sweep removes expired sessions", () => {
  const c = clock();
  const s = store({ now: c.now });
  s.createAuthenticated("ben");
  s.createPending("ben", pending);
  c.advance(6 * MIN);
  assert.equal(s.sweep(), 1);
  c.advance(30 * MIN);
  assert.equal(s.sweep(), 1);
  assert.equal(s.size, 0);
});

test("persistence keeps only hashes of authenticated sessions", async () => {
  const c = clock();
  const file = path.join(tempDir(), "sessions.json");
  const a = store({ file, now: c.now });
  const { id } = a.createAuthenticated("ben");
  const { id: pendingId } = a.createPending("ben", pending);
  await a.flush();
  const text = fs.readFileSync(file, "utf8");
  assert.equal(text.includes(id), false);
  assert.equal(text.includes(pendingId), false);
  assert.ok(text.includes(hashId(id)));
  assert.equal((fs.statSync(file).mode & 0o777).toString(8), "600");

  const b = store({ file, now: c.now });
  b.load();
  assert.equal(b.get(id)?.user, "ben");
  assert.equal(b.get(pendingId), null);

  // Changing user or password (binding) logs everybody out.
  const logs: string[] = [];
  const copy = path.join(path.dirname(file), "copy.json");
  fs.copyFileSync(file, copy);
  const other = store({ file: copy, binding: "binding-b", now: c.now, logs });
  other.load();
  assert.equal(other.get(id), null);
  assert.ok(logs.some((l) => l.includes("persisted sessions discarded")));

  // Logout is persisted too.
  const session = b.get(id);
  assert.ok(session);
  b.destroy(session);
  b.close();
  const after = store({ file, now: c.now });
  after.load();
  assert.equal(after.get(id), null);
});

test("token bucket and exponential lockout", () => {
  const c = clock();
  const bucket = new RateLimiter(3, { now: c.now });
  assert.deepEqual([bucket.take("a"), bucket.take("a"), bucket.take("a")].map((d) => d.ok), [true, true, true]);
  const denied = bucket.take("a");
  assert.equal(denied.ok, false);
  assert.ok(!denied.ok && denied.retryAfterSeconds === 20);
  assert.equal(bucket.take("b").ok, true);
  c.advance(20_000);
  assert.equal(bucket.take("a").ok, true);

  const lock = new FailureLockout({ freeFailures: 2, baseMs: 1000, maxMs: 5000, forgetMs: DAY }, { now: c.now });
  assert.equal(lock.fail("ip"), 0);
  assert.equal(lock.fail("ip"), 0);
  assert.equal(lock.check("ip").ok, true);
  assert.equal(lock.fail("ip"), 1000);
  assert.deepEqual(lock.check("ip"), { ok: false, retryAfterSeconds: 1 });
  assert.equal(lock.fail("ip"), 2000);
  assert.equal(lock.fail("ip"), 4000);
  assert.equal(lock.fail("ip"), 5000);
  c.advance(5000);
  assert.equal(lock.check("ip").ok, true);
  assert.equal(lock.failures("ip"), 6);
  lock.reset("ip");
  assert.equal(lock.failures("ip"), 0);
  lock.fail("old");
  c.advance(DAY + 1);
  assert.equal(lock.failures("old"), 0);
});
