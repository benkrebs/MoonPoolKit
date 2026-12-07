// Login: user name + password (scrypt, from the environment), then the second factor – a 4-digit code the gateway
// shows as a popup in the MoonPool iOS app (`/api/web-login/*` on the gateway). Routes below `/auth/`.

import type http from "node:http";
import type { WebConfig } from "./config.ts";
import { errorCode, errorField, GatewayUnreachable, type GatewayClient, type GatewayResponse } from "./gateway.ts";
import {
  clientIp,
  httpError,
  isHttps,
  langOf,
  parseCookies,
  rateLimited,
  readJson,
  sendJson,
  serializeCookie,
} from "./http.ts";
import { fingerprint, type Logger } from "./log.ts";
import { Semaphore, verifyCredentials } from "./password.ts";
import { FailureLockout, RateLimiter, type RateDecision } from "./ratelimit.ts";
import type { PendingChallenge, Session, SessionStore } from "./sessions.ts";

export const SESSION_COOKIE = "moonpool_session";
const MAX_AUTH_BODY = 4096;
const MAX_FIELD = 1024;
/** Resends per pre-auth session and the minimum gap between challenges. */
const MAX_RESENDS = 3;
const RESEND_GAP_MS = 15_000;

export interface AuthLimits {
  /** Login requests per IP and minute (token bucket, also the burst). */
  loginPerIpPerMin: number;
  /** Second-factor submissions per IP and minute. */
  codePerIpPerMin: number;
  /** Consecutive failures per IP before the exponential lockout starts. */
  ipFreeFailures: number;
  ipBaseLockMs: number;
  ipMaxLockMs: number;
  /** Consecutive failures per user name before its lockout starts. */
  userFreeFailures: number;
  userBaseLockMs: number;
  userMaxLockMs: number;
}

export const DEFAULT_AUTH_LIMITS: AuthLimits = {
  loginPerIpPerMin: 10,
  codePerIpPerMin: 20,
  ipFreeFailures: 5,
  ipBaseLockMs: 30_000,
  ipMaxLockMs: 60 * 60_000,
  userFreeFailures: 10,
  userBaseLockMs: 60_000,
  userMaxLockMs: 15 * 60_000,
};

export interface AuthOptions {
  config: WebConfig;
  sessions: SessionStore;
  gateway: GatewayClient;
  log: Logger;
  limits?: Partial<AuthLimits>;
  now?: () => number;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length <= MAX_FIELD ? value : null;
}

function clip(value: string | undefined, max = 200): string | undefined {
  return value === undefined ? undefined : value.slice(0, max);
}

export class Auth {
  private readonly config: WebConfig;
  private readonly sessions: SessionStore;
  private readonly gateway: GatewayClient;
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly loginIp: RateLimiter;
  private readonly codeIp: RateLimiter;
  private readonly ipFailures: FailureLockout;
  private readonly userFailures: FailureLockout;
  /** At most 2 scrypt derivations at a time, 8 waiting; more concurrent logins get 429. */
  private readonly scrypt = new Semaphore(2, 8);

  constructor(options: AuthOptions) {
    const limits = { ...DEFAULT_AUTH_LIMITS, ...options.limits };
    this.config = options.config;
    this.sessions = options.sessions;
    this.gateway = options.gateway;
    this.log = options.log;
    this.now = options.now ?? Date.now;
    const clock = { now: this.now };
    this.loginIp = new RateLimiter(limits.loginPerIpPerMin, clock);
    this.codeIp = new RateLimiter(limits.codePerIpPerMin, clock);
    const forgetMs = 24 * 60 * 60_000;
    this.ipFailures = new FailureLockout(
      { freeFailures: limits.ipFreeFailures, baseMs: limits.ipBaseLockMs, maxMs: limits.ipMaxLockMs, forgetMs },
      clock,
    );
    this.userFailures = new FailureLockout(
      { freeFailures: limits.userFreeFailures, baseMs: limits.userBaseLockMs, maxMs: limits.userMaxLockMs, forgetMs },
      { ...clock, maxKeys: 10_000 },
    );
  }

  /** The session behind the request's cookie (any stage), or null. */
  session(req: http.IncomingMessage): Session | null {
    return this.sessions.get(parseCookies(req.headers.cookie).get(SESSION_COOKIE));
  }

