// HTTP API of the push relay: `GET /health`, `POST /v1/register` (device → relay_token) and `POST /v1/push`
// (relay_token-authenticated forward to APNs). Stateless: a relay_token is an HMAC over the push target.

import crypto from "node:crypto";
import http from "node:http";
import net from "node:net";
import type { ApnsPriority, ApnsSender } from "./apns.ts";
import { ENVIRONMENTS, PUSH_TYPES, type ApnsEnvironment, type PushType, type RelayConfig } from "./config.ts";
import { fingerprint, type Logger } from "./log.ts";
import { RateLimiter, type RateDecision } from "./ratelimit.ts";

/** APNs rejects payloads above 4 KiB. */
export const MAX_PAYLOAD_BYTES = 4096;
/** Whole request body: payload plus target fields and JSON escaping headroom. */
export const MAX_BODY_BYTES = 16 * 1024;
/** Device tokens are 32 bytes; Live Activity (push-to-start / update) tokens are longer. */
const DEVICE_TOKEN = /^[0-9a-f]{64,512}$/i;
const AUTHORIZATION = /^Relay ([A-Za-z0-9_-]{43})$/;
/** Apple's limit for apns-collapse-id. */
const MAX_COLLAPSE_ID_BYTES = 64;
/** Topic suffixes APNs requires for these push types (`<bundle id>.push-type.<type>`). */
const TYPED_TOPIC_SUFFIX = /\.push-type\.([a-z]+)$/;
const SUFFIXED_PUSH_TYPES: readonly PushType[] = ["widgets", "liveactivity"];
/** Response header set when the caller authenticated with RELAY_SECRET_PREVIOUS: re-register soon. */
export const STALE_TOKEN_HEADER = "x-relay-token-stale";

export interface PushTarget {
  deviceToken: string;
  environment: ApnsEnvironment;
  topic: string;
}

/** `base64url(HMAC-SHA256(secret, "v1|" + environment + "|" + topic + "|" + device_token))` */
export function relayToken(secret: Buffer, target: PushTarget): string {
  return crypto
    .createHmac("sha256", secret)
    .update(`v1|${target.environment}|${target.topic}|${target.deviceToken}`)
    .digest("base64url");
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers: Record<string, string>;

  constructor(status: number, code: string, message: string, headers: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const type = req.headers["content-type"] ?? "";
  if (!/^application\/json(\s*;|$)/i.test(type)) {
    return Promise.reject(new HttpError(415, "unsupported_media_type", "Content-Type must be application/json"));
  }
  const tooLarge = new HttpError(413, "body_too_large", `request body exceeds ${MAX_BODY_BYTES} bytes`);
  if (Number(req.headers["content-length"] ?? 0) > MAX_BODY_BYTES) return Promise.reject(tooLarge);
  const { promise, resolve, reject } = Promise.withResolvers<Record<string, unknown>>();
  const chunks: Buffer[] = [];
  let size = 0;
  const onData = (chunk: Buffer): void => {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) {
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
    if (size > MAX_BODY_BYTES) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      reject(new HttpError(400, "invalid_json", "request body is not valid JSON"));
      return;
    }
    if (isRecord(parsed)) resolve(parsed);
    else reject(new HttpError(400, "invalid_json", "request body must be a JSON object"));
  });
  return promise;
}

function stripMappedIpv4(address: string): string {
  return address.startsWith("::ffff:") && net.isIPv4(address.slice(7)) ? address.slice(7) : address;
}

/**
 * The socket peer, or — when the peer is a trusted proxy — the right-most X-Forwarded-For hop that is not
 * itself a trusted proxy (hops left of it are client-controlled).
 */
export function clientIp(req: http.IncomingMessage, trusted: net.BlockList | null): string {
  const isTrusted = (address: string): boolean =>
    trusted !== null && net.isIP(address) !== 0 && trusted.check(address, net.isIPv6(address) ? "ipv6" : "ipv4");
  const remote = stripMappedIpv4(req.socket.remoteAddress ?? "");
  if (!isTrusted(remote)) return remote;
  const header = req.headers["x-forwarded-for"];
  const hops = (Array.isArray(header) ? header.join(",") : (header ?? ""))
    .split(",")
    .map((hop) => stripMappedIpv4(hop.trim()))
    .filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = hops[i] ?? "";
    if (!net.isIP(hop)) return remote;
    if (!isTrusted(hop)) return hop;
  }
  return hops[0] ?? remote;
}

function target(body: Record<string, unknown>): PushTarget {
  const { device_token: deviceToken, environment, topic } = body;
  if (typeof deviceToken !== "string" || !DEVICE_TOKEN.test(deviceToken)) {
    throw new HttpError(400, "invalid_device_token", "device_token must be a hex APNs token (64–512 characters)");
  }
  if (typeof environment !== "string" || !ENVIRONMENTS.includes(environment as ApnsEnvironment)) {
    throw new HttpError(400, "invalid_environment", `environment must be one of ${ENVIRONMENTS.join(", ")}`);
  }
  if (typeof topic !== "string" || !topic) throw new HttpError(400, "invalid_topic", "topic is required");
  // Tokens are hex; normalise so the HMAC does not depend on the client's casing.
  return { deviceToken: deviceToken.toLowerCase(), environment: environment as ApnsEnvironment, topic };
}

