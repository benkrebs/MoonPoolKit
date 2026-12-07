import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  formatPasswordHash,
  hashPassword,
  KEY_BYTES,
  maxmem,
  parsePasswordHash,
  SALT_BYTES,
  SCRYPT_DEFAULTS,
  Semaphore,
  verifyCredentials,
  verifyPassword,
} from "../server/password.ts";
import { PASSWORD, PASSWORD_HASH, USER } from "./helpers.ts";

test("hash format: scrypt:N:r:p:salt:hash in base64url without $", () => {
  assert.match(PASSWORD_HASH, /^scrypt:32768:8:1:[A-Za-z0-9_-]{43}:[A-Za-z0-9_-]{86}$/);
  assert.equal(PASSWORD_HASH.includes("$"), false);
  const parsed = parsePasswordHash(PASSWORD_HASH);
  assert.ok(parsed);
  assert.equal(parsed.N, SCRYPT_DEFAULTS.N);
  assert.equal(parsed.salt.length, SALT_BYTES);
  assert.equal(parsed.hash.length, KEY_BYTES);
  assert.equal(formatPasswordHash(parsed), PASSWORD_HASH);
  assert.ok(maxmem(parsed) > 128 * parsed.N * parsed.r);
});

test("verify accepts the password and rejects others", async () => {
  const parsed = parsePasswordHash(PASSWORD_HASH);
  assert.ok(parsed);
  assert.equal(await verifyPassword(PASSWORD, parsed), true);
  assert.equal(await verifyPassword(`${PASSWORD} `, parsed), false);
  assert.equal(await verifyPassword("", parsed), false);
  assert.equal(await verifyCredentials(USER, parsed, USER, PASSWORD), true);
  assert.equal(await verifyCredentials(USER, parsed, "eve", PASSWORD), false);
  assert.equal(await verifyCredentials(USER, parsed, USER, "wrong"), false);
});

test("same password, different salts", async () => {
  const again = await hashPassword(PASSWORD);
  assert.notEqual(again, PASSWORD_HASH);
  const parsed = parsePasswordHash(again);
  assert.ok(parsed);
  assert.equal(await verifyPassword(PASSWORD, parsed), true);
});

test("malformed hashes are not parsed", () => {
  const [, , , , salt, hash] = PASSWORD_HASH.split(":");
  for (const text of [
    "",
    "bcrypt:32768:8:1:a:b",
    `scrypt:32768:8:1:${salt}`,
    `scrypt:30000:8:1:${salt}:${hash}`,
    `scrypt:8192:8:1:${salt}:${hash}`,
    `scrypt:32768:0:1:${salt}:${hash}`,
    `scrypt:32768:8:99:${salt}:${hash}`,
    `scrypt:32768:8:1:${salt}:${hash}=`,
    `scrypt:32768:8:1:c2FsdA:${hash}`,
    `scrypt:32768:8:1:${salt}:aGFzaA`,
  ]) {
    assert.equal(parsePasswordHash(text), null, text);
  }
});

test("semaphore rejects callers beyond the queue", async () => {
  const sem = new Semaphore(1, 1);
  const gate = Promise.withResolvers<void>();
  const first = sem.run(() => gate.promise.then(() => 1));
  const second = sem.run(async () => 2);
  assert.equal(await sem.run(async () => 3), null);
  gate.resolve();
  assert.deepEqual(await Promise.all([first, second]), [1, 2]);
});

test("hash-password script prints a verifiable hash line (piped stdin)", async () => {
  const script = fileURLToPath(new URL("../scripts/hash-password.ts", import.meta.url));
  const ok = spawnSync(process.execPath, [script], { input: `${PASSWORD}\n${PASSWORD}\n`, encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  const match = /^MOONPOOL_WEB_PASSWORD_HASH=(scrypt:\S+)\n$/.exec(ok.stdout);
  assert.ok(match?.[1], ok.stdout);
  const parsed = parsePasswordHash(match[1]);
  assert.ok(parsed);
  assert.equal(await verifyPassword(PASSWORD, parsed), true);

  const mismatch = spawnSync(process.execPath, [script], { input: `${PASSWORD}\nother password\n`, encoding: "utf8" });
  assert.equal(mismatch.status, 1);
  assert.equal(mismatch.stdout, "");
  const short = spawnSync(process.execPath, [script], { input: "short\n", encoding: "utf8", env: { ...process.env, MOONPOOL_LANG: "en" } });
  assert.equal(short.status, 1);
  assert.match(short.stderr, /at least 12 characters/);
});