  /** Authenticated session (activity refreshes the idle timer), or null. */
  authenticated(req: http.IncomingMessage): Session | null {
    const session = this.session(req);
    if (!session || session.stage !== "ok") return null;
    this.sessions.touch(session);
    return session;
  }

  private secure(req: http.IncomingMessage): boolean {
    if (this.config.cookieSecure === "true") return true;
    if (this.config.cookieSecure === "false") return false;
    return isHttps(req, this.config.trustedProxies);
  }

  private cookie(req: http.IncomingMessage, id: string, session: Session): string {
    // Idle expiry is enforced server-side; the cookie lives until the absolute end.
    return serializeCookie(SESSION_COOKIE, id, { maxAgeSeconds: (session.expiresAt - this.now()) / 1000, secure: this.secure(req) });
  }

  private clearCookie(req: http.IncomingMessage): string {
    return serializeCookie(SESSION_COOKIE, "", { maxAgeSeconds: 0, secure: this.secure(req) });
  }

  private secondFactor(session: Session): Record<string, unknown> | undefined {
    const p = session.pending;
    return p ? { expires_at: p.expiresAt, push_devices: p.pushDevices, app_clients: p.appClients } : undefined;
  }

  /** Handles `/auth/*`; false when the path is not an auth route. */
  async handle(req: http.IncomingMessage, res: http.ServerResponse, path: string): Promise<boolean> {
    const routes: Record<string, { method: string; run: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> }> = {
      "/auth/state": { method: "GET", run: (q, s) => this.state(q, s) },
      "/auth/login": { method: "POST", run: (q, s) => this.login(q, s) },
      "/auth/second-factor": { method: "POST", run: (q, s) => this.verify(q, s) },
      "/auth/resend": { method: "POST", run: (q, s) => this.resend(q, s) },
      "/auth/logout": { method: "POST", run: (q, s) => this.logout(q, s) },
    };
    const route = routes[path];
    if (!route) return false;
    const method = req.method === "HEAD" ? "GET" : req.method;
    if (method !== route.method) {
      throw httpError(req, 405, "method_not_allowed", `Nur ${route.method} erlaubt`, `use ${route.method}`, {}, { allow: route.method });
    }
    await route.run(req, res);
    return true;
  }

  private async state(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const session = this.session(req);
    if (!session) {
      sendJson(res, 200, { stage: "login", lang_hint: langOf(req) });
      return;
    }
    if (session.stage === "ok") {
      this.sessions.touch(session);
      sendJson(res, 200, { stage: "ok", user: session.user, lang_hint: langOf(req) });
      return;
    }
    sendJson(res, 200, { stage: "second_factor", user: session.user, second_factor: this.secondFactor(session), lang_hint: langOf(req) });
  }

  private limited(req: http.IncomingMessage, decision: RateDecision): void {
    if (!decision.ok) throw rateLimited(req, decision.retryAfterSeconds);
  }

  private async login(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const ip = clientIp(req, this.config.trustedProxies);
    this.limited(req, this.loginIp.take(ip));
    this.limited(req, this.ipFailures.check(ip));
    const body = await readJson(req, MAX_AUTH_BODY);
    const username = str(body.username)?.trim();
    const password = str(body.password);
    if (!username || password === null || password === "") {
      throw httpError(req, 400, "invalid_request", "Benutzername und Passwort angeben", "username and password are required");
    }
    const userKey = username.toLowerCase().slice(0, 64);
    this.limited(req, this.userFailures.check(userKey));

    const ok = await this.scrypt.run(() => verifyCredentials(this.config.user, this.config.passwordHash, username, password));
    if (ok === null) throw rateLimited(req, 1);
    if (!ok) {
      const ipLock = this.ipFailures.fail(ip);
      const userLock = this.userFailures.fail(userKey);
      this.log.warn("login failed", {
        ip: this.log.ip(ip),
        ip_failures: this.ipFailures.failures(ip),
        user_failures: this.userFailures.failures(userKey),
        lock_s: Math.round(Math.max(ipLock, userLock) / 1000),
      });
      throw httpError(req, 401, "invalid_credentials", "Benutzername oder Passwort falsch", "invalid user name or password");
    }
    this.ipFailures.reset(ip);
    this.userFailures.reset(userKey);

    // A fresh login replaces whatever session the browser had.
    const previous = this.session(req);
    if (previous) await this.end(previous);

    if (this.config.secondFactor === "off") {
      const { id, session } = this.sessions.createAuthenticated(this.config.user);
      this.log.warn("login without second factor (MOONPOOL_WEB_2FA=off)", { ip: this.log.ip(ip), session: fingerprint(session.hash) });
      sendJson(res, 200, { stage: "ok", user: session.user }, { "set-cookie": this.cookie(req, id, session) });
      return;
    }

    const pending = await this.challenge(req, ip, 0);
    const { id, session } = this.sessions.createPending(this.config.user, pending);
    this.log.info("password ok, second factor pending", {
      ip: this.log.ip(ip),
      session: fingerprint(session.hash),
      push_devices: pending.pushDevices,
      app_clients: pending.appClients,
    });
    sendJson(
      res,
      200,
      { stage: "second_factor", user: session.user, second_factor: this.secondFactor(session) },
      { "set-cookie": this.cookie(req, id, session) },
    );
  }

