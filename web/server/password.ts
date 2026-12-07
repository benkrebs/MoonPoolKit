// Password hashes for MOONPOOL_WEB_PASSWORD_HASH: `scrypt:<N>:<r>:<p>:<salt b64url>:<hash b64url>`.
// No `$` in the format, so docker compose does not try to interpolate it.

import crypto from "node:crypto";

export const SCRYPT_DEFAULTS = { N: 32768, r: 8, p: 1 } as const;
export const SALT_BYTES = 32;
export const KEY_BYTES = 64;
/** Lower bounds accepted when parsing (weaker hashes are rejected by the config). */
const MIN_N = 16384;
const MAX_N = 1 << 20;
const MIN_SALT_BYTES = 16;
const MIN_KEY_BYTES = 32;

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}

export interface PasswordHash extends ScryptParams {
  salt: Buffer;
  hash: Buffer;
}

/** scrypt needs 128·N·r bytes (plus 128·r·p); Node's default maxmem (32 MiB) is exactly too small for N=32768, r=8. */
export function maxmem(params: ScryptParams): number {
  return 128 * params.N * params.r + 128 * params.r * params.p + 16 * 1024 * 1024;
}

function scrypt(password: string, salt: Buffer, params: ScryptParams, keylen: number): Promise<Buffer> {
  const { promise, resolve, reject } = Promise.withResolvers<Buffer>();
  crypto.scrypt(password.normalize("NFC"), salt, keylen, { ...params, maxmem: maxmem(params) }, (error, key) => {
    if (error) reject(error);
    else resolve(key);
  });
  return promise;
}

function decode(part: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) return null;
  const bytes = Buffer.from(part, "base64url");
  return bytes.toString("base64url") === part ? bytes : null;
}

function int(part: string): number | null {
  return /^[1-9]\d{0,7}$/.test(part) ? Number(part) : null;
}

/** Parses and sanity-checks a hash string; null when it is malformed or too weak. */
export function parsePasswordHash(text: string): PasswordHash | null {
  const parts = text.trim().split(":");
  if (parts.length !== 6 || parts[0] !== "scrypt") return null;
  const [, n = "", r = "", p = "", saltText = "", hashText = ""] = parts;
  const N = int(n);
  const rr = int(r);
  const pp = int(p);
  const salt = decode(saltText);
  const hash = decode(hashText);
  if (N === null || rr === null || pp === null || salt === null || hash === null) return null;
  if (N < MIN_N || N > MAX_N || (N & (N - 1)) !== 0) return null;
  if (rr > 32 || pp > 16) return null;
  if (salt.length < MIN_SALT_BYTES || hash.length < MIN_KEY_BYTES || hash.length > 256) return null;
  return { N, r: rr, p: pp, salt, hash };
}

export function formatPasswordHash(h: PasswordHash): string {
  return `scrypt:${h.N}:${h.r}:${h.p}:${h.salt.toString("base64url")}:${h.hash.toString("base64url")}`;
}

export async function hashPassword(password: string, params: ScryptParams = SCRYPT_DEFAULTS): Promise<string> {
  const salt = crypto.randomBytes(SALT_BYTES);
  const hash = await scrypt(password, salt, params, KEY_BYTES);
  return formatPasswordHash({ ...params, salt, hash });
}

export async function verifyPassword(password: string, stored: PasswordHash): Promise<boolean> {
  const derived = await scrypt(password, stored.salt, stored, stored.hash.length);
  return crypto.timingSafeEqual(derived, stored.hash);
}

/** Constant-time string comparison (via fixed-length digests, so lengths do not leak either). */
export function safeEqual(a: string, b: string): boolean {
  const da = crypto.createHash("sha256").update(a).digest();
  const db = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(da, db);
}

/**
 * Checks user name and password. The scrypt derivation always runs – also for an unknown user name, against the
 * configured hash – so the response time does not reveal whether the user exists.
 */
export async function verifyCredentials(
  expectedUser: string,
  stored: PasswordHash,
  username: string,
  password: string,
): Promise<boolean> {
  const userOk = safeEqual(username, expectedUser);
  const passwordOk = await verifyPassword(password, stored);
  return userOk && passwordOk;
}

/** Limits concurrent scrypt runs (each needs ~32 MiB); excess callers are rejected instead of queued forever. */
export class Semaphore {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly limit: number;
  private readonly maxQueue: number;

  constructor(limit: number, maxQueue: number) {
    this.limit = limit;
    this.maxQueue = maxQueue;
  }

  /** Runs `fn` when a slot is free; null when the queue is full. */
  async run<T>(fn: () => Promise<T>): Promise<T | null> {
    if (this.active >= this.limit) {
      if (this.waiting.length >= this.maxQueue) return null;
      const { promise, resolve } = Promise.withResolvers<void>();
      this.waiting.push(resolve);
      await promise;
    } else {
      this.active++;
    }
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
}
