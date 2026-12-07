// Web service configuration from the environment. Every problem is collected so a misconfigured deployment
// reports all of them at once (main.ts exits with EX_CONFIG = 78).

import net from "node:net";
import { parsePasswordHash, type PasswordHash } from "./password.ts";

export type LogLevel = "debug" | "info" | "warn" | "error";
export const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];

export type SecondFactor = "app" | "off";
export type CookieSecure = "auto" | "true" | "false";

/** sysexits.h EX_CONFIG. */
export const EXIT_CONFIG = 78;
const DEFAULT_PORT = 8080;
/** The gateway refuses shorter tokens. */
const MIN_TOKEN_LENGTH = 16;
/** Loopback plus the private ranges: Docker networks, Coolify's Traefik and LAN nginx instances. */
export const DEFAULT_TRUSTED_PROXIES = "127.0.0.0/8,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7";
/** Also used as a file name (`layouts/<user>.json`), so path characters are excluded. */
const USER = /^[A-Za-z0-9_@-][A-Za-z0-9._@-]{0,63}$/;

export interface WebConfig {
  port: number;
  dataDir: string;
  user: string;
  passwordHash: PasswordHash;
  /** Normalized origin plus optional base path, without trailing slash, e.g. `http://100.64.0.1:7777`. */
  gatewayUrl: URL;
  gatewayToken: string;
  secondFactor: SecondFactor;
  sessionIdleMs: number;
  sessionMaxMs: number;
  cookieSecure: CookieSecure;
  /** Peers whose X-Forwarded-* headers are honoured; null = socket address only. */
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

type Env = Record<string, string | undefined>;

function value(env: Env, name: string): string | undefined {
  const raw = env[name]?.trim();
  return raw ? raw : undefined;
}

function positiveInt(env: Env, name: string, fallback: number, problems: string[]): number {
  const raw = value(env, name);
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < 1) {
    problems.push(`${name} must be a positive integer (got "${raw}")`);
    return fallback;
  }
  return Number(raw);
}

function choice<T extends string>(env: Env, name: string, allowed: readonly T[], fallback: T, problems: string[]): T {
  const raw = (value(env, name) ?? fallback).toLowerCase();
  if (allowed.includes(raw as T)) return raw as T;
  problems.push(`${name} must be one of ${allowed.join(", ")} (got "${raw}")`);
  return fallback;
}

export function parseTrustedProxies(text: string, problems: string[]): net.BlockList | null {
  const entries = text
    .split(/[\s,]+/)
    .map((e) => e.trim())
    .filter(Boolean);
  if (!entries.length || (entries.length === 1 && entries[0]?.toLowerCase() === "none")) return null;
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

function gatewayUrl(env: Env, problems: string[]): URL | null {
  const raw = value(env, "MOONPOOL_GATEWAY_URL");
  if (!raw) {
    problems.push("MOONPOOL_GATEWAY_URL is required, e.g. http://100.101.102.103:7777 or https://mac.tailnet.ts.net");
    return null;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    problems.push(`MOONPOOL_GATEWAY_URL is not a valid URL (got "${raw}")`);
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    problems.push(`MOONPOOL_GATEWAY_URL must start with http:// or https:// (got "${url.protocol}")`);
    return null;
  }
  if (url.username || url.password || url.search || url.hash) {
    problems.push("MOONPOOL_GATEWAY_URL must not contain credentials, a query or a fragment");
    return null;
  }
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url;
}

export function loadConfig(env: Env = process.env): WebConfig {
  const problems: string[] = [];

  const port = positiveInt(env, "PORT", DEFAULT_PORT, problems);
  if (port > 65535) problems.push(`PORT must be between 1 and 65535 (got ${port})`);
  const dataDir = value(env, "DATA_DIR") ?? "/data";

  const user = value(env, "MOONPOOL_WEB_USER");
  if (!user) problems.push("MOONPOOL_WEB_USER is required (the user name for the web login)");
  else if (!USER.test(user)) {
    problems.push("MOONPOOL_WEB_USER must be 1–64 characters of A–Z, a–z, 0–9, . _ @ - (not starting with a dot)");
  }

  const hashText = value(env, "MOONPOOL_WEB_PASSWORD_HASH");
  let passwordHash: PasswordHash | null = null;
  if (!hashText) {
    problems.push("MOONPOOL_WEB_PASSWORD_HASH is required – create it with `npm run hash-password` or `docker compose run --rm web hash-password`");
  } else {
    passwordHash = parsePasswordHash(hashText);
    if (!passwordHash) {
      problems.push(
        "MOONPOOL_WEB_PASSWORD_HASH is not a valid hash (expected scrypt:<N>:<r>:<p>:<salt>:<hash>, N ≥ 16384) – create it with `npm run hash-password`",
      );
    }
  }

  const gateway = gatewayUrl(env, problems);
  const token = value(env, "MOONPOOL_GATEWAY_TOKEN");
  if (!token) problems.push("MOONPOOL_GATEWAY_TOKEN is required (on the Mac: `moonpool-gateway --print-token`)");
  else if (token.length < MIN_TOKEN_LENGTH) problems.push(`MOONPOOL_GATEWAY_TOKEN is too short (gateway tokens have at least ${MIN_TOKEN_LENGTH} characters)`);
  else if (/[\s,]/.test(token)) problems.push("MOONPOOL_GATEWAY_TOKEN must not contain whitespace or commas");

  const secondFactor = choice<SecondFactor>(env, "MOONPOOL_WEB_2FA", ["app", "off"], "app", problems);
  const idleMin = positiveInt(env, "SESSION_IDLE_MIN", 720, problems);
  const maxDays = positiveInt(env, "SESSION_MAX_DAYS", 7, problems);
  if (maxDays > 365) problems.push(`SESSION_MAX_DAYS must be at most 365 (got ${maxDays})`);
  const cookieSecure = choice<CookieSecure>(env, "COOKIE_SECURE", ["auto", "true", "false"], "auto", problems);
  const proxies = parseTrustedProxies(env.TRUSTED_PROXIES?.trim() ? env.TRUSTED_PROXIES : DEFAULT_TRUSTED_PROXIES, problems);
  const logLevel = choice<LogLevel>(env, "LOG_LEVEL", LOG_LEVELS, "info", problems);

  if (problems.length || !user || !passwordHash || !gateway || !token) throw new ConfigError(problems);
  return {
    port,
    dataDir,
    user,
    passwordHash,
    gatewayUrl: gateway,
    gatewayToken: token,
    secondFactor,
    sessionIdleMs: idleMin * 60_000,
    sessionMaxMs: maxDays * 86_400_000,
    cookieSecure,
    trustedProxies: proxies,
    logLevel,
  };
}
