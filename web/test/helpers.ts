// Shared fixtures: a fake MoonPool gateway (web-login endpoints, echo endpoints, `/ws`, a PI WEB websocket under
// `/web/pi/`) and a MoonPool Web instance on loopback with a temporary DATA_DIR.

import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type { AuthLimits } from "../server/auth.ts";
import { loadConfig, type WebConfig } from "../server/config.ts";
import { Logger } from "../server/log.ts";
import { hashPassword } from "../server/password.ts";
import { createWebServer, type WebServer } from "../server/web.ts";

export const USER = "ben";
export const PASSWORD = "correct horse battery staple";
export const TOKEN = "gateway-token-0123456789abcdef";
export const CODE = "4711";
export const PASSWORD_HASH = await hashPassword(PASSWORD);

export function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "moonpool-web-test-"));
}

export function baseEnv(gatewayUrl: string, dataDir: string): Record<string, string> {
  return {
    MOONPOOL_WEB_USER: USER,
    MOONPOOL_WEB_PASSWORD_HASH: PASSWORD_HASH,
    MOONPOOL_GATEWAY_URL: gatewayUrl,
    MOONPOOL_GATEWAY_TOKEN: TOKEN,
    DATA_DIR: dataDir,
  };
}

export interface SeenRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

interface Challenge {
  code: string;
  attempts: number;
}

export interface FakeGateway {
  origin: string;
  seen: SeenRequest[];
  challenges: Map<string, Challenge>;
  denied: Set<string>;
  /** Headers of the upgrade requests to `/ws`. */
  wsUpgrades: http.IncomingHttpHeaders[];
  /** Status the challenge endpoint answers with (default 200). */
  challengeStatus: number;
  close(): Promise<void>;
}

function send(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}): void {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

export async function startFakeGateway(): Promise<FakeGateway> {
  const seen: SeenRequest[] = [];
  const challenges = new Map<string, Challenge>();
  const denied = new Set<string>();
  const wsUpgrades: http.IncomingHttpHeaders[] = [];
  let counter = 0;
  const state: { challengeStatus: number } = { challengeStatus: 200 };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
      const url = new URL(req.url ?? "/", "http://gateway");
      if (url.pathname === "/api/health") return send(res, 200, { ok: true, version: "test" });
      if (url.pathname.startsWith("/web/pi/")) {
        res.writeHead(200, { "content-type": "text/html", "set-cookie": "pi=1; Path=/web/" });
        res.end("<p>pi web</p>");
        return;
      }
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        return send(res, 401, { error: { code: "unauthorized", message: "missing or invalid token" } });
      }
      const json = (body ? JSON.parse(body) : {}) as Record<string, unknown>;
      if (url.pathname === "/api/web-login/challenge" && req.method === "POST") {
        if (state.challengeStatus !== 200) {
          return send(res, state.challengeStatus, { error: { code: "rate_limited", message: "slow down", retry_after_s: 30 } });
        }
        const id = `challenge-${++counter}`;
        challenges.set(id, { code: CODE, attempts: 5 });
        return send(res, 200, { id, expires_at: Date.now() + 120_000, ttl_s: 120, push_devices: 1, app_clients: 2 });
      }
      if (url.pathname === "/api/web-login/challenge" && req.method === "DELETE") {
        challenges.delete(url.searchParams.get("id") ?? "");
        return send(res, 200, { ok: true });
      }
      if (url.pathname === "/api/web-login/verify" && req.method === "POST") {
        const id = String(json.id);
        if (denied.has(id)) return send(res, 410, { error: { code: "challenge_denied", message: "denied" } });
        const challenge = challenges.get(id);
        if (!challenge) return send(res, 410, { error: { code: "challenge_gone", message: "gone" } });
        if (json.code !== challenge.code) {
          challenge.attempts--;
          if (challenge.attempts === 0) challenges.delete(id);
          return send(res, 401, { error: { code: "code_invalid", message: "wrong", attempts_left: challenge.attempts } });
        }
        challenges.delete(id);
        return send(res, 200, { ok: true });
      }
      if (url.pathname === "/api/redirect") {
        res.writeHead(302, { location: `http://${req.headers.host}/api/x?moved=1` });
        res.end();
        return;
      }
      if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/raw/")) {
        return send(
          res,
          200,
          { method: req.method, url: req.url, headers: req.headers, length: Buffer.byteLength(body) },
          { "set-cookie": ["gw=1; Path=/", "other=2"], "x-upstream": "yes", connection: "keep-alive, x-upstream-hop", "x-upstream-hop": "1" },
        );
      }
      send(res, 404, { error: { code: "not_found", message: "not found" } });
    });
  });

  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols) => (protocols.has("herdr-gateway") ? "herdr-gateway" : false),
  });
  server.on("upgrade", (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? "/", "http://gateway");
    const protocols = String(req.headers["sec-websocket-protocol"] ?? "").split(",").map((p) => p.trim());
    if (url.pathname.startsWith("/web/pi/")) {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
        ws.on("message", (data, isBinary) => ws.send(data, { binary: isBinary }));
      });
      return;
    }
    if (url.pathname !== "/ws" || !protocols.includes(`bearer.${TOKEN}`)) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    wsUpgrades.push(req.headers);
    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      ws.send(JSON.stringify({ type: "hello", lang: url.searchParams.get("lang") }));
      ws.send(JSON.stringify({ type: "web_login", id: "x", code: "1234", expires_at: Date.now() + 1000, client: {} }));
      ws.send(JSON.stringify({ type: "web_login_done", id: "x", result: "approved" }));
      ws.send(JSON.stringify({ type: "sessions", sessions: [], note: "mentions \"web_login\" in a string" }));
      ws.on("message", (data) => {
        const text = data.toString();
        if (text === "close-4000") ws.close(4000, "bye");
        else ws.send(JSON.stringify({ type: "reply", echo: text }));
      });
    });
  });

  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", () => listening.resolve());
  await listening.promise;
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    seen,
    challenges,
    denied,
    wsUpgrades,
    get challengeStatus() {
      return state.challengeStatus;
    },
    set challengeStatus(status: number) {
      state.challengeStatus = status;
    },
    close: async () => {
      for (const client of wss.clients) client.terminate();
      server.closeAllConnections();
      const closed = Promise.withResolvers<void>();
      server.close(() => closed.resolve());
      await closed.promise;
    },
  };
}

