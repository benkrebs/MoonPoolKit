// Connection to the MoonPool gateway: keep-alive agents, small JSON calls (web-login endpoints) and the cached
// reachability probe behind /health.

import http from "node:http";
import https from "node:https";
import type { WebConfig } from "./config.ts";

const HEALTH_CACHE_MS = 10_000;
const HEALTH_TIMEOUT_MS = 5_000;
const JSON_TIMEOUT_MS = 15_000;
const MAX_JSON_RESPONSE = 256 * 1024;

export interface GatewayResponse {
  status: number;
  body: Record<string, unknown> | null;
}

export class GatewayUnreachable extends Error {
  constructor(cause: unknown) {
    super(`gateway unreachable: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "GatewayUnreachable";
  }
}

export class GatewayClient {
  readonly base: URL;
  /** Base path without trailing slash ("" for a plain origin). */
  readonly basePath: string;
  readonly agent: http.Agent;
  private readonly token: string;
  private probe: { up: boolean; at: number } | null = null;
  private probing: Promise<boolean> | null = null;
  private readonly now: () => number;

  constructor(config: Pick<WebConfig, "gatewayUrl" | "gatewayToken">, options: { now?: () => number } = {}) {
    this.base = config.gatewayUrl;
    this.basePath = this.base.pathname.replace(/\/+$/, "");
    this.token = config.gatewayToken;
    this.now = options.now ?? Date.now;
    const agentOptions = { keepAlive: true, keepAliveMsecs: 15_000, maxSockets: 256, maxFreeSockets: 32 };
    this.agent = this.base.protocol === "https:" ? new https.Agent(agentOptions) : new http.Agent(agentOptions);
  }

  get secure(): boolean {
    return this.base.protocol === "https:";
  }

  get authorization(): string {
    return `Bearer ${this.token}`;
  }

  /** WebSocket subprotocols the gateway authenticates with. */
  get wsProtocols(): string[] {
    return ["herdr-gateway", `bearer.${this.token}`];
  }

  /**
   * Upstream WebSocket URL for a raw request target. Callers reject dot segments first (routeTarget), so the URL
   * parser's normalization cannot change the path.
   */
  wsUrl(target: string): string {
    const scheme = this.secure ? "wss:" : "ws:";
    return `${scheme}//${this.base.host}${this.basePath}${target}`;
  }

  /** Request to the raw target (path + query kept byte for byte; no URL normalization); keep-alive agent unless overridden. */
  request(target: string, options: http.RequestOptions): http.ClientRequest {
    const lib = this.secure ? https : http;
    return lib.request({
      agent: this.agent,
      ...options,
      protocol: this.base.protocol,
      hostname: this.base.hostname.replace(/^\[(.*)\]$/, "$1"),
      port: this.base.port || (this.secure ? 443 : 80),
      path: `${this.basePath}${target}`,
    });
  }

  /** JSON call with the bearer token; throws GatewayUnreachable on network errors and timeouts. */
  json(method: string, target: string, body?: unknown, timeoutMs = JSON_TIMEOUT_MS): Promise<GatewayResponse> {
    const { promise, resolve, reject } = Promise.withResolvers<GatewayResponse>();
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = this.request(target, {
      method,
      headers: {
        accept: "application/json",
        authorization: this.authorization,
        "x-moonpool-client": "web",
        ...(data === undefined ? {} : { "content-type": "application/json", "content-length": String(Buffer.byteLength(data)) }),
      },
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`timeout after ${timeoutMs} ms`)));
    req.once("error", (e) => reject(new GatewayUnreachable(e)));
    req.once("response", (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size <= MAX_JSON_RESPONSE) chunks.push(chunk);
        else res.destroy(new Error("response too large"));
      });
      res.once("error", (e) => reject(new GatewayUnreachable(e)));
      res.once("end", () => {
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          parsed = null;
        }
        const isObject = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
        resolve({ status: res.statusCode ?? 502, body: isObject ? (parsed as Record<string, unknown>) : null });
      });
    });
    req.end(data);
    return promise;
  }

  /** Cached `GET /api/health`; concurrent callers share one probe. */
  async reachable(): Promise<boolean> {
    if (this.probe && this.now() - this.probe.at < HEALTH_CACHE_MS) return this.probe.up;
    if (this.probing) return this.probing;
    this.probing = this.json("GET", "/api/health", undefined, HEALTH_TIMEOUT_MS)
      .then(
        (r) => r.status === 200,
        () => false,
      )
      .then((up) => {
        this.probe = { up, at: this.now() };
        this.probing = null;
        return up;
      });
    return this.probing;
  }

  /** Last known state without probing (null = never probed). */
  get lastKnown(): boolean | null {
    return this.probe?.up ?? null;
  }

  /** Forget the cached probe (e.g. after a proxied request failed). */
  invalidate(): void {
    this.probe = null;
  }

  close(): void {
    this.agent.destroy();
  }
}

/** `error.code` of a gateway error body. */
export function errorCode(body: Record<string, unknown> | null): string | undefined {
  const error = body?.error;
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

export function errorField(body: Record<string, unknown> | null, field: string): unknown {
  const error = body?.error;
  return typeof error === "object" && error !== null && field in error ? (error as Record<string, unknown>)[field] : undefined;
}
