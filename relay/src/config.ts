// Relay configuration from the environment. Every problem is collected so a misconfigured deployment
// reports all of them at once (main.ts exits with EX_CONFIG = 78).

import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";

export type ApnsEnvironment = "production" | "sandbox";
export const ENVIRONMENTS: readonly ApnsEnvironment[] = ["production", "sandbox"];

/**
 * `alert` for notifications, `background` for silent data pushes (watch app), `widgets` to reload widgets,
 * `liveactivity` for Live Activity start/update/end.
 */
export type PushType = "alert" | "background" | "widgets" | "liveactivity";
export const PUSH_TYPES: readonly PushType[] = ["alert", "background", "widgets", "liveactivity"];

export type LogLevel = "debug" | "info" | "warn" | "error";
export const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];

/** sysexits.h EX_CONFIG. */
export const EXIT_CONFIG = 78;
export const MIN_SECRET_BYTES = 32;
const DEFAULT_PORT = 8080;

export interface ApnsKey {
  keyId: string;
  teamId: string;
  key: crypto.KeyObject;
}

/** Token buckets: requests per minute (also the burst size); 0 disables the limit. */
export interface RateLimits {
  registerPerIp: number;
  pushPerIp: number;
  pushPerToken: number;
}

export const DEFAULT_RATE_LIMITS: RateLimits = { registerPerIp: 30, pushPerIp: 600, pushPerToken: 120 };

export interface RelayConfig {
  port: number;
  secret: Buffer;
  /** Accepted for relay tokens during a secret rotation, never used to mint new ones. */
  previousSecret: Buffer | null;
  apns: ApnsKey;
  /** Allowed APNs topics (bundle ids); `<topic>.push-type.<type>` variants are implied. */
  topics: readonly string[];
  rate: RateLimits;
  /** Peers whose X-Forwarded-For is honoured; null = use the socket address only. */
  trustedProxies: net.BlockList | null;
  logLevel: LogLevel;
}

export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`invalid configuration:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "ConfigError";
    this.problems = problems;
  }
}

const KEY_ID = /^[A-Z0-9]{10}$/;
const TOPIC = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

type Env = Record<string, string | undefined>;

function value(env: Env, name: string): string | undefined {
  const raw = env[name]?.trim();
  return raw ? raw : undefined;
}

function secret(env: Env, name: string, required: boolean, problems: string[]): Buffer | null {
  const raw = env[name];
  if (raw === undefined || raw === "") {
    if (required) problems.push(`${name} is required (at least ${MIN_SECRET_BYTES} bytes, e.g. \`openssl rand -base64 48\`)`);
    return null;
  }
  const bytes = Buffer.from(raw, "utf8");
  if (bytes.length < MIN_SECRET_BYTES) {
    problems.push(`${name} must be at least ${MIN_SECRET_BYTES} bytes long (has ${bytes.length})`);
    return null;
  }
  return bytes;
}

function nonNegativeInt(env: Env, name: string, fallback: number, problems: string[]): number {
  const raw = value(env, name);
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    problems.push(`${name} must be a non-negative integer (got "${raw}")`);
    return fallback;
  }
  return Number(raw);
}

/** PEM with real or `\n`-escaped newlines, or the whole PEM base64-encoded (single-line env UIs). */
function pemText(raw: string): string {
  if (raw.includes("-----BEGIN")) return raw.replace(/\\n/g, "\n");
  return Buffer.from(raw.replace(/\s+/g, ""), "base64").toString("utf8");
}

function privateKey(env: Env, problems: string[]): crypto.KeyObject | null {
  const inline = env.APNS_PRIVATE_KEY?.trim() ? env.APNS_PRIVATE_KEY : undefined;
  const file = value(env, "APNS_PRIVATE_KEY_FILE");
  if (inline && file) {
    problems.push("set either APNS_PRIVATE_KEY or APNS_PRIVATE_KEY_FILE, not both");
    return null;
  }
  if (!inline && !file) {
    problems.push("APNS_PRIVATE_KEY (PEM contents of AuthKey_<id>.p8) or APNS_PRIVATE_KEY_FILE (path) is required");
    return null;
  }
  let pem: string;
  const source = file ? `APNS_PRIVATE_KEY_FILE (${file})` : "APNS_PRIVATE_KEY";
  if (file) {
    try {
      pem = fs.readFileSync(file, "utf8");
    } catch (e) {
      problems.push(`${source} is not readable: ${(e as NodeJS.ErrnoException).code ?? String(e)}`);
      return null;
    }
  } else {
    pem = pemText(inline ?? "");
  }
  let key: crypto.KeyObject;
  try {
    key = crypto.createPrivateKey(pem);
  } catch {
    problems.push(`${source} is not a valid PEM private key`);
    return null;
  }
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    problems.push(`${source} must be an EC P-256 key (APNs .p8 auth key)`);
    return null;
  }
  return key;
}

