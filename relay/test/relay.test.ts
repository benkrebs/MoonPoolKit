import assert from "node:assert/strict";
import { test } from "node:test";
import { relayToken, STALE_TOKEN_HEADER } from "../src/server.ts";
import {
  errorCode,
  OLD_SECRET,
  post,
  SECRET,
  startRelay,
  TOKEN_A,
  TOKEN_B,
  TOKEN_BAD,
  TOKEN_GONE,
  TOPIC,
  WATCH_TOPIC,
  type TestRelay,
} from "./helpers.ts";

const PAYLOAD_MARKER = "super-secret-plaintext-marker";

async function register(relay: TestRelay, deviceToken: string, topic = TOPIC, environment = "production"): Promise<string> {
  const res = await post(`${relay.url}/v1/register`, { device_token: deviceToken, environment, topic });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const token = res.json.relay_token;
  assert.equal(typeof token, "string");
  return token as string;
}

function pushBody(deviceToken: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    device_token: deviceToken,
    environment: "production",
    topic: TOPIC,
    push_type: "alert",
    payload: { aps: { alert: { title: "MoonPool", body: "Neue Nachricht" }, "mutable-content": 1 }, e2e: { v: 1, c: PAYLOAD_MARKER } },
    ...extra,
  };
}

async function push(relay: TestRelay, token: string, body: Record<string, unknown>) {
  return post(`${relay.url}/v1/push`, body, { authorization: `Relay ${token}` });
}