  /** Maps a failed gateway call onto our error responses. */
  private gatewayFailure(req: http.IncomingMessage, e: unknown): never {
    if (e instanceof GatewayUnreachable) {
      this.gateway.invalidate();
      this.log.error("gateway unreachable", { error: e.message });
      throw httpError(
        req,
        502,
        "gateway_unreachable",
        "Der MoonPool-Gateway ist nicht erreichbar – läuft der Mac und ist er im Netz?",
        "The MoonPool gateway is not reachable – is the Mac running and online?",
      );
    }
    throw e;
  }

  /** Errors of the gateway that are not specific to one endpoint. */
  private unexpected(req: http.IncomingMessage, endpoint: string, r: GatewayResponse): never {
    const code = errorCode(r.body);
    if (r.status === 401 && code === "unauthorized") {
      this.log.error("gateway rejected MOONPOOL_GATEWAY_TOKEN", { endpoint });
      throw httpError(
        req,
        502,
        "gateway_auth_failed",
        "Der Gateway lehnt das Token ab – MOONPOOL_GATEWAY_TOKEN prüfen",
        "The gateway rejected the token – check MOONPOOL_GATEWAY_TOKEN",
      );
    }
    if (r.status === 404) {
      this.log.error("gateway has no web login (feature web-login missing or gateway too old)", { endpoint });
      throw httpError(
        req,
        502,
        "web_login_unavailable",
        "Der Gateway unterstützt die Web-Anmeldung nicht – bitte MoonPool Gateway aktualisieren",
        "The gateway does not support web sign-in – please update MoonPool Gateway",
      );
    }
    this.log.error("unexpected gateway response", { endpoint, status: r.status, code });
    throw httpError(req, 502, "gateway_error", `Unerwartete Antwort des Gateways (${r.status})`, `unexpected gateway response (${r.status})`);
  }

  private async challenge(req: http.IncomingMessage, ip: string, resends: number): Promise<PendingChallenge> {
    const ua = req.headers["user-agent"];
    let r: GatewayResponse;
    try {
      r = await this.gateway.json("POST", "/api/web-login/challenge", { client: { ip: clip(ip), user_agent: clip(ua) } });
    } catch (e) {
      this.gatewayFailure(req, e);
    }
    if (r.status === 429) {
      const retry = Number(errorField(r.body, "retry_after_s"));
      throw rateLimited(req, Number.isFinite(retry) && retry > 0 ? Math.ceil(retry) : 60);
    }
    const b = r.body;
    if (r.status !== 200 || !b || typeof b.id !== "string" || typeof b.expires_at !== "number") this.unexpected(req, "challenge", r);
    return {
      id: b.id as string,
      expiresAt: b.expires_at as number,
      pushDevices: typeof b.push_devices === "number" ? b.push_devices : 0,
      appClients: typeof b.app_clients === "number" ? b.app_clients : 0,
      resends,
      lastChallengeAt: this.now(),
    };
  }

  private pendingSession(req: http.IncomingMessage): Session & { pending: PendingChallenge } {
    const session = this.session(req);
    if (!session || session.stage !== "second_factor" || !session.pending) {
      throw httpError(
        req,
        410,
        "challenge_gone",
        "Die Anmeldung ist abgelaufen – bitte erneut anmelden",
        "The sign-in expired – please sign in again",
        {},
        session ? {} : { "set-cookie": this.clearCookie(req) },
      );
    }
    return session as Session & { pending: PendingChallenge };
  }