function limited(decision: RateDecision): void {
  if (decision.ok) return;
  throw new HttpError(429, "rate_limited", "too many requests", { "retry-after": String(decision.retryAfterSeconds) });
}

/** Maps the APNs status onto the relay response: device/payload verdicts pass through, provider errors are 502. */
function responseStatus(apnsStatus: number): number {
  return [200, 400, 410, 413, 429].includes(apnsStatus) ? apnsStatus : 502;
}

export interface RelayOptions {
  config: RelayConfig;
  apns: ApnsSender;
  log: Logger;
  version: string;
}

export interface Relay {
  server: http.Server;
  /** Stops accepting connections, lets in-flight requests finish (up to `graceMs`), closes APNs sessions. */
  close(graceMs?: number): Promise<void>;
}

export function createRelay(options: RelayOptions): Relay {
  const { config, apns, log, version } = options;
  const limits = {
    registerIp: new RateLimiter(config.rate.registerPerIp),
    pushIp: new RateLimiter(config.rate.pushPerIp),
    pushToken: new RateLimiter(config.rate.pushPerToken),
  };
  let closing = false;

  const topicAllowed = (topic: string): boolean => {
    const base = topic.replace(TYPED_TOPIC_SUFFIX, "");
    return config.topics.includes(topic) || (base !== topic && config.topics.includes(base));
  };

  /** Constant-time check against the current and (during rotation) the previous secret. */
  const verify = (provided: string, pushTarget: PushTarget): "current" | "previous" | null => {
    const given = Buffer.from(provided, "base64url");
    // base64url ignores the unused low bits of the last character: only the canonical spelling counts, otherwise
    // one token would get several rate-limit buckets.
    if (given.length !== 32 || given.toString("base64url") !== provided) return null;
    const current = crypto.timingSafeEqual(given, Buffer.from(relayToken(config.secret, pushTarget), "base64url"));
    const previous =
      config.previousSecret !== null &&
      crypto.timingSafeEqual(given, Buffer.from(relayToken(config.previousSecret, pushTarget), "base64url"));
    return current ? "current" : previous ? "previous" : null;
  };

  const send = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...(closing ? { connection: "close" } : {}),
      ...headers,
    });
    res.end(JSON.stringify(body));
  };

  async function register(req: http.IncomingMessage, res: http.ServerResponse, ip: string): Promise<void> {
    limited(limits.registerIp.take(ip));
    const pushTarget = target(await readJson(req));
    if (!topicAllowed(pushTarget.topic)) throw new HttpError(403, "topic_not_allowed", "topic is not served by this relay");
    log.info("register", {
      environment: pushTarget.environment,
      topic: pushTarget.topic,
      device: fingerprint(pushTarget.deviceToken),
      ip: log.ip(ip),
    });
    send(res, 200, { relay_token: relayToken(config.secret, pushTarget) });
  }

  async function push(req: http.IncomingMessage, res: http.ServerResponse, ip: string): Promise<void> {
    limited(limits.pushIp.take(ip));
    const unauthorized = new HttpError(401, "unauthorized", "missing or invalid relay token", { "www-authenticate": "Relay" });
    const token = AUTHORIZATION.exec(req.headers.authorization ?? "")?.[1];
    if (!token) throw unauthorized;
    const body = await readJson(req);
    const pushTarget = target(body);
    const secret = verify(token, pushTarget);
    if (!secret) {
      log.warn("push rejected: invalid relay token", { device: fingerprint(pushTarget.deviceToken), ip: log.ip(ip) });
      throw unauthorized;
    }
    limited(limits.pushToken.take(token));
    if (!topicAllowed(pushTarget.topic)) throw new HttpError(403, "topic_not_allowed", "topic is not served by this relay");

    const pushType = body.push_type;
    if (typeof pushType !== "string" || !PUSH_TYPES.includes(pushType as PushType)) {
      throw new HttpError(400, "invalid_push_type", `push_type must be one of ${PUSH_TYPES.join(", ")}`);
    }
    const suffix = TYPED_TOPIC_SUFFIX.exec(pushTarget.topic)?.[1];
    if ((SUFFIXED_PUSH_TYPES.includes(pushType as PushType) || suffix !== undefined) && suffix !== pushType) {
      throw new HttpError(400, "topic_push_type_mismatch", `push_type ${pushType} requires topic <bundle id>.push-type.${pushType}`);
    }
    const priority = body.priority ?? (pushType === "background" ? 5 : 10);
    if (priority !== 1 && priority !== 5 && priority !== 10) {
      throw new HttpError(400, "invalid_priority", "priority must be 1, 5 or 10");
    }
    if (pushType === "background" && priority === 10) {
      throw new HttpError(400, "invalid_priority", "background pushes must use priority 5 or 1");
    }
    const expiration = body.expiration;
    if (expiration !== undefined && (typeof expiration !== "number" || !Number.isSafeInteger(expiration) || expiration < 0)) {
      throw new HttpError(400, "invalid_expiration", "expiration must be epoch seconds (integer ≥ 0)");
    }
    const collapseId = body.collapse_id;
    if (
      collapseId !== undefined &&
      (typeof collapseId !== "string" || !collapseId || Buffer.byteLength(collapseId) > MAX_COLLAPSE_ID_BYTES)
    ) {
      throw new HttpError(400, "invalid_collapse_id", `collapse_id must be a string of 1–${MAX_COLLAPSE_ID_BYTES} bytes`);
    }
    if (!isRecord(body.payload)) throw new HttpError(400, "invalid_payload", "payload must be a JSON object");
    const payload = JSON.stringify(body.payload);
    const bytes = Buffer.byteLength(payload);
    if (bytes > MAX_PAYLOAD_BYTES) {
      throw new HttpError(413, "payload_too_large", `payload is ${bytes} bytes, APNs allows ${MAX_PAYLOAD_BYTES}`);
    }

    const started = performance.now();
    const fields = {
      environment: pushTarget.environment,
      topic: pushTarget.topic,
      push_type: pushType,
      priority,
      bytes,
      device: fingerprint(pushTarget.deviceToken),
      relay_token: fingerprint(token),
      stale_token: secret === "previous",
    };
    let result;
    try {
      result = await apns.send(pushTarget.environment, pushTarget.deviceToken, {
        topic: pushTarget.topic,
        pushType: pushType as PushType,
        priority: priority as ApnsPriority,
        expiration,
        collapseId,
        body: payload,
      });
    } catch (e) {
      log.error("push failed: APNs unreachable", { ...fields, error: e instanceof Error ? e.message : String(e) });
      throw new HttpError(502, "apns_unreachable", "APNs could not be reached");
    }
    const status = responseStatus(result.status);
    const level = status === 502 ? "error" : "info";
    log[level]("push", {
      ...fields,
      status: result.status,
      reason: result.reason,
      apns_id: result.apnsId,
      ms: Math.round(performance.now() - started),
    });
    send(
      res,
      status,
      { status: result.status, apns_id: result.apnsId, reason: result.reason },
      secret === "previous" ? { [STALE_TOKEN_HEADER]: "1" } : {},
    );
  }

  const routes = new Map<string, { method: string; run: typeof push }>([
    ["/v1/register", { method: "POST", run: register }],
    ["/v1/push", { method: "POST", run: push }],
  ]);

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const path = (req.url ?? "/").split("?")[0] ?? "/";
    if (path === "/health") {
      if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "method_not_allowed", "use GET", { allow: "GET, HEAD" });
      send(res, 200, { ok: true, version });
      return;
    }
    const route = routes.get(path);
    if (!route) throw new HttpError(404, "not_found", "unknown endpoint");
    if (req.method !== route.method) {
      throw new HttpError(405, "method_not_allowed", `use ${route.method}`, { allow: route.method });
    }
    await route.run(req, res, clientIp(req, config.trustedProxies));
  }

  const server = http.createServer((req, res) => {
    const started = performance.now();
    const requestId = crypto.randomUUID();
    res.setHeader("x-request-id", requestId);
    handle(req, res).catch((e: unknown) => {
      const error = e instanceof HttpError ? e : new HttpError(500, "internal", "internal error");
      if (!(e instanceof HttpError)) log.error("unhandled error", { request_id: requestId, error: e instanceof Error ? e.message : String(e) });
      if (res.headersSent) {
        res.destroy();
        return;
      }
      // An unread request body would otherwise stall the keep-alive connection.
      const headers = error.status === 413 ? { ...error.headers, connection: "close" } : error.headers;
      send(res, error.status, { error: { code: error.code, message: error.message } }, headers);
    });
    res.once("finish", () => {
      const path = (req.url ?? "/").split("?")[0] ?? "/";
      const status = res.statusCode;
      log[status >= 500 ? "error" : status >= 400 ? "warn" : "debug"]("request", {
        request_id: requestId,
        method: req.method,
        // Never log raw URLs (query strings could carry tokens).
        path: path === "/health" || routes.has(path) ? path : "other",
        status,
        ms: Math.round(performance.now() - started),
      });
    });
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 20_000;
  // Longer than Traefik's idle timeout for backend connections (90 s) so the proxy closes first.
  server.keepAliveTimeout = 95_000;

  async function close(graceMs = 10_000): Promise<void> {
    closing = true;
    const closed = Promise.withResolvers<void>();
    server.close(() => closed.resolve());
    server.closeIdleConnections();
    const timer = setTimeout(() => server.closeAllConnections(), graceMs);
    await closed.promise;
    clearTimeout(timer);
    apns.close();
  }

  return { server, close };
}
