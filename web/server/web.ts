// HTTP server of MoonPool Web: routing, CSRF (Origin) check, session gate in front of the gateway proxy,
// the per-user documents below `/app-api/`, `/health` and the static frontend.

import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { Auth, type AuthLimits } from "./auth.ts";
import type { WebConfig } from "./config.ts";
import { GatewayClient } from "./gateway.ts";
import { httpError, HttpError, isRecord, originAllowed, pathOf, readJson, sendJson } from "./http.ts";
import type { Logger } from "./log.ts";
import { formatPasswordHash } from "./password.ts";
import { Proxy } from "./proxy.ts";
import { SessionStore, type Session } from "./sessions.ts";
import { StaticFiles } from "./static.ts";
import { probeDataDir, UserDocuments, type DocumentKind } from "./store.ts";

export const DEFAULT_DIST_DIR = fileURLToPath(new URL("../app/dist", import.meta.url));
const DOCUMENT_LIMITS: Record<DocumentKind, number> = { layout: 512 * 1024, prefs: 64 * 1024 };
const SWEEP_INTERVAL_MS = 60_000;

export interface WebServerOptions {
  config: WebConfig;
  log: Logger;
  version: string;
  distDir?: string;
  authLimits?: Partial<AuthLimits>;
  now?: () => number;
}

export interface WebServer {
  server: http.Server;
  sessions: SessionStore;
  gateway: GatewayClient;
  /** Whether DATA_DIR is writable (false = memory only). */
  persistent: boolean;
  /** Stops accepting connections, closes WebSockets, lets requests finish (up to `graceMs`), saves sessions. */
  close(graceMs?: number): Promise<void>;
}

type Route = "health" | "auth" | "app-api" | "api" | "raw" | "web" | "ws" | "static" | "other";

function routeOf(p: string): Route {
  if (p === "/health") return "health";
  if (p.startsWith("/auth/")) return "auth";
  if (p.startsWith("/app-api/")) return "app-api";
  if (p === "/api" || p.startsWith("/api/")) return "api";
  if (p.startsWith("/raw/")) return "raw";
  if (p === "/web" || p.startsWith("/web/")) return "web";
  if (p === "/ws") return "ws";
  return p.startsWith("/") ? "static" : "other";
}

/** Dot segments (also percent-encoded) would let the gateway see a different path than the one checked here. */
function hasDotSegment(p: string): boolean {
  return p.split("/").some((segment) => /^(\.|%2e){1,2}$/i.test(segment));
}

/** `/api/web-login/*` is for the gateway's own clients only (the code must come from the phone, not the browser). */
function isWebLoginApi(p: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(p);
  } catch {
    decoded = p;
  }
  const normalized = decoded.toLowerCase().replace(/\/{2,}/g, "/");
  return normalized === "/api/web-login" || normalized.startsWith("/api/web-login/");
}

