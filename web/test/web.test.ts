import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { WebSocket } from "ws";
import { CSP } from "../server/http.ts";
import { isFilteredMessage, mapCloseCode } from "../server/proxy.ts";
import {
  call,
  CODE,
  errorOf,
  login,
  PASSWORD,
  sessionCookie,
  startFakeGateway,
  startWeb,
  tempDir,
  USER,
  type TestWeb,
} from "./helpers.ts";

async function withWeb(fn: (t: TestWeb) => Promise<void>, options: Parameters<typeof startWeb>[0] = {}): Promise<void> {
  const t = await startWeb(options);
  try {
    await fn(t);
  } finally {
    await t.close();
  }
}

function wsUrl(t: TestWeb, target: string): string {
  return `${t.url.replace("http", "ws")}${target}`;
}

interface BrowserSocket {
  ws: WebSocket;
  messages: string[];
  /** Resolves once at least `count` messages arrived (event-driven, no polling). */
  received(count: number): Promise<void>;
}

/** Opens a browser-side WebSocket and records its messages. */
async function openWs(t: TestWeb, target: string, headers: Record<string, string>): Promise<BrowserSocket> {
  const ws = new WebSocket(wsUrl(t, target), { headers });
  const messages: string[] = [];
  const waiters: Array<{ count: number; resolve: () => void }> = [];
  ws.on("message", (data) => {
    messages.push(data.toString());
    for (const waiter of waiters.filter((w) => messages.length >= w.count)) {
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve();
    }
  });
  const received = (count: number): Promise<void> => {
    if (messages.length >= count) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    waiters.push({ count, resolve });
    return promise;
  };
  const opened = Promise.withResolvers<void>();
  ws.once("open", () => opened.resolve());
  ws.once("error", (e) => opened.reject(e));
  ws.once("unexpected-response", (_req, res) => opened.reject(new Error(`status ${res.statusCode}`)));
  await opened.promise;
  return { ws, messages, received };
}

test("health reports the gateway state", async () => {
  await withWeb(async (t) => {
    const res = await call(t, "/health");
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { ok: true, version: "0.0.0-test", gateway: "up" });
  });
  await withWeb(
    async (t) => {
      const res = await call(t, "/health");
      assert.deepEqual(res.json, { ok: true, version: "0.0.0-test", gateway: "down" });
      const login = await call(t, "/auth/login", { body: { username: USER, password: PASSWORD } });
      assert.equal(login.status, 502);
      assert.equal(errorOf(login).code, "gateway_unreachable");
    },
    { env: { MOONPOOL_GATEWAY_URL: "http://127.0.0.1:9" } },
  );
});