test("health reports ok and version", async () => {
  const relay = await startRelay();
  try {
    const res = await fetch(`${relay.url}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, version: "0.0.0-test" });
    const missing = await fetch(`${relay.url}/nope?token=${TOKEN_A}`);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: { code: "not_found", message: "unknown endpoint" } });
    const wrongMethod = await fetch(`${relay.url}/v1/push`);
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "POST");
  } finally {
    await relay.close();
  }
});

test("register → push round trip sets the APNs headers and reuses the connection", async () => {
  const relay = await startRelay();
  try {
    const token = await register(relay, TOKEN_A.toUpperCase());
    assert.equal(token, relayToken(Buffer.from(SECRET), { deviceToken: TOKEN_A, environment: "production", topic: TOPIC }));

    const res = await push(relay, token, pushBody(TOKEN_A, { collapse_id: "pane-1", expiration: 1_900_000_000 }));
    assert.equal(res.status, 200);
    assert.equal(res.json.status, 200);
    assert.match(String(res.json.apns_id), /^[0-9A-F-]{36}$/);
    assert.equal(res.json.reason, undefined);

    const first = relay.apns.seen[0];
    assert.ok(first);
    assert.equal(first.headers[":path"], `/3/device/${TOKEN_A}`);
    assert.equal(first.headers["apns-topic"], TOPIC);
    assert.equal(first.headers["apns-push-type"], "alert");
    assert.equal(first.headers["apns-priority"], "10");
    assert.equal(first.headers["apns-expiration"], "1900000000");
    assert.equal(first.headers["apns-collapse-id"], "pane-1");
    assert.match(String(first.headers.authorization), /^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    assert.deepEqual(JSON.parse(first.body), pushBody(TOKEN_A).payload);

    // Background push to the watch app: priority defaults to 5, no optional headers.
    const watchToken = await register(relay, TOKEN_B, WATCH_TOPIC, "sandbox");
    const background = await push(relay, watchToken, {
      ...pushBody(TOKEN_B, { topic: WATCH_TOPIC, environment: "sandbox", push_type: "background" }),
      payload: { aps: { "content-available": 1 } },
    });
    assert.equal(background.status, 200);
    const second = relay.apns.seen[1];
    assert.ok(second);
    assert.equal(second.headers["apns-push-type"], "background");
    assert.equal(second.headers["apns-priority"], "5");
    assert.equal(second.headers["apns-expiration"], undefined);
    assert.equal(second.headers["apns-collapse-id"], undefined);

    // Live Activity on the typed topic variant.
    const activityTopic = `${TOPIC}.push-type.liveactivity`;
    const activityToken = await register(relay, TOKEN_B, activityTopic);
    const activity = await push(relay, activityToken, {
      ...pushBody(TOKEN_B, { topic: activityTopic, push_type: "liveactivity" }),
      payload: { aps: { timestamp: 1, event: "update", "content-state": {} } },
    });
    assert.equal(activity.status, 200);
    assert.equal(relay.apns.seen[2]?.headers["apns-topic"], activityTopic);
    assert.equal(relay.apns.seen[2]?.headers["apns-push-type"], "liveactivity");
    // production + sandbox share the fake origin but get one session each.
    assert.equal(relay.apns.sessions(), 2);
  } finally {
    await relay.close();
  }
});

test("wrong, foreign and retired relay tokens are rejected", async () => {
  const relay = await startRelay();
  try {
    const token = await register(relay, TOKEN_A);
    const noHeader = await post(`${relay.url}/v1/push`, pushBody(TOKEN_A));
    assert.equal(noHeader.status, 401);
    assert.deepEqual(noHeader.json, { error: { code: "unauthorized", message: "missing or invalid relay token" } });
    assert.equal(noHeader.headers.get("www-authenticate"), "Relay");

    const bearer = await post(`${relay.url}/v1/push`, pushBody(TOKEN_A), { authorization: `Bearer ${token}` });
    assert.equal(bearer.status, 401);
    // Token of device A does not authorise device B, another topic or another environment.
    assert.equal((await push(relay, token, pushBody(TOKEN_B))).status, 401);
    assert.equal((await push(relay, token, pushBody(TOKEN_A, { topic: WATCH_TOPIC }))).status, 401);
    assert.equal((await push(relay, token, pushBody(TOKEN_A, { environment: "sandbox" }))).status, 401);
    const flipped = `${token.slice(0, -2)}${token.at(-2) === "A" ? "B" : "A"}${token.at(-1)}`;
    assert.equal((await push(relay, flipped, pushBody(TOKEN_A))).status, 401);
    // Minted with a secret this relay no longer knows (rotated out).
    const retired = relayToken(Buffer.from(OLD_SECRET), { deviceToken: TOKEN_A, environment: "production", topic: TOPIC });
    assert.equal((await push(relay, retired, pushBody(TOKEN_A))).status, 401);
    // Same 32 bytes, different spelling: the last character's two unused low bits are flipped.
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const alias = `${token.slice(0, -1)}${alphabet[alphabet.indexOf(token.at(-1)!) ^ 1]}`;
    assert.deepEqual(Buffer.from(alias, "base64url"), Buffer.from(token, "base64url"));
    assert.equal((await push(relay, alias, pushBody(TOKEN_A))).status, 401);
    assert.equal(relay.apns.seen.length, 0);
  } finally {
    await relay.close();
  }
});

test("secret rotation accepts previous-secret tokens and flags them", async () => {
  const relay = await startRelay({ RELAY_SECRET_PREVIOUS: OLD_SECRET });
  try {
    const target = { deviceToken: TOKEN_A, environment: "production" as const, topic: TOPIC };
    const old = relayToken(Buffer.from(OLD_SECRET), target);
    const stale = await push(relay, old, pushBody(TOKEN_A));
    assert.equal(stale.status, 200);
    assert.equal(stale.headers.get(STALE_TOKEN_HEADER), "1");

    const fresh = await register(relay, TOKEN_A);
    assert.equal(fresh, relayToken(Buffer.from(SECRET), target), "new tokens use the current secret");
    const current = await push(relay, fresh, pushBody(TOKEN_A));
    assert.equal(current.status, 200);
    assert.equal(current.headers.get(STALE_TOKEN_HEADER), null);
  } finally {
    await relay.close();
  }
});

test("topic allowlist and push_type validation", async () => {
  const relay = await startRelay();
  try {
    const foreign = await post(`${relay.url}/v1/register`, { device_token: TOKEN_A, environment: "production", topic: "com.other.app" });
    assert.equal(foreign.status, 403);
    assert.equal(errorCode(foreign.json), "topic_not_allowed");
    const prefix = await post(`${relay.url}/v1/register`, { device_token: TOKEN_A, environment: "production", topic: "de.example" });
    assert.equal(prefix.status, 403);
    const typedForeign = await post(`${relay.url}/v1/register`, {
      device_token: TOKEN_A,
      environment: "production",
      topic: "com.other.app.push-type.widgets",
    });
    assert.equal(typedForeign.status, 403);

    // A token for a topic removed from the allowlist (minted elsewhere with the same secret) is refused.
    const removed = relayToken(Buffer.from(SECRET), { deviceToken: TOKEN_A, environment: "production", topic: "com.other.app" });
    const refused = await push(relay, removed, pushBody(TOKEN_A, { topic: "com.other.app" }));
    assert.equal(refused.status, 403);

    const invalid = await post(`${relay.url}/v1/register`, { device_token: "xyz", environment: "production", topic: TOPIC });
    assert.equal(errorCode(invalid.json), "invalid_device_token");
    const env = await post(`${relay.url}/v1/register`, { device_token: TOKEN_A, environment: "staging", topic: TOPIC });
    assert.equal(errorCode(env.json), "invalid_environment");

    const token = await register(relay, TOKEN_A);
    const code = async (extra: Record<string, unknown>): Promise<string | undefined> => {
      const res = await push(relay, token, pushBody(TOKEN_A, extra));
      assert.equal(res.status, 400);
      return errorCode(res.json);
    };
    assert.equal(await code({ push_type: "voip" }), "invalid_push_type");
    assert.equal(await code({ push_type: "widgets" }), "topic_push_type_mismatch");
    assert.equal(await code({ push_type: "liveactivity" }), "topic_push_type_mismatch");
    assert.equal(await code({ push_type: "background", priority: 10 }), "invalid_priority");
    assert.equal(await code({ priority: 7 }), "invalid_priority");
    assert.equal(await code({ expiration: -1 }), "invalid_expiration");
    assert.equal(await code({ collapse_id: "x".repeat(65) }), "invalid_collapse_id");
    assert.equal(await code({ payload: "text" }), "invalid_payload");

    const widgetTopic = `${TOPIC}.push-type.widgets`;
    const widgetToken = await register(relay, TOKEN_A, widgetTopic);
    const alertOnWidgets = await push(relay, widgetToken, pushBody(TOKEN_A, { topic: widgetTopic }));
    assert.equal(errorCode(alertOnWidgets.json), "topic_push_type_mismatch");
    assert.equal(relay.apns.seen.length, 0);
  } finally {
    await relay.close();
  }
});

test("payload and body size limits", async () => {
  const relay = await startRelay();
  try {
    const token = await register(relay, TOKEN_A);
    const fits = { aps: { alert: "" } };
    fits.aps.alert = "x".repeat(4096 - JSON.stringify(fits).length);
    assert.equal(Buffer.byteLength(JSON.stringify(fits)), 4096);
    assert.equal((await push(relay, token, pushBody(TOKEN_A, { payload: fits }))).status, 200);

    const over = { aps: { alert: `${fits.aps.alert}x` } };
    const tooLarge = await push(relay, token, pushBody(TOKEN_A, { payload: over }));
    assert.equal(tooLarge.status, 413);
    assert.equal(errorCode(tooLarge.json), "payload_too_large");

    const huge = await push(relay, token, pushBody(TOKEN_A, { payload: { pad: "x".repeat(64 * 1024) } }));
    assert.equal(huge.status, 413);
    assert.equal(errorCode(huge.json), "body_too_large");

    const notJson = await post(`${relay.url}/v1/register`, "{", {});
    assert.equal(errorCode(notJson.json), "invalid_json");
    const wrongType = await fetch(`${relay.url}/v1/register`, { method: "POST", body: "{}", headers: { "content-type": "text/plain" } });
    assert.equal(wrongType.status, 415);
    assert.equal(relay.apns.seen.length, 1);
  } finally {
    await relay.close();
  }
});

test("rate limits per IP for register and per relay token for push", async () => {
  const relay = await startRelay({ RATE_REGISTER_IP_PER_MIN: "3", RATE_PUSH_TOKEN_PER_MIN: "2", RATE_PUSH_IP_PER_MIN: "0" });
  try {
    const token = await register(relay, TOKEN_A);
    await register(relay, TOKEN_A);
    await register(relay, TOKEN_B);
    const blocked = await post(`${relay.url}/v1/register`, { device_token: TOKEN_B, environment: "production", topic: TOPIC });
    assert.equal(blocked.status, 429);
    assert.equal(errorCode(blocked.json), "rate_limited");
    assert.ok(Number(blocked.headers.get("retry-after")) >= 1);

    const other = relayToken(Buffer.from(SECRET), { deviceToken: TOKEN_B, environment: "production", topic: TOPIC });
    assert.equal((await push(relay, token, pushBody(TOKEN_A))).status, 200);
    assert.equal((await push(relay, token, pushBody(TOKEN_A))).status, 200);
    assert.equal((await push(relay, token, pushBody(TOKEN_A))).status, 429);
    // Separate bucket per relay token.
    assert.equal((await push(relay, other, pushBody(TOKEN_B))).status, 200);
  } finally {
    await relay.close();
  }
});

test("push rate limit per IP honours X-Forwarded-For only from trusted proxies", async () => {
  const untrusted = await startRelay({ RATE_PUSH_IP_PER_MIN: "1" });
  try {
    const token = await register(untrusted, TOKEN_A);
    assert.equal((await push(untrusted, token, pushBody(TOKEN_A))).status, 200);
    const spoofed = await post(`${untrusted.url}/v1/push`, pushBody(TOKEN_A), {
      authorization: `Relay ${token}`,
      "x-forwarded-for": "203.0.113.9",
    });
    assert.equal(spoofed.status, 429, "a spoofed X-Forwarded-For must not open a new bucket");
  } finally {
    await untrusted.close();
  }

  const proxied = await startRelay({ RATE_PUSH_IP_PER_MIN: "1", TRUSTED_PROXIES: "127.0.0.0/8,::1" });
  try {
    const token = await register(proxied, TOKEN_A);
    const via = (ip: string) =>
      post(`${proxied.url}/v1/push`, pushBody(TOKEN_A), { authorization: `Relay ${token}`, "x-forwarded-for": ip });
    assert.equal((await via("203.0.113.9")).status, 200);
    assert.equal((await via("203.0.113.9")).status, 429);
    // Client-supplied hops left of the real client are ignored.
    assert.equal((await via("198.51.100.1, 203.0.113.9")).status, 429);
    assert.equal((await via("203.0.113.10")).status, 200);
  } finally {
    await proxied.close();
  }
});

test("APNs verdicts 410 Unregistered and 400 BadDeviceToken are passed through", async () => {
  const relay = await startRelay();
  try {
    const gone = await push(relay, await register(relay, TOKEN_GONE), pushBody(TOKEN_GONE));
    assert.equal(gone.status, 410);
    assert.equal(gone.json.status, 410);
    assert.equal(gone.json.reason, "Unregistered");
    assert.equal(typeof gone.json.apns_id, "string");

    const bad = await push(relay, await register(relay, TOKEN_BAD), pushBody(TOKEN_BAD));
    assert.equal(bad.status, 400);
    assert.deepEqual({ status: bad.json.status, reason: bad.json.reason }, { status: 400, reason: "BadDeviceToken" });
  } finally {
    await relay.close();
  }
});

test("unreachable APNs yields 502 apns_unreachable", async () => {
  const relay = await startRelay();
  try {
    const token = await register(relay, TOKEN_A);
    await relay.apns.close();
    const res = await push(relay, token, pushBody(TOKEN_A));
    assert.equal(res.status, 502);
    assert.equal(errorCode(res.json), "apns_unreachable");
  } finally {
    await relay.relay.close(1000);
  }
});

test("logs never contain payloads, device tokens, relay tokens or secrets", async () => {
  const relay = await startRelay({ RELAY_SECRET_PREVIOUS: OLD_SECRET });
  try {
    const token = await register(relay, TOKEN_A);
    await push(relay, token, pushBody(TOKEN_A));
    await push(relay, token, pushBody(TOKEN_B));
    await push(relay, await register(relay, TOKEN_GONE), pushBody(TOKEN_GONE));
    await post(`${relay.url}/v1/push?relay_token=${token}`, pushBody(TOKEN_A), { authorization: "Relay nope" });

    const logs = relay.logs.join("");
    assert.ok(relay.logs.length >= 6, "requests are logged");
    for (const line of relay.logs) {
      const entry = JSON.parse(line) as Record<string, unknown>;
      assert.equal(typeof entry.ts, "string");
      assert.equal(typeof entry.level, "string");
    }
    assert.match(logs, /"msg":"push"/);
    for (const forbidden of [PAYLOAD_MARKER, "Neue Nachricht", TOKEN_A, TOKEN_B, TOKEN_GONE, token, SECRET, OLD_SECRET, "127.0.0.1"]) {
      assert.ok(!logs.includes(forbidden), `log contains ${forbidden}`);
    }
  } finally {
    await relay.close();
  }
});
