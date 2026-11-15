// Structured JSON-lines logging. Fields are primitives only, so payload objects cannot slip into a log line;
// tokens and IPs are logged as fingerprints (see `fingerprint`/`Logger.ip`).

import crypto from "node:crypto";
import type { LogLevel } from "./config.ts";

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export type LogFields = Record<string, string | number | boolean | null | undefined>;

/** Short SHA-256 fingerprint for high-entropy values (device and relay tokens): correlatable, not reversible. */
export function fingerprint(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 12);
}

export class Logger {
  private readonly min: number;
  private readonly write: (line: string) => void;
  /** Per-process salt: IPv4 addresses are too low-entropy for a plain hash. */
  private readonly ipSalt = crypto.randomBytes(16);

  constructor(level: LogLevel, write: (line: string) => void = (line) => process.stdout.write(line)) {
    this.min = ORDER[level];
    this.write = write;
  }

  /** Salted IP fingerprint, stable for the lifetime of the process. */
  ip(address: string): string {
    return crypto.createHmac("sha256", this.ipSalt).update(address).digest("hex").slice(0, 12);
  }

  debug(msg: string, fields?: LogFields): void {
    this.log("debug", msg, fields);
  }

  info(msg: string, fields?: LogFields): void {
    this.log("info", msg, fields);
  }

  warn(msg: string, fields?: LogFields): void {
    this.log("warn", msg, fields);
  }

  error(msg: string, fields?: LogFields): void {
    this.log("error", msg, fields);
  }

  private log(level: LogLevel, msg: string, fields: LogFields = {}): void {
    if (ORDER[level] < this.min) return;
    this.write(`${JSON.stringify({ ts: new Date().toISOString(), level, msg, ...fields })}\n`);
  }
}
