// Browser sessions. The cookie carries a random 32-byte id; the store only keeps sha256(id), so a leaked
// sessions.json cannot be replayed. Authenticated sessions are persisted to DATA_DIR/sessions.json (atomic,
// debounced); pre-auth sessions (second factor pending) live in memory for at most 5 minutes.

import crypto from "node:crypto";
import fs from "node:fs";
import type { Logger } from "./log.ts";
import { writeFileAtomic, writeFileAtomicSync } from "./store.ts";

export const PRE_AUTH_MS = 5 * 60_000;
/** lastSeen changes are written at most this often (idle expiry has minute resolution anyway). */
const SEEN_PERSIST_MS = 60_000;
const ID = /^[A-Za-z0-9_-]{43}$/;

export interface PendingChallenge {
  /** Gateway challenge id. */
  id: string;
  /** Gateway expiry of the current challenge (epoch ms). */
  expiresAt: number;
  pushDevices: number;
  appClients: number;
  resends: number;
  lastChallengeAt: number;
}

export interface Session {
  /** sha256(id) hex. */
  hash: string;
  user: string;
  stage: "second_factor" | "ok";
  createdAt: number;
  lastSeen: number;
  /** Absolute end (pre-auth: createdAt + 5 min; authenticated: createdAt + SESSION_MAX_DAYS). */
  expiresAt: number;
  pending: PendingChallenge | null;
}

interface StoredSession {
  h: string;
  user: string;
  created_at: number;
  last_seen: number;
  expires_at: number;
}

interface StoredFile {
  v: 1;
  /** Fingerprint of user + password hash: changing either logs every browser out. */
  binding: string;
  sessions: StoredSession[];
}

export interface SessionStoreOptions {
  /** Path of sessions.json; null = memory only. */
  file: string | null;
  idleMs: number;
  maxMs: number;
  binding: string;
  log: Logger;
  preAuthMs?: number;
  maxSessions?: number;
  debounceMs?: number;
  now?: () => number;
}

export function hashId(id: string): string {
  return crypto.createHash("sha256").update(id).digest("hex");
}

export class SessionStore {
  private readonly opts: Required<Omit<SessionStoreOptions, "file">> & { file: string | null };
  private readonly sessions = new Map<string, Session>();
  private readonly savedSeen = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private writing: Promise<void> | null = null;
  private dirty = false;
  /** Called with the hash of every session that ends (logout, expiry, rotation). */
  onEnd: (hash: string) => void = () => {};

  constructor(options: SessionStoreOptions) {
    this.opts = {
      preAuthMs: PRE_AUTH_MS,
      maxSessions: 1000,
      debounceMs: 1000,
      now: Date.now,
      ...options,
    };
  }

  get size(): number {
    return this.sessions.size;
  }

  /** Loads persisted sessions, dropping expired ones and those of another user/password. */
  load(): void {
    const { file, log } = this.opts;
    if (file === null) return;
    let parsed: StoredFile;
    try {
      parsed = JSON.parse(fs.readFileSync(file, "utf8")) as StoredFile;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") log.warn("sessions.json unreadable – starting without sessions", { error: code ?? String(e) });
      return;
    }
    if (parsed.v !== 1 || !Array.isArray(parsed.sessions)) return;
    if (parsed.binding !== this.opts.binding) {
      log.info("user or password changed – persisted sessions discarded", { sessions: parsed.sessions.length });
      this.dirty = true;
      this.schedule();
      return;
    }
    for (const s of parsed.sessions) {
      if (typeof s?.h !== "string" || typeof s.user !== "string") continue;
      const session: Session = {
        hash: s.h,
        user: s.user,
        stage: "ok",
        createdAt: Number(s.created_at),
        lastSeen: Number(s.last_seen),
        expiresAt: Number(s.expires_at),
        pending: null,
      };
      if (this.expired(session)) continue;
      this.sessions.set(session.hash, session);
      this.savedSeen.set(session.hash, session.lastSeen);
    }
    log.info("sessions loaded", { sessions: this.sessions.size });
  }

  private expired(s: Session): boolean {
    const now = this.opts.now();
    if (now >= s.expiresAt) return true;
    return s.stage === "ok" && now >= s.lastSeen + this.opts.idleMs;
  }

  /** When the session ends without further activity (epoch ms). */
  endsAt(s: Session): number {
    return s.stage === "ok" ? Math.min(s.expiresAt, s.lastSeen + this.opts.idleMs) : s.expiresAt;
  }