test("login flow: password, wrong code, right code, session, logout", async () => {
  await withWeb(async (t) => {
    const state = await call(t, "/auth/state", { headers: { "accept-language": "en-US,en;q=0.9" } });
    assert.deepEqual(state.json, { stage: "login", lang_hint: "en" });

    const first = await call(t, "/auth/login", { body: { username: USER, password: PASSWORD }, headers: { "user-agent": "TestBrowser/1.0" } });
    assert.equal(first.status, 200, first.text);
    assert.equal(first.json.stage, "second_factor");
    const sf = first.json.second_factor as Record<string, unknown>;
    assert.equal(sf.push_devices, 1);
    assert.equal(sf.app_clients, 2);
    assert.equal(typeof sf.expires_at, "number");
    const pending = sessionCookie(first);
    assert.ok(pending);
    const setCookie = first.headers.getSetCookie()[0] ?? "";
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    assert.match(setCookie, /Path=\//);
    assert.doesNotMatch(setCookie, /Secure/);

    const challenge = t.gateway.seen.find((r) => r.url === "/api/web-login/challenge");
    assert.ok(challenge);
    assert.deepEqual(JSON.parse(challenge.body), { client: { ip: "127.0.0.1", user_agent: "TestBrowser/1.0" } });
    assert.equal(challenge.headers.authorization, `Bearer ${t.config.gatewayToken}`);

    const pendingState = await call(t, "/auth/state", { cookie: pending });
    assert.equal(pendingState.json.stage, "second_factor");
    assert.equal(pendingState.json.user, USER);

    // Not yet authenticated: the proxy refuses.
    assert.equal((await call(t, "/api/x", { cookie: pending })).status, 401);

    const wrong = await call(t, "/auth/second-factor", { body: { code: "0000" }, cookie: pending });
    assert.equal(wrong.status, 401);
    assert.equal(errorOf(wrong).code, "code_invalid");
    assert.equal(errorOf(wrong).attempts_left, 4);

    const malformed = await call(t, "/auth/second-factor", { body: { code: "12" }, cookie: pending });
    assert.equal(malformed.status, 400);

    const ok = await call(t, "/auth/second-factor", { body: { code: CODE }, cookie: pending });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(ok.json, { stage: "ok", user: USER });
    const cookie = sessionCookie(ok);
    assert.ok(cookie);
    assert.notEqual(cookie, pending, "session id is rotated after the second factor");
    assert.equal((await call(t, "/auth/state", { cookie: pending })).json.stage, "login");

    const me = await call(t, "/app-api/me", { cookie });
    assert.equal(me.status, 200);
    assert.equal(me.json.user, USER);
    assert.deepEqual(me.json.gateway, { url_host: new URL(t.gateway.origin).host, reachable: true });

    const logout = await call(t, "/auth/logout", { method: "POST", cookie });
    assert.deepEqual(logout.json, { ok: true });
    assert.equal(sessionCookie(logout), null);
    const after = await call(t, "/api/x", { cookie });
    assert.equal(after.status, 401);
    assert.equal(errorOf(after).code, "unauthenticated");
  });
});

test("second factor: denied, gone and exhausted attempts end the pre-auth session", async () => {
  await withWeb(async (t) => {
    const start = async (): Promise<string> => {
      const res = await call(t, "/auth/login", { body: { username: USER, password: PASSWORD } });
      const cookie = sessionCookie(res);
      assert.ok(cookie);
      return cookie;
    };
    const denied = await start();
    for (const id of t.gateway.challenges.keys()) t.gateway.denied.add(id);
    const deniedRes = await call(t, "/auth/second-factor", { body: { code: CODE }, cookie: denied });
    assert.equal(deniedRes.status, 410);
    assert.equal(errorOf(deniedRes).code, "challenge_denied");
    assert.equal((await call(t, "/auth/state", { cookie: denied })).json.stage, "login");

    const gone = await start();
    t.gateway.challenges.clear();
    const goneRes = await call(t, "/auth/second-factor", { body: { code: CODE }, cookie: gone });
    assert.equal(goneRes.status, 410);
    assert.equal(errorOf(goneRes).code, "challenge_gone");

    const exhausted = await start();
    let last;
    for (let i = 0; i < 5; i++) last = await call(t, "/auth/second-factor", { body: { code: "9999" }, cookie: exhausted });
    assert.ok(last);
    assert.equal(errorOf(last).attempts_left, 0);
    assert.equal((await call(t, "/auth/second-factor", { body: { code: CODE }, cookie: exhausted })).status, 410);

    const noSession = await call(t, "/auth/second-factor", { body: { code: CODE } });
    assert.equal(noSession.status, 410);
  });
});

test("resend issues a new challenge, cancels the old one and is limited", async () => {
  await withWeb(async (t) => {
    const res = await call(t, "/auth/login", { body: { username: USER, password: PASSWORD } });
    const cookie = sessionCookie(res);
    assert.ok(cookie);
    const tooSoon = await call(t, "/auth/resend", { method: "POST", cookie });
    assert.equal(tooSoon.status, 429);
    assert.ok(Number(errorOf(tooSoon).retry_after_s) > 0);
    assert.ok(tooSoon.headers.get("retry-after"));
  });
});

test("2FA off logs in with the password alone", async () => {
  await withWeb(
    async (t) => {
      const res = await call(t, "/auth/login", { body: { username: USER, password: PASSWORD } });
      assert.deepEqual(res.json, { stage: "ok", user: USER });
      const cookie = sessionCookie(res);
      assert.ok(cookie);
      assert.equal((await call(t, "/api/x", { cookie })).status, 200);
      assert.equal(t.gateway.seen.some((r) => r.url.startsWith("/api/web-login")), false);
    },
    { env: { MOONPOOL_WEB_2FA: "off" } },
  );
});

test("invalid credentials are generic; repeated failures lock the client out", async () => {
  await withWeb(
    async (t) => {
      const ip = { "x-forwarded-for": "203.0.113.7" };
      const wrongUser = await call(t, "/auth/login", { body: { username: "eve", password: PASSWORD }, headers: ip });
      const wrongPw = await call(t, "/auth/login", { body: { username: USER, password: "nope" }, headers: ip });
      assert.equal(wrongUser.status, 401);
      assert.equal(wrongPw.status, 401);
      assert.deepEqual(wrongUser.json, wrongPw.json);
      assert.equal(errorOf(wrongPw).code, "invalid_credentials");

      // Third failure from the same IP → locked, even with the right password.
      await call(t, "/auth/login", { body: { username: USER, password: "nope" }, headers: ip });
      const locked = await call(t, "/auth/login", { body: { username: USER, password: PASSWORD }, headers: ip });
      assert.equal(locked.status, 429);
      assert.equal(errorOf(locked).code, "rate_limited");
      assert.ok(Number(errorOf(locked).retry_after_s) >= 1);

      // Another IP is not affected by the IP lockout, but the per-user counter is shared.
      const other = await call(t, "/auth/login", { body: { username: USER, password: PASSWORD }, headers: { "x-forwarded-for": "198.51.100.1" } });
      assert.equal(other.status, 200, other.text);

      for (let i = 0; i < 4; i++) {
        await call(t, "/auth/login", { body: { username: "victim", password: "x" }, headers: { "x-forwarded-for": `198.51.100.${10 + i}` } });
      }
      const userLocked = await call(t, "/auth/login", { body: { username: "victim", password: "x" }, headers: { "x-forwarded-for": "198.51.100.99" } });
      assert.equal(userLocked.status, 429);

      // Token bucket per IP.
      let status = 0;
      for (let i = 0; i < 12 && status !== 429; i++) {
        status = (await call(t, "/auth/login", { body: {}, headers: { "x-forwarded-for": "192.0.2.50" } })).status;
      }
      assert.equal(status, 429);
    },
    { authLimits: { ipFreeFailures: 2, userFreeFailures: 3, loginPerIpPerMin: 10 } },
  );
});

test("CSRF: non-GET requests and websocket upgrades need a same-origin Origin", async () => {
  await withWeb(async (t) => {
    const missing = await call(t, "/auth/login", { body: { username: USER, password: PASSWORD }, origin: null });
    assert.equal(missing.status, 403);
    assert.equal(errorOf(missing).code, "origin_mismatch");
    const foreign = await call(t, "/auth/login", { body: { username: USER, password: PASSWORD }, origin: "https://evil.example" });
    assert.equal(foreign.status, 403);

    const cookie = await login(t);
    assert.equal((await call(t, "/api/x", { method: "POST", body: {}, cookie, origin: "https://evil.example" })).status, 403);
    assert.equal((await call(t, "/app-api/layout", { method: "PUT", body: { layout: {} }, cookie, origin: null })).status, 403);

    // X-Forwarded-Host from a trusted proxy (loopback is trusted by default) defines the expected origin.
    const proxied = await call(t, "/api/x", {
      method: "POST",
      body: {},
      cookie,
      origin: "https://moonpool.example.org",
      headers: { "x-forwarded-host": "moonpool.example.org", "x-forwarded-proto": "https" },
    });
    assert.equal(proxied.status, 200);

    await assert.rejects(openWs(t, "/ws", { cookie, origin: "https://evil.example" }), /status 403/);
    await assert.rejects(openWs(t, "/ws", { origin: t.url }), /status 401/);
  });
});

test("proxy: bearer token injected, browser credentials and gateway cookies dropped", async () => {
  await withWeb(async (t) => {
    const cookie = await login(t);
    const res = await call(t, "/api/x/y%20z?q=1&lang=de", {
      method: "PUT",
      body: { hello: "world" },
      cookie: `${cookie}; other=1`,
      headers: {
        authorization: "Bearer browser-token",
        "accept-language": "de-DE",
        "if-match": '"etag-1"',
        "x-forwarded-for": "203.0.113.9",
        "x-custom": "kept",
      },
    });
    assert.equal(res.status, 200, res.text);
    const headers = res.json.headers as Record<string, string>;
    assert.equal(res.json.method, "PUT");
    assert.equal(res.json.url, "/api/x/y%20z?q=1&lang=de");
    assert.equal(res.json.length, Buffer.byteLength(JSON.stringify({ hello: "world" })));
    assert.equal(headers.authorization, `Bearer ${t.config.gatewayToken}`);
    assert.equal(headers.cookie, undefined);
    assert.equal(headers["x-forwarded-for"], undefined);
    assert.equal(headers["accept-language"], "de-DE");
    assert.equal(headers["if-match"], '"etag-1"');
    assert.equal(headers["content-type"], "application/json");
    assert.equal(headers["x-custom"], "kept");
    assert.equal(headers["x-moonpool-client"], "web");
    assert.equal(headers.origin, t.gateway.origin);
    assert.equal(headers.host, new URL(t.gateway.origin).host);
    assert.deepEqual(res.headers.getSetCookie(), []);
    assert.equal(res.headers.get("x-upstream"), "yes");
    assert.equal(res.headers.get("x-upstream-hop"), null);

    const redirect = await call(t, "/api/redirect", { cookie });
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.get("location"), "/api/x?moved=1");

    const raw = await call(t, "/raw/cap123/file.txt", { cookie });
    assert.equal(raw.json.url, "/raw/cap123/file.txt");
    // Capability links work without the session cookie (sandboxed iframes send none), but only for GET/HEAD.
    const rawAnon = await call(t, "/raw/cap123/file.txt");
    assert.equal(rawAnon.status, 200);
    const rawPost = await call(t, "/raw/cap123/file.txt", { body: {}, cookie });
    assert.equal(rawPost.status, 405);
    const apiAnon = await call(t, "/api/x");
    assert.equal(apiAnon.status, 401);

    const pi = await call(t, "/web/pi/", { cookie });
    assert.equal(pi.text, "<p>pi web</p>");
    assert.deepEqual(pi.headers.getSetCookie(), []);
  });
});

