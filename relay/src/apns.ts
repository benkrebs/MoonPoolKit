// Token-based APNs provider over HTTP/2: ES256 provider token (cached), one reused session per environment.

import crypto from "node:crypto";
import http2 from "node:http2";
import type { ApnsEnvironment, ApnsKey, PushType } from "./config.ts";

export const APNS_ORIGINS: Record<ApnsEnvironment, string> = {
  production: "https://api.push.apple.com",
  sandbox: "https://api.sandbox.push.apple.com",
};

/** Apple wants provider tokens refreshed after 20–60 minutes (and not more often than every 20). */
export const JWT_TTL_MS = 50 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

export type ApnsPriority = 1 | 5 | 10;

export interface ApnsRequest {
  topic: string;
  pushType: PushType;
  priority: ApnsPriority;
  /** Epoch seconds after which APNs drops an undelivered push (0 = try once). */
  expiration?: number;
  collapseId?: string;
  /** Serialized JSON payload. */
  body: string;
}

export interface ApnsResult {
  status: number;
  apnsId?: string;
  reason?: string;
}

export interface ApnsSender {
  send(environment: ApnsEnvironment, deviceToken: string, request: ApnsRequest): Promise<ApnsResult>;
  close(): void;
}

function reasonOf(body: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== "object") return undefined;
    const reason: unknown = Reflect.get(parsed, "reason");
    return typeof reason === "string" ? reason : undefined;
  } catch {
    // 200 responses have no body.
    return undefined;
  }
}

export class ApnsClient implements ApnsSender {
  private readonly key: ApnsKey;
  private readonly origins: Record<ApnsEnvironment, string>;
  private readonly now: () => number;
  private readonly sessions = new Map<ApnsEnvironment, http2.ClientHttp2Session>();
  private readonly active = new Map<http2.ClientHttp2Session, number>();
  private jwt: { token: string; at: number } | null = null;

  constructor(key: ApnsKey, origins: Record<ApnsEnvironment, string> = APNS_ORIGINS, now: () => number = Date.now) {
    this.key = key;
    this.origins = origins;
    this.now = now;
  }

  /** ES256 provider token, cached for JWT_TTL_MS. */
  token(): string {
    const now = this.now();
    if (this.jwt && now - this.jwt.at < JWT_TTL_MS) return this.jwt.token;
    const b64 = (o: object): string => Buffer.from(JSON.stringify(o)).toString("base64url");
    const data = `${b64({ alg: "ES256", kid: this.key.keyId })}.${b64({ iss: this.key.teamId, iat: Math.floor(now / 1000) })}`;
    const signature = crypto.sign("sha256", Buffer.from(data), { key: this.key.key, dsaEncoding: "ieee-p1363" });
    this.jwt = { token: `${data}.${signature.toString("base64url")}`, at: now };
    return this.jwt.token;
  }

  async send(environment: ApnsEnvironment, deviceToken: string, request: ApnsRequest): Promise<ApnsResult> {
    const session = this.session(environment);
    const headers: http2.OutgoingHttpHeaders = {
      ":method": "POST",
      ":path": `/3/device/${deviceToken}`,
      authorization: `bearer ${this.token()}`,
      "apns-topic": request.topic,
      "apns-push-type": request.pushType,
      "apns-priority": String(request.priority),
      "content-type": "application/json",
    };
    if (request.expiration !== undefined) headers["apns-expiration"] = String(request.expiration);
    if (request.collapseId !== undefined) headers["apns-collapse-id"] = request.collapseId;
    const { promise, resolve, reject } = Promise.withResolvers<ApnsResult>();
    const stream = session.request(headers);
    // Pending requests keep the process alive; idle connections must not.
    this.active.set(session, (this.active.get(session) ?? 0) + 1);
    session.ref();
    let timedOut = false;
    stream.setTimeout(REQUEST_TIMEOUT_MS, () => {
      timedOut = true;
      stream.close(http2.constants.NGHTTP2_CANCEL);
    });
    let status = 0;
    let apnsId: string | undefined;
    const chunks: Buffer[] = [];
    stream.on("response", (h) => {
      status = Number(h[":status"] ?? 0);
      const id = h["apns-id"];
      if (typeof id === "string") apnsId = id;
    });
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("error", reject);
    stream.once("close", () => {
      const left = (this.active.get(session) ?? 1) - 1;
      this.active.set(session, left);
      if (left <= 0 && !session.destroyed) session.unref();
      if (!status) {
        reject(new Error(timedOut ? "APNs request timed out" : "APNs request failed without a response"));
        return;
      }
      const reason = reasonOf(Buffer.concat(chunks).toString("utf8"));
      // An expired/invalid provider token: mint a fresh one next time.
      if (reason === "ExpiredProviderToken" || reason === "InvalidProviderToken") this.jwt = null;
      resolve({ status, apnsId, reason });
    });
    stream.end(request.body);
    return promise;
  }

  close(): void {
    for (const session of this.sessions.values()) session.close();
    this.sessions.clear();
  }

  private session(environment: ApnsEnvironment): http2.ClientHttp2Session {
    const existing = this.sessions.get(environment);
    if (existing && !existing.closed && !existing.destroyed) return existing;
    const session = http2.connect(this.origins[environment]);
    const drop = (): void => {
      if (this.sessions.get(environment) === session) this.sessions.delete(environment);
    };
    session.on("error", drop);
    session.on("goaway", drop);
    session.on("close", () => {
      drop();
      this.active.delete(session);
    });
    session.unref();
    this.sessions.set(environment, session);
    return session;
  }
}