export interface TestWeb {
  url: string;
  host: string;
  gateway: FakeGateway;
  config: WebConfig;
  web: WebServer;
  logs: string[];
  dataDir: string;
  close(): Promise<void>;
}

export interface StartOptions {
  env?: Record<string, string>;
  distDir?: string;
  authLimits?: Partial<AuthLimits>;
  dataDir?: string;
  gateway?: FakeGateway;
}

export async function startWeb(options: StartOptions = {}): Promise<TestWeb> {
  const gateway = options.gateway ?? (await startFakeGateway());
  const dataDir = options.dataDir ?? tempDir();
  const config = loadConfig({ ...baseEnv(gateway.origin, dataDir), ...options.env });
  const logs: string[] = [];
  const log = new Logger("debug", (line) => logs.push(line));
  const web = createWebServer({
    config,
    log,
    version: "0.0.0-test",
    distDir: options.distDir ?? path.join(dataDir, "no-dist"),
    ...(options.authLimits ? { authLimits: options.authLimits } : {}),
  });
  const listening = Promise.withResolvers<void>();
  web.server.listen(0, "127.0.0.1", () => listening.resolve());
  await listening.promise;
  const { port } = web.server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    host: `127.0.0.1:${port}`,
    gateway,
    config,
    web,
    logs,
    dataDir,
    close: async () => {
      await web.close(500);
      if (!options.gateway) await gateway.close();
    },
  };
}

export interface Reply {
  status: number;
  headers: Headers;
  json: Record<string, unknown>;
  text: string;
}

export interface CallOptions {
  method?: string;
  body?: unknown;
  cookie?: string;
  origin?: string | null;
  headers?: Record<string, string>;
}

/** Same-origin request as a browser would send it (Origin header for non-GET). */
export async function call(t: TestWeb, target: string, options: CallOptions = {}): Promise<Reply> {
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  const headers: Record<string, string> = { ...options.headers };
  if (options.body !== undefined) headers["content-type"] ??= "application/json";
  if (options.cookie) headers.cookie = options.cookie;
  const origin = options.origin === undefined ? (method === "GET" || method === "HEAD" ? null : t.url) : options.origin;
  if (origin) headers.origin = origin;
  const res = await fetch(`${t.url}${target}`, {
    method,
    headers,
    redirect: "manual",
    body: options.body === undefined ? undefined : typeof options.body === "string" ? options.body : JSON.stringify(options.body),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = {};
  }
  return { status: res.status, headers: res.headers, json, text };
}

/** `moonpool_session=<id>` from a response, or null when the cookie was cleared/not set. */
export function sessionCookie(reply: Reply): string | null {
  for (const line of reply.headers.getSetCookie()) {
    const match = /^moonpool_session=([^;]*)/.exec(line);
    if (match) return match[1] ? `moonpool_session=${match[1]}` : null;
  }
  return null;
}

export function errorOf(reply: Reply): Record<string, unknown> {
  const error = reply.json.error;
  return typeof error === "object" && error !== null ? (error as Record<string, unknown>) : {};
}

/** Password + second factor; returns the authenticated cookie. */
export async function login(t: TestWeb, headers: Record<string, string> = {}): Promise<string> {
  const first = await call(t, "/auth/login", { body: { username: USER, password: PASSWORD }, headers });
  if (first.status !== 200) throw new Error(`login failed: ${first.status} ${first.text}`);
  const pending = sessionCookie(first);
  if (!pending) throw new Error("no pre-auth cookie");
  if (first.json.stage === "ok") return pending;
  const second = await call(t, "/auth/second-factor", { body: { code: CODE }, cookie: pending, headers });
  if (second.status !== 200) throw new Error(`second factor failed: ${second.status} ${second.text}`);
  const cookie = sessionCookie(second);
  if (!cookie) throw new Error("no session cookie");
  return cookie;
}
