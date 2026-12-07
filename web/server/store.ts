// Files below DATA_DIR: atomic JSON writes, the writability probe at startup and the per-user documents
// (`layouts/<user>.json`, `prefs/<user>.json`). Without a writable DATA_DIR everything is kept in memory.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Logger } from "./log.ts";

/** Writes via a temp file + rename, so a crash never leaves a half-written file behind. */
export async function writeFileAtomic(file: string, data: string): Promise<void> {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    await fs.promises.writeFile(tmp, data, { mode: 0o600 });
    await fs.promises.rename(tmp, file);
  } catch (e) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

export function writeFileAtomicSync(file: string, data: string): void {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/** True when DATA_DIR exists (or can be created) and accepts files; logs the fix otherwise. */
export function probeDataDir(dir: string, log: Logger): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.probe-${process.pid}`);
    fs.writeFileSync(probe, "");
    fs.rmSync(probe);
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? String(e);
    const uid = typeof process.getuid === "function" ? process.getuid() : 1000;
    const gid = typeof process.getgid === "function" ? process.getgid() : 1000;
    log.error("DATA_DIR is not writable – sessions and layouts are kept in memory only and are lost on restart", {
      data_dir: dir,
      error: code,
      fix: `on the host: mkdir -p <WEB_DATA_DIR> && sudo chown ${uid}:${gid} <WEB_DATA_DIR> (default WEB_DATA_DIR: ./data next to docker-compose.yml), then restart`,
    });
    return false;
  }
}

export type DocumentKind = "layout" | "prefs";

const FOLDERS: Record<DocumentKind, string> = { layout: "layouts", prefs: "prefs" };

/** One JSON document per user and kind. */
export class UserDocuments {
  private readonly dir: string | null;
  private readonly memory = new Map<string, unknown>();
  /** Serializes writes per file, so an older PUT can never overwrite a newer one. */
  private readonly writes = new Map<string, Promise<void>>();

  /** `dir` null = in-memory only. */
  constructor(dir: string | null) {
    this.dir = dir;
  }

  private file(kind: DocumentKind, user: string): string | null {
    return this.dir === null ? null : path.join(this.dir, FOLDERS[kind], `${user}.json`);
  }

  async get(kind: DocumentKind, user: string): Promise<unknown> {
    const key = `${kind}/${user}`;
    if (this.memory.has(key)) return this.memory.get(key) ?? null;
    const file = this.file(kind, user);
    if (file === null) return null;
    try {
      const value = JSON.parse(await fs.promises.readFile(file, "utf8")) as unknown;
      this.memory.set(key, value);
      return value;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }

  async put(kind: DocumentKind, user: string, value: unknown): Promise<void> {
    const key = `${kind}/${user}`;
    this.memory.set(key, value);
    const file = this.file(kind, user);
    if (file === null) return;
    const data = JSON.stringify(value);
    const previous = this.writes.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(async () => {
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await writeFileAtomic(file, data);
      });
    this.writes.set(key, next);
    try {
      await next;
    } finally {
      if (this.writes.get(key) === next) this.writes.delete(key);
    }
  }
}