function topics(env: Env, problems: string[]): string[] {
  const list = (value(env, "RELAY_TOPICS") ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  if (!list.length) {
    problems.push("RELAY_TOPICS is required: comma-separated bundle ids, e.g. de.example.app,de.example.app.watchkitapp");
    return [];
  }
  const invalid = list.filter((t) => !TOPIC.test(t));
  if (invalid.length) problems.push(`RELAY_TOPICS contains invalid topics: ${invalid.join(", ")}`);
  return [...new Set(list)];
}

function trustedProxies(env: Env, problems: string[]): net.BlockList | null {
  const entries = (value(env, "TRUSTED_PROXIES") ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
  if (!entries.length) return null;
  const list = new net.BlockList();
  for (const entry of entries) {
    const [address = "", prefix, extra] = entry.split("/");
    const family = net.isIP(address);
    const bits = family === 4 ? 32 : 128;
    if (!family || extra !== undefined || (prefix !== undefined && !/^\d+$/.test(prefix)) || Number(prefix ?? 0) > bits) {
      problems.push(`TRUSTED_PROXIES entry "${entry}" is not an IP address or CIDR range`);
      continue;
    }
    const type = family === 4 ? "ipv4" : "ipv6";
    if (prefix === undefined) list.addAddress(address, type);
    else list.addSubnet(address, Number(prefix), type);
  }
  return list;
}

export function loadConfig(env: Env = process.env): RelayConfig {
  const problems: string[] = [];

  const port = nonNegativeInt(env, "PORT", DEFAULT_PORT, problems);
  if (port < 1 || port > 65535) problems.push(`PORT must be between 1 and 65535 (got ${port})`);

  const current = secret(env, "RELAY_SECRET", true, problems);
  const previous = secret(env, "RELAY_SECRET_PREVIOUS", false, problems);

  const keyId = value(env, "APNS_KEY_ID");
  if (!keyId) problems.push("APNS_KEY_ID is required (10 characters, from AuthKey_<KEY_ID>.p8)");
  else if (!KEY_ID.test(keyId)) problems.push(`APNS_KEY_ID must be 10 uppercase letters/digits (got "${keyId}")`);
  const teamId = value(env, "APNS_TEAM_ID");
  if (!teamId) problems.push("APNS_TEAM_ID is required (10 characters, Apple Developer team id)");
  else if (!KEY_ID.test(teamId)) problems.push(`APNS_TEAM_ID must be 10 uppercase letters/digits (got "${teamId}")`);
  const key = privateKey(env, problems);

  const allowed = topics(env, problems);
  const rate: RateLimits = {
    registerPerIp: nonNegativeInt(env, "RATE_REGISTER_IP_PER_MIN", DEFAULT_RATE_LIMITS.registerPerIp, problems),
    pushPerIp: nonNegativeInt(env, "RATE_PUSH_IP_PER_MIN", DEFAULT_RATE_LIMITS.pushPerIp, problems),
    pushPerToken: nonNegativeInt(env, "RATE_PUSH_TOKEN_PER_MIN", DEFAULT_RATE_LIMITS.pushPerToken, problems),
  };
  const proxies = trustedProxies(env, problems);

  const level = (value(env, "LOG_LEVEL") ?? "info").toLowerCase();
  if (!LOG_LEVELS.includes(level as LogLevel)) problems.push(`LOG_LEVEL must be one of ${LOG_LEVELS.join(", ")} (got "${level}")`);

  if (problems.length || !current || !keyId || !teamId || !key) throw new ConfigError(problems);
  return {
    port,
    secret: current,
    previousSecret: previous,
    apns: { keyId, teamId, key },
    topics: allowed,
    rate,
    trustedProxies: proxies,
    logLevel: level as LogLevel,
  };
}