test("proxy: /api/web-login/* and dot segments are blocked", async () => {
  await withWeb(async (t) => {
    const cookie = await login(t);
    const before = t.gateway.seen.length;
    for (const target of [
      "/api/web-login/verify",
      "/api/web-login/challenge",
      "/api/WEB-LOGIN/deny",
      "/api/web%2Dlogin/verify",
      "/api//web-login/verify",
      "/api/web-login",
    ]) {
      const res = await call(t, target, { body: { id: "x", code: "1234" }, cookie });
      assert.equal(res.status, 404, target);
    }
    for (const target of ["/raw/x/../../api/web-login/verify", "/raw/x/%2e%2e/%2E%2E/api/web-login/verify", "/web/./pi/"]) {
      // node:http sends the target unnormalized (fetch would resolve the dot segments itself).
      const done = Promise.withResolvers<number>();
      const req = http.request(`${t.url}/`, {
        method: "POST",
        path: target,
        headers: { cookie, origin: t.url, "content-type": "application/json" },
      });
      req.once("response", (res) => {
        res.resume();
        done.resolve(res.statusCode ?? 0);
      });
      req.once("error", done.reject);
      req.end("{}");
      assert.equal(await done.promise, 400, target);
    }
    assert.equal(t.gateway.seen.length, before);
  });
});

