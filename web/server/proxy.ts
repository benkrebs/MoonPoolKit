// Proxy to the gateway: `/api/*`, `/raw/*`, `/web/*` as streamed HTTP (bodies in both directions), `/ws` as a
// message-level WebSocket proxy (drops `web_login*` messages, passes ping/pong, maps close codes, backpressure)
// and WebSocket upgrades below `/web/*` (PI WEB) as raw tunnels. The browser's Authorization/Cookie headers never
// reach the gateway; the gateway token is added here and never reaches the browser.

import type http from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import type { GatewayClient } from "./gateway.ts";
import { httpError, sendJson } from "./http.ts";
import type { Logger } from "./log.ts";

/** Uploads through the proxy (the gateway enforces its own, smaller limits per endpoint). */
export const MAX_UPLOAD_BYTES = 2 * 1024 ** 3;
/** Idle time of a proxied request (no bytes in either direction) before it is aborted. */
const IDLE_TIMEOUT_MS = 10 * 60_000;
const WS_HANDSHAKE_TIMEOUT_MS = 10_000;
const WS_MAX_PAYLOAD = 64 * 1024 * 1024;
/** Backpressure: pause the sending side above HIGH buffered bytes, resume below LOW, give up above HARD. */
const WS_HIGH_WATER = 4 * 1024 * 1024;
const WS_LOW_WATER = 1024 * 1024;
const WS_HARD_LIMIT = 32 * 1024 * 1024;

const HOP_BY_HOP: Record<string, true> = {
  "connection": true,
  "keep-alive": true,
  "proxy-authenticate": true,
  "proxy-authorization": true,
  "proxy-connection": true,
  "te": true,
  "trailer": true,
  "trailers": true,
  "transfer-encoding": true,
  "upgrade": true,
};

/** Browser headers that must not reach the gateway (credentials, our proxy chain, our own client marker). */
const DROPPED_REQUEST_HEADERS: Record<string, true> = {
  "host": true,
  "cookie": true,
  "authorization": true,
  "referer": true,
  "forwarded": true,
  "x-forwarded-for": true,
  "x-forwarded-host": true,
  "x-forwarded-proto": true,
  "x-forwarded-port": true,
  "x-forwarded-prefix": true,
  "x-real-ip": true,
  "x-moonpool-client": true,
};

/** Headers named in `Connection: a, b` are hop-by-hop as well. */
function connectionTokens(headers: http.IncomingHttpHeaders): Set<string> {
  return new Set(
    String(headers.connection ?? "")
      .split(",")
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean),
  );
}

/** Request headers for the gateway: browser headers minus credentials/hop-by-hop, plus the bearer token. */
export function upstreamRequestHeaders(req: http.IncomingMessage, gateway: GatewayClient, upgrade = false): http.OutgoingHttpHeaders {
  const listed = connectionTokens(req.headers);
  const out: http.OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined || DROPPED_REQUEST_HEADERS[name] === true) continue;
    const keepForUpgrade = upgrade && (name === "connection" || name === "upgrade");
    if ((HOP_BY_HOP[name] === true || listed.has(name)) && !keepForUpgrade) continue;
    out[name] = value;
  }
  // Already checked against our host; the gateway (and PI WEB behind it) sees its own origin.
  if (req.headers.origin) out.origin = gateway.base.origin;
  out.authorization = gateway.authorization;
  out["x-moonpool-client"] = "web";
  return out;
}

/** Response headers for the browser: no hop-by-hop headers, no cookies of the gateway, own-origin redirects. */
export function downstreamResponseHeaders(res: http.IncomingMessage, gateway: GatewayClient): http.OutgoingHttpHeaders {
  const listed = connectionTokens(res.headers);
  const out: http.OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(res.headers)) {
    if (value === undefined || name === "set-cookie" || HOP_BY_HOP[name] === true || listed.has(name)) continue;
    out[name] = value;
  }
  const location = res.headers.location;
  const prefix = `${gateway.base.origin}${gateway.basePath}`;
  if (typeof location === "string" && location.startsWith(`${prefix}/`)) out.location = location.slice(prefix.length);
  out["x-content-type-options"] ??= "nosniff";
  return out;
}

