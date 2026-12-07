// HTTP helpers shared by the routes: JSON errors, bounded body reads, client IP / forwarded headers from trusted
// proxies, cookies, the Origin check and the security headers of our own responses.

import type http from "node:http";
import net from "node:net";

export type Lang = "de" | "en";

/** German by default; English when the browser's first preferred language is English. */
export function langOf(req: http.IncomingMessage): Lang {
  const first = String(req.headers["accept-language"] ?? "").split(",")[0]?.trim().toLowerCase() ?? "";
  return first.startsWith("en") ? "en" : "de";
}

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers: Record<string, string>;
  /** Extra fields of the error object (e.g. `attempts_left`, `retry_after_s`). */
  readonly extra: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    extra: Record<string, unknown> = {},
    headers: Record<string, string> = {},
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
    this.headers = headers;
  }
}

/** Bilingual error: the message follows the request's language. */
export function httpError(
  req: http.IncomingMessage,
  status: number,
  code: string,
  de: string,
  en: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): HttpError {
  return new HttpError(status, code, langOf(req) === "en" ? en : de, extra, headers);
}

export function rateLimited(req: http.IncomingMessage, retryAfterSeconds: number): HttpError {
  return httpError(
    req,
    429,
    "rate_limited",
    `Zu viele Versuche – bitte in ${retryAfterSeconds} s erneut versuchen`,
    `Too many attempts – please try again in ${retryAfterSeconds} s`,
    { retry_after_s: retryAfterSeconds },
    { "retry-after": String(retryAfterSeconds) },
  );
}

/** Content-Security-Policy of the frontend (contract). */
export const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob:; connect-src 'self'; frame-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'";

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy": CSP,
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "cross-origin-opener-policy": "same-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

export function sendJson(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(data)),
    "cache-control": "no-store",
    ...headers,
  });
  res.end(res.req.method === "HEAD" ? undefined : data);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads a JSON object body of at most `maxBytes`; 413/415/400 otherwise. */
export function readJson(req: http.IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  const type = req.headers["content-type"] ?? "";
  if (!/^application\/json(\s*;|$)/i.test(type)) {
    return Promise.reject(httpError(req, 415, "unsupported_media_type", "Content-Type muss application/json sein", "Content-Type must be application/json"));
  }
  const tooLarge = httpError(req, 413, "body_too_large", `Anfrage größer als ${maxBytes} Byte`, `request body exceeds ${maxBytes} bytes`);
  if (Number(req.headers["content-length"] ?? 0) > maxBytes) return Promise.reject(tooLarge);
  const { promise, resolve, reject } = Promise.withResolvers<Record<string, unknown>>();
  const chunks: Buffer[] = [];
  let size = 0;
  const onData = (chunk: Buffer): void => {
    size += chunk.length;
    if (size <= maxBytes) {
      chunks.push(chunk);
      return;
    }
    // Stop buffering but drain the rest so the 413 can still be written.
    req.off("data", onData);
    req.resume();
    reject(tooLarge);
  };
  req.on("data", onData);
  req.once("error", reject);
  req.once("end", () => {
    if (size > maxBytes) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      reject(httpError(req, 400, "invalid_json", "Anfrage ist kein gültiges JSON", "request body is not valid JSON"));
      return;
    }
    if (isRecord(parsed)) resolve(parsed);
    else reject(httpError(req, 400, "invalid_json", "Anfrage muss ein JSON-Objekt sein", "request body must be a JSON object"));
  });
  return promise;
}

function stripMappedIpv4(address: string): string {
  return address.startsWith("::ffff:") && net.isIPv4(address.slice(7)) ? address.slice(7) : address;
}

export function isTrustedPeer(address: string, trusted: net.BlockList | null): boolean {
  const ip = stripMappedIpv4(address);
  return trusted !== null && net.isIP(ip) !== 0 && trusted.check(ip, net.isIPv6(ip) ? "ipv6" : "ipv4");
}

function fromTrustedProxy(req: http.IncomingMessage, trusted: net.BlockList | null): boolean {
  return isTrustedPeer(req.socket.remoteAddress ?? "", trusted);
}

/**
 * The socket peer, or — when the peer is a trusted proxy — the right-most X-Forwarded-For hop that is not
 * itself a trusted proxy (hops left of it are client-controlled).
 */
export function clientIp(req: http.IncomingMessage, trusted: net.BlockList | null): string {
  const remote = stripMappedIpv4(req.socket.remoteAddress ?? "");
  if (!isTrustedPeer(remote, trusted)) return remote;
  const header = req.headers["x-forwarded-for"];
  const hops = (Array.isArray(header) ? header.join(",") : (header ?? ""))
    .split(",")
    .map((hop) => stripMappedIpv4(hop.trim()))
    .filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = hops[i] ?? "";
    if (!net.isIP(hop)) return remote;
    if (!isTrustedPeer(hop, trusted)) return hop;
  }
  return hops[0] ?? remote;
}

/** First value of a (possibly repeated, comma-separated) forwarded header. */
function forwarded(req: http.IncomingMessage, name: string): string | undefined {
  const raw = req.headers[name];
  const value = (Array.isArray(raw) ? raw[0] : raw)?.split(",")[0]?.trim();
  return value ? value : undefined;
}

/** Host the browser talked to: X-Forwarded-Host from a trusted proxy, else the Host header. */
export function requestHost(req: http.IncomingMessage, trusted: net.BlockList | null): string | undefined {
  const host = (fromTrustedProxy(req, trusted) ? forwarded(req, "x-forwarded-host") : undefined) ?? req.headers.host;
  return host?.toLowerCase();
}

/** HTTPS as seen by the browser (TLS socket or X-Forwarded-Proto: https from a trusted proxy). */
export function isHttps(req: http.IncomingMessage, trusted: net.BlockList | null): boolean {
  if ("encrypted" in req.socket && req.socket.encrypted === true) return true;
  return fromTrustedProxy(req, trusted) && forwarded(req, "x-forwarded-proto")?.toLowerCase() === "https";
}

/** CSRF protection: the Origin header must name the host the request was sent to. */
export function originAllowed(req: http.IncomingMessage, trusted: net.BlockList | null): boolean {
  const origin = req.headers.origin;
  const host = requestHost(req, trusted);
  if (!origin || !host || origin === "null") return false;
  try {
    const url = new URL(origin);
    return (url.protocol === "https:" || url.protocol === "http:") && url.host.toLowerCase() === host;
  } catch {
    return false;
  }
}

export function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    if (!cookies.has(name)) cookies.set(name, part.slice(index + 1).trim());
  }
  return cookies;
}

export function serializeCookie(name: string, value: string, options: { maxAgeSeconds: number; secure: boolean }): string {
  return [
    `${name}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`,
    ...(options.secure ? ["Secure"] : []),
  ].join("; ");
}

/** Path of the raw request target (no query), or null when it is not origin-form. */
export function pathOf(req: http.IncomingMessage): string {
  const url = req.url ?? "/";
  const index = url.indexOf("?");
  return index === -1 ? url : url.slice(0, index);
}