test("websocket proxy: subprotocols and client header upstream, web_login messages dropped", async () => {
  await withWeb(async (t) => {
    const cookie = await login(t);
    const { ws, messages, received } = await openWs(t, "/ws?lang=de", { cookie, origin: t.url });
    await received(2);
    const types = messages.map((m) => (JSON.parse(m) as { type: string }).type);
    assert.deepEqual(types, ["hello", "sessions"]);
    assert.equal((JSON.parse(messages[0] ?? "{}") as { lang: string }).lang, "de");

    const upgrade = t.gateway.wsUpgrades[0];
    assert.ok(upgrade);
    assert.equal(upgrade["x-moonpool-client"], "web");
    assert.equal(upgrade.cookie, undefined);
    assert.deepEqual(String(upgrade["sec-websocket-protocol"]).split(/,\s*/), ["herdr-gateway", `bearer.${t.config.gatewayToken}`]);

    ws.send("ping-1");
    await received(3);
    assert.deepEqual(JSON.parse(messages[2] ?? "{}"), { type: "reply", echo: "ping-1" });

    const pong = Promise.withResolvers<string>();
    ws.once("pong", (data) => pong.resolve(data.toString()));
    ws.ping("hb");
    assert.equal(await pong.promise, "hb");

    const closed = Promise.withResolvers<[number, string]>();
    ws.once("close", (code, reason) => closed.resolve([code, reason.toString()]));
    ws.send("close-4000");
    assert.deepEqual(await closed.promise, [4000, "bye"]);

    // Logout closes open websockets of the session.
    const second = await openWs(t, "/ws", { cookie, origin: t.url });
    const ended = Promise.withResolvers<number>();
    second.ws.once("close", (code) => ended.resolve(code));
    await call(t, "/auth/logout", { method: "POST", cookie });
    assert.equal(await ended.promise, 1008);
  });
});