  private async verify(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const ip = clientIp(req, this.config.trustedProxies);
    this.limited(req, this.codeIp.take(ip));
    const body = await readJson(req, MAX_AUTH_BODY);
    const session = this.pendingSession(req);
    const code = str(body.code)?.trim() ?? (typeof body.code === "number" ? String(body.code).padStart(4, "0") : "");
    if (!/^\d{4}$/.test(code)) {
      throw httpError(req, 400, "invalid_request", "Bitte den 4-stelligen Code eingeben", "please enter the 4-digit code");
    }
    let r: GatewayResponse;
    try {
      r = await this.gateway.json("POST", "/api/web-login/verify", { id: session.pending.id, code });
    } catch (e) {
      this.gatewayFailure(req, e);
    }
    const gwCode = errorCode(r.body);
    if (r.status === 200 && r.body?.ok === true) {
      const { id, session: fresh } = this.sessions.promote(session);
      this.log.info("login complete", { ip: this.log.ip(ip), session: fingerprint(fresh.hash) });
      sendJson(res, 200, { stage: "ok", user: fresh.user }, { "set-cookie": this.cookie(req, id, fresh) });
      return;
    }
    if (r.status === 401 && gwCode === "code_invalid") {
      const left = Number(errorField(r.body, "attempts_left"));
      const attemptsLeft = Number.isFinite(left) ? Math.max(0, left) : 0;
      this.log.warn("second factor: wrong code", { ip: this.log.ip(ip), attempts_left: attemptsLeft });
      if (attemptsLeft === 0) this.sessions.destroy(session);
      throw httpError(
        req,
        401,
        "code_invalid",
        "Der Code ist falsch",
        "The code is wrong",
        { attempts_left: attemptsLeft },
        attemptsLeft === 0 ? { "set-cookie": this.clearCookie(req) } : {},
      );
    }
    if (r.status === 410) {
      this.sessions.destroy(session);
      const cleared = { "set-cookie": this.clearCookie(req) };
      if (gwCode === "challenge_denied") {
        this.log.warn("second factor denied in the app", { ip: this.log.ip(ip) });
        throw httpError(
          req,
          410,
          "challenge_denied",
          "Die Anmeldung wurde in der MoonPool-App abgelehnt",
          "The sign-in was denied in the MoonPool app",
          {},
          cleared,
        );
      }
      throw httpError(req, 410, "challenge_gone", "Der Code ist abgelaufen – bitte erneut anmelden", "The code expired – please sign in again", {}, cleared);
    }
    this.unexpected(req, "verify", r);
  }

  private async resend(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const ip = clientIp(req, this.config.trustedProxies);
    const session = this.pendingSession(req);
    const pending = session.pending;
    if (pending.resends >= MAX_RESENDS) {
      throw httpError(
        req,
        429,
        "rate_limited",
        "Keine weiteren Codes – bitte neu anmelden",
        "No more codes – please sign in again",
        { retry_after_s: Math.max(1, Math.ceil((session.expiresAt - this.now()) / 1000)) },
      );
    }
    const wait = pending.lastChallengeAt + RESEND_GAP_MS - this.now();
    if (wait > 0) throw rateLimited(req, Math.ceil(wait / 1000));
    // The old challenge is no longer needed; best effort.
    this.cancel(pending.id);
    session.pending = await this.challenge(req, ip, pending.resends + 1);
    this.log.info("second factor resent", { ip: this.log.ip(ip), session: fingerprint(session.hash), resends: session.pending.resends });
    sendJson(res, 200, { stage: "second_factor", user: session.user, second_factor: this.secondFactor(session) });
  }

  private cancel(challengeId: string): void {
    this.gateway.json("DELETE", `/api/web-login/challenge?id=${encodeURIComponent(challengeId)}`).catch(() => {});
  }

  /** Ends a session; a pending challenge is cancelled on the gateway. */
  private async end(session: Session): Promise<void> {
    if (session.pending) this.cancel(session.pending.id);
    this.sessions.destroy(session);
  }

  private async logout(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const session = this.session(req);
    if (session) {
      await this.end(session);
      this.log.info("logout", { session: fingerprint(session.hash) });
    }
    sendJson(res, 200, { ok: true }, { "set-cookie": this.clearCookie(req) });
  }
}