/** `ws` close codes that may be sent in a close frame. */
function sendable(code: number): boolean {
  return (code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1014) || (code >= 3000 && code <= 4999);
}

/** Close code to pass on: 1005 (no code) → 1000; abnormal ends → 1014 (bad gateway) or 1001 (browser went away). */
export function mapCloseCode(code: number, from: "upstream" | "client"): number {
  if (sendable(code)) return code;
  if (code === 1005) return 1000;
  return from === "upstream" ? 1014 : 1001;
}

/** Gateway messages the browser must not see: the web-login code is meant for the phone only. */
export function isFilteredMessage(data: RawData, isBinary: boolean): boolean {
  if (isBinary || !Buffer.isBuffer(data) || !data.includes('"web_login')) return false;
  try {
    const parsed: unknown = JSON.parse(data.toString("utf8"));
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      "type" in parsed &&
      typeof parsed.type === "string" &&
      parsed.type.startsWith("web_login")
    );
  } catch {
    return false;
  }
}

function rejectUpgrade(socket: Duplex, status: number, text: string): void {
  if (!socket.writable) {
    socket.destroy();
    return;
  }
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export interface ProxyOptions {
  gateway: GatewayClient;
  log: Logger;
  maxUploadBytes?: number;
}

export class Proxy {
  private readonly gateway: GatewayClient;
  private readonly log: Logger;
  private readonly maxUpload: number;
  private readonly wss = new WebSocketServer({
    noServer: true,
    autoPong: false,
    perMessageDeflate: false,
    maxPayload: WS_MAX_PAYLOAD,
    handleProtocols: (protocols) => (protocols.has("herdr-gateway") ? "herdr-gateway" : false),
  });
  /** Open `/ws` pairs per session hash (closed on logout/expiry). */
  private readonly bySession = new Map<string, Set<WebSocket>>();
  private readonly tunnels = new Set<Duplex>();
  private readonly upstreams = new Set<WebSocket>();

  constructor(options: ProxyOptions) {
    this.gateway = options.gateway;
    this.log = options.log;
    this.maxUpload = options.maxUploadBytes ?? MAX_UPLOAD_BYTES;
  }

  /** Number of open `/ws` connections. */
  get webSockets(): number {
    let n = 0;
    for (const set of this.bySession.values()) n += set.size;
    return n;
  }

  /** Streams one HTTP request to the gateway and the response back. */
  http(req: http.IncomingMessage, res: http.ServerResponse, path: string, requestId: string): void {
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > this.maxUpload) {
      res.setHeader("connection", "close");
      throw httpError(req, 413, "body_too_large", "Datei zu groß (max. 2 GiB)", "file too large (max. 2 GiB)");
    }
    const headers = upstreamRequestHeaders(req, this.gateway);
    headers["x-request-id"] = requestId;
    const upstream = this.gateway.request(req.url ?? "/", { method: req.method, headers });
    upstream.setTimeout(IDLE_TIMEOUT_MS, () => upstream.destroy(new Error("idle timeout")));
    req.socket.setTimeout(IDLE_TIMEOUT_MS);

    upstream.once("response", (up) => {
      if (up.statusCode === 401 && path.startsWith("/api/")) {
        // The gateway rejected our token. Passing the 401 on would send the browser back to the login screen.
        up.resume();
        this.log.error("gateway rejected MOONPOOL_GATEWAY_TOKEN", { request_id: requestId });
        sendJson(res, 502, {
          error: {
            code: "gateway_auth_failed",
            message: httpError(
              req,
              502,
              "gateway_auth_failed",
              "Der Gateway lehnt das Token ab – MOONPOOL_GATEWAY_TOKEN prüfen",
              "The gateway rejected the token – check MOONPOOL_GATEWAY_TOKEN",
            ).message,
          },
        });
        return;
      }
      res.writeHead(up.statusCode ?? 502, up.statusMessage, downstreamResponseHeaders(up, this.gateway));
      up.pipe(res);
      up.once("error", () => res.destroy());
      up.once("close", () => {
        if (!up.complete) res.destroy();
      });
    });
    upstream.once("error", (e) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      this.gateway.invalidate();
      this.log.warn("gateway request failed", { request_id: requestId, error: e.message });
      res.setHeader("connection", "close");
      const err = httpError(
        req,
        502,
        "gateway_unreachable",
        "Der MoonPool-Gateway ist nicht erreichbar",
        "The MoonPool gateway is not reachable",
      );
      sendJson(res, 502, { error: { code: err.code, message: err.message } });
    });
    res.once("close", () => {
      if (!res.writableFinished) upstream.destroy();
    });

    let received = 0;
    req.on("data", (chunk: Buffer) => {
      received += chunk.length;
      if (received > this.maxUpload) {
        upstream.destroy(new Error("upload too large"));
        req.destroy();
      }
    });
    req.pipe(upstream);
  }

  /** `/ws`: connects upstream first, so a dead gateway is an HTTP 502 for the browser's upgrade. */
  webSocket(req: http.IncomingMessage, socket: Duplex, head: Buffer, sessionHash: string, onActivity: () => void): void {
    const headers: Record<string, string> = { "x-moonpool-client": "web" };
    for (const name of ["accept-language", "user-agent"]) {
      const value = req.headers[name];
      if (typeof value === "string") headers[name] = value;
    }
    const upstream = new WebSocket(this.gateway.wsUrl(req.url ?? "/ws"), this.gateway.wsProtocols, {
      headers,
      perMessageDeflate: false,
      autoPong: false,
      handshakeTimeout: WS_HANDSHAKE_TIMEOUT_MS,
      maxPayload: WS_MAX_PAYLOAD,
    });
    this.upstreams.add(upstream);
    let opened = false;
    const abandon = (): void => {
      if (!opened) upstream.terminate();
    };
    socket.once("close", abandon);
    socket.on("error", () => socket.destroy());

    upstream.once("unexpected-response", (_request, response) => {
      response.resume();
      if (response.statusCode === 401) this.log.error("gateway rejected MOONPOOL_GATEWAY_TOKEN (websocket)");
      else this.log.warn("gateway websocket refused", { status: response.statusCode });
      rejectUpgrade(socket, 502, "Bad Gateway");
      upstream.terminate();
    });
    upstream.on("error", (e) => {
      if (opened) return;
      this.gateway.invalidate();
      this.log.warn("gateway websocket failed", { error: e.message });
      rejectUpgrade(socket, 502, "Bad Gateway");
    });
    upstream.once("close", () => this.upstreams.delete(upstream));
    upstream.once("open", () => {
      opened = true;
      // Hold upstream messages until the browser side is attached (pair resumes).
      upstream.pause();
      socket.off("close", abandon);
      if (socket.destroyed) {
        upstream.terminate();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (client) => this.pair(client, upstream, sessionHash, onActivity));
    });
  }

  private pair(client: WebSocket, upstream: WebSocket, sessionHash: string, onActivity: () => void): void {
    let set = this.bySession.get(sessionHash);
    if (!set) {
      set = new Set();
      this.bySession.set(sessionHash, set);
    }
    set.add(client);
    this.log.debug("websocket open", { websockets: this.webSockets });

    const forward = (dest: WebSocket, src: WebSocket, data: RawData, isBinary: boolean): void => {
      if (dest.readyState !== WebSocket.OPEN) return;
      if (dest.bufferedAmount > WS_HARD_LIMIT) {
        this.log.warn("websocket peer too slow – closing", { buffered: dest.bufferedAmount });
        dest.close(1013, "too slow");
        src.close(1013, "too slow");
        return;
      }
      dest.send(data, { binary: isBinary }, () => {
        if (src.isPaused && dest.bufferedAmount < WS_LOW_WATER) src.resume();
      });
      if (dest.bufferedAmount > WS_HIGH_WATER && !src.isPaused) src.pause();
    };
    const close = (ws: WebSocket, code: number, reason: Buffer): void => {
      if (ws.readyState === WebSocket.OPEN) ws.close(code, reason);
      else if (ws.readyState === WebSocket.CONNECTING) ws.terminate();
    };

    upstream.on("message", (data, isBinary) => {
      if (isFilteredMessage(data, isBinary)) return;
      forward(client, upstream, data, isBinary);
    });
    client.on("message", (data, isBinary) => {
      onActivity();
      forward(upstream, client, data, isBinary);
    });
    upstream.on("ping", (data) => client.readyState === WebSocket.OPEN && client.ping(data));
    upstream.on("pong", (data) => client.readyState === WebSocket.OPEN && client.pong(data));
    client.on("ping", (data) => upstream.readyState === WebSocket.OPEN && upstream.ping(data));
    client.on("pong", (data) => upstream.readyState === WebSocket.OPEN && upstream.pong(data));
    upstream.on("close", (code, reason) => close(client, mapCloseCode(code, "upstream"), reason));
    client.on("close", (code, reason) => {
      close(upstream, mapCloseCode(code, "client"), reason);
      set.delete(client);
      if (set.size === 0 && this.bySession.get(sessionHash) === set) this.bySession.delete(sessionHash);
      this.log.debug("websocket closed", { code, websockets: this.webSockets });
    });
    upstream.on("error", (e) => {
      this.log.debug("gateway websocket error", { error: e.message });
      client.terminate();
    });
    client.on("error", (e) => {
      this.log.debug("browser websocket error", { error: e.message });
      upstream.terminate();
    });
    upstream.resume();
  }

  /** Closes the WebSockets of a session that ended (logout, expiry). */
  closeSession(sessionHash: string): void {
    for (const client of this.bySession.get(sessionHash) ?? []) client.close(1008, "session ended");
  }

  /** Upgrade below `/web/*` (PI WEB): a byte tunnel after the gateway answered 101, no message inspection. */
  tunnel(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on("error", () => socket.destroy());
    const upstream = this.gateway.request(req.url ?? "/", {
      method: req.method,
      headers: upstreamRequestHeaders(req, this.gateway, true),
      agent: false,
    });
    upstream.setTimeout(WS_HANDSHAKE_TIMEOUT_MS, () => upstream.destroy(new Error("handshake timeout")));
    upstream.once("upgrade", (res, upSocket, upHead) => {
      upstream.setTimeout(0);
      const lines = [`HTTP/1.1 ${res.statusCode ?? 101} ${res.statusMessage ?? "Switching Protocols"}`];
      for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) {
        const name = res.rawHeaders[i] ?? "";
        if (name.toLowerCase() === "set-cookie") continue;
        lines.push(`${name}: ${res.rawHeaders[i + 1] ?? ""}`);
      }
      if (socket.destroyed) {
        upSocket.destroy();
        return;
      }
      this.tunnels.add(upSocket);
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (upHead.length) socket.write(upHead);
      if (head.length) upSocket.write(head);
      upSocket.pipe(socket);
      socket.pipe(upSocket);
      upSocket.on("error", () => socket.destroy());
      upSocket.once("close", () => {
        this.tunnels.delete(upSocket);
        socket.destroy();
      });
      socket.once("close", () => upSocket.destroy());
    });
    upstream.once("response", (res) => {
      res.resume();
      rejectUpgrade(socket, res.statusCode ?? 502, res.statusMessage ?? "Bad Gateway");
    });
    upstream.once("error", () => rejectUpgrade(socket, 502, "Bad Gateway"));
    socket.once("close", () => upstream.destroy());
    upstream.end();
  }

  close(): void {
    for (const set of this.bySession.values()) for (const client of set) client.close(1001, "server shutting down");
    for (const ws of this.upstreams) ws.close(1001, "server shutting down");
    for (const s of this.tunnels) s.destroy();
    this.tunnels.clear();
  }
}