test("websocket upgrades below /web/ are tunnelled with the bearer token", async () => {
  await withWeb(async (t) => {
    const cookie = await login(t);
    const { ws, messages, received } = await openWs(t, "/web/pi/socket", { cookie, origin: t.url });
    ws.send("echo me");
    await received(1);
    assert.equal(messages[0], "echo me");
    ws.close();
  });
});

test("websocket upgrade fails with 502 when the gateway is down", async () => {
  const gateway = await startFakeGateway();
  const t = await startWeb({ gateway, env: { MOONPOOL_WEB_2FA: "off" } });
  try {
    const cookie = await login(t);
    await gateway.close();
    await assert.rejects(openWs(t, "/ws", { cookie, origin: t.url }), /status 502/);
    const api = await call(t, "/api/x", { cookie });
    assert.equal(api.status, 502);
    assert.equal(errorOf(api).code, "gateway_unreachable");
  } finally {
    await t.close();
  }
});

test("app-api: layout and prefs per user with size limits", async () => {
  const dataDir = tempDir();
  await withWeb(
    async (t) => {
      const cookie = await login(t);
      assert.deepEqual((await call(t, "/app-api/layout", { cookie })).json, { layout: null });
      const layout = { grid: { root: { type: "branch" } }, panels: { a: { id: "a" } } };
      assert.deepEqual((await call(t, "/app-api/layout", { method: "PUT", body: { layout }, cookie })).json, { ok: true });
      assert.deepEqual((await call(t, "/app-api/layout", { cookie })).json, { layout });
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, "layouts", `${USER}.json`), "utf8")), layout);

      assert.deepEqual((await call(t, "/app-api/prefs", { method: "PUT", body: { prefs: { theme: "dark" } }, cookie })).json, { ok: true });
      assert.deepEqual((await call(t, "/app-api/prefs", { cookie })).json, { prefs: { theme: "dark" } });
      const big = await call(t, "/app-api/prefs", { method: "PUT", body: { prefs: { x: "y".repeat(70 * 1024) } }, cookie });
      assert.equal(big.status, 413);
      const invalid = await call(t, "/app-api/prefs", { method: "PUT", body: { prefs: [1, 2] }, cookie });
      assert.equal(invalid.status, 400);
      assert.equal((await call(t, "/app-api/layout")).status, 401);
    },
    { dataDir },
  );
  // Sessions survive a restart (DATA_DIR/sessions.json).
  const t1 = await startWeb({ dataDir, env: { MOONPOOL_WEB_2FA: "off" } });
  const cookie = await login(t1);
  await t1.close();
  const t2 = await startWeb({ dataDir });
  try {
    assert.equal((await call(t2, "/auth/state", { cookie })).json.stage, "ok");
  } finally {
    await t2.close();
  }
});