export function createWebServer(options: WebServerOptions): WebServer {
  const { config, log, version } = options;
  const persistent = probeDataDir(config.dataDir, log);
  const binding = crypto
    .createHash("sha256")
    .update(`${config.user}\n${formatPasswordHash(config.passwordHash)}`)
    .digest("hex")
    .slice(0, 16);
  const sessions = new SessionStore({
    file: persistent ? path.join(config.dataDir, "sessions.json") : null,
    idleMs: config.sessionIdleMs,
    maxMs: config.sessionMaxMs,
    binding,
    log,
    ...(options.now ? { now: options.now } : {}),
  });
  sessions.load();
  const documents = new UserDocuments(persistent ? config.dataDir : null);
  const gateway = new GatewayClient(config, options.now ? { now: options.now } : {});
  const auth = new Auth({ config, sessions, gateway, log, ...(options.authLimits ? { limits: options.authLimits } : {}), ...(options.now ? { now: options.now } : {}) });
  const proxy = new Proxy({ gateway, log });
  const files = new StaticFiles(options.distDir ?? DEFAULT_DIST_DIR);
  sessions.onEnd = (hash) => proxy.closeSession(hash);
  let closing = false;

  const unauthenticated = (req: http.IncomingMessage): HttpError =>
    httpError(req, 401, "unauthenticated", "Nicht angemeldet", "not signed in");

  const requireSession = (req: http.IncomingMessage): Session => {
    const session = auth.authenticated(req);
    if (!session) throw unauthenticated(req);
    return session;
  };

  async function appApi(req: http.IncomingMessage, res: http.ServerResponse, p: string): Promise<void> {
    const session = requireSession(req);
    const method = req.method === "HEAD" ? "GET" : req.method;
    if (p === "/app-api/me") {
      if (method !== "GET") throw httpError(req, 405, "method_not_allowed", "Nur GET erlaubt", "use GET", {}, { allow: "GET" });
      sendJson(res, 200, {
        user: session.user,
        gateway: { url_host: config.gatewayUrl.host, reachable: await gateway.reachable() },
        session: { created_at: session.createdAt, expires_at: session.expiresAt },
      });
      return;
    }
    const kind: DocumentKind | null = p === "/app-api/layout" ? "layout" : p === "/app-api/prefs" ? "prefs" : null;
    if (!kind) throw httpError(req, 404, "not_found", "Unbekannter Endpunkt", "unknown endpoint");
    if (method === "GET") {
      sendJson(res, 200, { [kind]: (await documents.get(kind, session.user)) ?? null });
      return;
    }
    if (method !== "PUT") throw httpError(req, 405, "method_not_allowed", "Nur GET oder PUT erlaubt", "use GET or PUT", {}, { allow: "GET, PUT" });
    const body = await readJson(req, DOCUMENT_LIMITS[kind]);
    const value = body[kind];
    if (value !== null && !isRecord(value)) {
      throw httpError(req, 400, "invalid_request", `"${kind}" muss ein Objekt oder null sein`, `"${kind}" must be an object or null`);
    }
    await documents.put(kind, session.user, value);
    sendJson(res, 200, { ok: true });
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse, route: Route, requestId: string): Promise<void> {
    const p = pathOf(req);
    const safe = req.method === "GET" || req.method === "HEAD";
    if (route === "other") throw httpError(req, 400, "bad_request", "Ungültiges Anfrageziel", "invalid request target");
    if (route === "health") {
      if (!safe) throw httpError(req, 405, "method_not_allowed", "Nur GET erlaubt", "use GET", {}, { allow: "GET, HEAD" });
      sendJson(res, 200, { ok: true, version, gateway: (await gateway.reachable()) ? "up" : "down" });
      return;
    }
    if (!safe && !originAllowed(req, config.trustedProxies)) {
      log.warn("origin rejected", { request_id: requestId, route, origin: String(req.headers.origin ?? "-").slice(0, 100) });
      throw httpError(req, 403, "origin_mismatch", "Anfrage von fremder Herkunft abgelehnt", "cross-origin request rejected");
    }
    if (route === "auth") {
      if (!(await auth.handle(req, res, p))) throw httpError(req, 404, "not_found", "Unbekannter Endpunkt", "unknown endpoint");
      return;
    }
    if (route === "app-api") {
      await appApi(req, res, p);
      return;
    }
    if (route === "api" || route === "raw" || route === "web") {
      if (hasDotSegment(p)) throw httpError(req, 400, "bad_request", "Ungültiger Pfad", "invalid path");
      if (route === "api" && isWebLoginApi(p)) throw httpError(req, 404, "not_found", "Unbekannter Endpunkt", "unknown endpoint");
      // `/raw/<cap>/…` is authenticated by its expiring, folder-scoped capability (gateway `/api/fs/link`). Sandboxed
      // iframes (HTML preview) have an opaque origin and never send the SameSite=Strict cookie for their resources.
      if (route === "raw") {
        if (!safe) throw httpError(req, 405, "method_not_allowed", "Nur GET erlaubt", "use GET", {}, { allow: "GET, HEAD" });
      } else {
        requireSession(req);
      }
      proxy.http(req, res, p, requestId);
      return;
    }
    if (route === "ws") throw httpError(req, 426, "upgrade_required", "WebSocket-Upgrade erforderlich", "websocket upgrade required", {}, { upgrade: "websocket" });
    if (!safe) throw httpError(req, 405, "method_not_allowed", "Nur GET erlaubt", "use GET", {}, { allow: "GET, HEAD" });
    await files.serve(req, res, p);
  }

  const server = http.createServer((req, res) => {
    const started = performance.now();
    const requestId = crypto.randomUUID();
    const route = routeOf(pathOf(req));
    res.setHeader("x-request-id", requestId);
    if (closing) res.setHeader("connection", "close");
    req.on("error", () => {});
    res.on("error", () => {});
    handle(req, res, route, requestId).catch((e: unknown) => {
      const error = e instanceof HttpError ? e : new HttpError(500, "internal", "internal error");
      if (!(e instanceof HttpError)) {
        log.error("unhandled error", { request_id: requestId, route, error: e instanceof Error ? e.message : String(e) });
      }
      if (res.headersSent) {
        res.destroy();
        return;
      }
      // An unread request body would otherwise stall the keep-alive connection.
      const headers = req.complete ? error.headers : { ...error.headers, connection: "close" };
      sendJson(res, error.status, { error: { code: error.code, message: error.message, ...error.extra } }, headers);
    });
    res.once("close", () => {
      const status = res.statusCode;
      log[status >= 500 ? "error" : status >= 400 && status !== 401 ? "warn" : "debug"]("request", {
        request_id: requestId,
        method: req.method,
        // Never log raw URLs: /raw/ paths carry capabilities, queries could carry anything.
        route,
        status,
        complete: res.writableFinished,
        ms: Math.round(performance.now() - started),
      });
    });
  });

  server.on("upgrade", (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    const p = pathOf(req);
    const route = routeOf(p);
    const reject = (status: number, text: string): void => {
      log.warn("upgrade rejected", { route, status });
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    if (closing) return reject(503, "Service Unavailable");
    if (route !== "ws" && route !== "web") return reject(404, "Not Found");
    if (!originAllowed(req, config.trustedProxies)) return reject(403, "Forbidden");
    if (hasDotSegment(p)) return reject(400, "Bad Request");
    const session = auth.authenticated(req);
    if (!session) return reject(401, "Unauthorized");
    if (route === "ws") {
      const hash = session.hash;
      proxy.webSocket(req, socket, head, hash, () => sessions.touchHash(hash));
    } else {
      if ("setTimeout" in socket && typeof socket.setTimeout === "function") socket.setTimeout(0);
      proxy.tunnel(req, socket, head);
    }
  });

  // Uploads up to 2 GiB must not hit a total request deadline; idle sockets are closed instead.
  server.requestTimeout = 0;
  server.headersTimeout = 20_000;
  server.timeout = 120_000;
  // Longer than Traefik's idle timeout for backend connections (90 s) so the proxy closes first.
  server.keepAliveTimeout = 95_000;

  const sweeper = setInterval(() => {
    const removed = sessions.sweep();
    if (removed) log.debug("sessions expired", { removed, sessions: sessions.size });
  }, SWEEP_INTERVAL_MS);
  sweeper.unref();

  async function close(graceMs = 10_000): Promise<void> {
    closing = true;
    clearInterval(sweeper);
    const closed = Promise.withResolvers<void>();
    server.close(() => closed.resolve());
    server.closeIdleConnections();
    proxy.close();
    const timer = setTimeout(() => server.closeAllConnections(), graceMs);
    await closed.promise;
    clearTimeout(timer);
    sessions.close();
    gateway.close();
  }

  return { server, sessions, gateway, persistent, close };
}