  private insert(session: Session): void {
    while (this.sessions.size >= this.opts.maxSessions) {
      const oldest = this.sessions.keys().next();
      if (oldest.done) break;
      this.remove(oldest.value);
    }
    this.sessions.set(session.hash, session);
  }

  private remove(hash: string): void {
    const session = this.sessions.get(hash);
    if (!session) return;
    this.sessions.delete(hash);
    this.savedSeen.delete(hash);
    if (session.stage === "ok") this.markDirty();
    this.onEnd(hash);
  }

  private create(user: string, stage: Session["stage"], pending: PendingChallenge | null): { id: string; session: Session } {
    const id = crypto.randomBytes(32).toString("base64url");
    const now = this.opts.now();
    const session: Session = {
      hash: hashId(id),
      user,
      stage,
      createdAt: now,
      lastSeen: now,
      expiresAt: now + (stage === "ok" ? this.opts.maxMs : this.opts.preAuthMs),
      pending,
    };
    this.insert(session);
    if (stage === "ok") {
      this.savedSeen.set(session.hash, now);
      this.markDirty();
    }
    return { id, session };
  }

  createPending(user: string, pending: PendingChallenge): { id: string; session: Session } {
    return this.create(user, "second_factor", pending);
  }

  createAuthenticated(user: string): { id: string; session: Session } {
    return this.create(user, "ok", null);
  }

  /** Second factor passed: a fresh id (no session fixation) for an authenticated session. */
  promote(session: Session): { id: string; session: Session } {
    this.remove(session.hash);
    return this.createAuthenticated(session.user);
  }

  get(id: string | undefined | null): Session | null {
    if (!id || !ID.test(id)) return null;
    const hash = hashId(id);
    const session = this.sessions.get(hash);
    if (!session) return null;
    if (this.expired(session)) {
      this.remove(hash);
      return null;
    }
    return session;
  }

  /** Whether the session behind `hash` still exists and is authenticated. */
  active(hash: string): boolean {
    const session = this.sessions.get(hash);
    return session !== undefined && session.stage === "ok" && !this.expired(session);
  }

  touch(session: Session): void {
    const now = this.opts.now();
    session.lastSeen = now;
    if (session.stage === "ok" && now - (this.savedSeen.get(session.hash) ?? 0) >= SEEN_PERSIST_MS) this.markDirty();
  }

  touchHash(hash: string): void {
    const session = this.sessions.get(hash);
    if (session) this.touch(session);
  }

  destroy(session: Session): void {
    this.remove(session.hash);
  }

  /** Removes expired sessions (called periodically). */
  sweep(): number {
    let removed = 0;
    for (const session of [...this.sessions.values()]) {
      if (!this.expired(session)) continue;
      this.remove(session.hash);
      removed++;
    }
    return removed;
  }

  private markDirty(): void {
    if (this.opts.file === null) return;
    this.dirty = true;
    this.schedule();
  }

  private schedule(): void {
    if (this.timer || this.opts.file === null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.opts.debounceMs);
    this.timer.unref();
  }

  private snapshot(): string {
    const sessions: StoredSession[] = [];
    for (const s of this.sessions.values()) {
      if (s.stage !== "ok") continue;
      sessions.push({ h: s.hash, user: s.user, created_at: s.createdAt, last_seen: s.lastSeen, expires_at: s.expiresAt });
      this.savedSeen.set(s.hash, s.lastSeen);
    }
    const file: StoredFile = { v: 1, binding: this.opts.binding, sessions };
    return JSON.stringify(file);
  }

  /** Writes pending changes now. */
  async flush(): Promise<void> {
    const file = this.opts.file;
    if (file === null) return;
    while (this.writing) await this.writing;
    if (!this.dirty) return;
    this.dirty = false;
    const data = this.snapshot();
    this.writing = writeFileAtomic(file, data)
      .catch((e: unknown) => {
        this.opts.log.error("writing sessions.json failed", { error: (e as NodeJS.ErrnoException).code ?? String(e) });
      })
      .finally(() => {
        this.writing = null;
      });
    await this.writing;
  }

  /** Synchronous final write at shutdown. */
  close(): void {
    clearTimeout(this.timer ?? undefined);
    this.timer = null;
    if (this.opts.file === null || !this.dirty) return;
    this.dirty = false;
    try {
      writeFileAtomicSync(this.opts.file, this.snapshot());
    } catch (e) {
      this.opts.log.error("writing sessions.json failed", { error: (e as NodeJS.ErrnoException).code ?? String(e) });
    }
  }
}