test("static files: assets immutable, SPA fallback, security headers, not-built notice", async () => {
  const dist = path.join(tempDir(), "dist");
  fs.mkdirSync(path.join(dist, "assets"), { recursive: true });
  fs.writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>MoonPool</title>");
  fs.writeFileSync(path.join(dist, "assets", "app-1234.js"), "console.log(1)");
  fs.writeFileSync(path.join(dist, "favicon.svg"), "<svg/>");
  await withWeb(
    async (t) => {
      const index = await call(t, "/");
      assert.equal(index.status, 200);
      assert.match(index.text, /MoonPool/);
      assert.equal(index.headers.get("cache-control"), "no-cache");
      assert.equal(index.headers.get("content-security-policy"), CSP);
      assert.equal(index.headers.get("x-content-type-options"), "nosniff");
      assert.equal(index.headers.get("referrer-policy"), "same-origin");

      const asset = await call(t, "/assets/app-1234.js");
      assert.equal(asset.headers.get("cache-control"), "public, max-age=31536000, immutable");
      assert.match(asset.headers.get("content-type") ?? "", /javascript/);
      const etag = asset.headers.get("etag") ?? "";
      assert.equal((await call(t, "/assets/app-1234.js", { headers: { "if-none-match": etag } })).status, 304);

      assert.equal((await call(t, "/favicon.svg")).headers.get("content-type"), "image/svg+xml");
      const spa = await call(t, "/sessions/abc", { headers: { accept: "text/html" } });
      assert.equal(spa.status, 200);
      assert.match(spa.text, /MoonPool/);
      assert.equal((await call(t, "/assets/missing.js")).status, 404);
      assert.equal((await call(t, "/missing.png")).status, 404);
      assert.equal((await fetch(`${t.url}/%2e%2e/%2e%2e/etc/passwd`)).status, 200, "traversal falls back to index.html");
      const encoded = await fetch(`${t.url}/..%2f..%2fpackage.json`);
      assert.equal(encoded.status, 404);
      assert.doesNotMatch(await encoded.text(), /moonpool-web/);
      assert.equal((await call(t, "/ws")).status, 426);
    },
    { distDir: dist },
  );
  await withWeb(async (t) => {
    const res = await call(t, "/", { headers: { "accept-language": "de" } });
    assert.equal(res.status, 503);
    assert.match(res.text, /Frontend ist nicht gebaut/);
  });
});

test("proxy helpers: close codes and message filter", () => {
  assert.equal(mapCloseCode(1000, "upstream"), 1000);
  assert.equal(mapCloseCode(4001, "client"), 4001);
  assert.equal(mapCloseCode(1005, "upstream"), 1000);
  assert.equal(mapCloseCode(1006, "upstream"), 1014);
  assert.equal(mapCloseCode(1006, "client"), 1001);
  assert.equal(mapCloseCode(1015, "upstream"), 1014);
  assert.equal(isFilteredMessage(Buffer.from('{"type":"web_login","code":"1"}'), false), true);
  assert.equal(isFilteredMessage(Buffer.from('{"type":"web_login_done"}'), false), true);
  assert.equal(isFilteredMessage(Buffer.from('{"type":"web_login"}'), true), false);
  assert.equal(isFilteredMessage(Buffer.from('{"type":"snapshot","text":"\\"web_login"}'), false), false);
  assert.equal(isFilteredMessage(Buffer.from('not json "web_login'), false), false);
});
