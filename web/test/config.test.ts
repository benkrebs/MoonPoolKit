import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigError, loadConfig } from "../server/config.ts";
import { baseEnv, PASSWORD_HASH, TOKEN } from "./helpers.ts";

const GATEWAY = "http://100.101.102.103:7777";

function problems(env: Record<string, string>): readonly string[] {
  try {
    loadConfig(env);
  } catch (e) {
    assert.ok(e instanceof ConfigError);
    return e.problems;
  }
  assert.fail("expected a ConfigError");
}

test("valid environment with defaults", () => {
  const config = loadConfig(baseEnv(`${GATEWAY}/`, "/data"));
  assert.equal(config.port, 8080);
  assert.equal(config.dataDir, "/data");
  assert.equal(config.user, "ben");
  assert.equal(config.gatewayUrl.href, `${GATEWAY}/`);
  assert.equal(config.gatewayUrl.pathname, "/");
  assert.equal(config.gatewayToken, TOKEN);
  assert.equal(config.secondFactor, "app");
  assert.equal(config.sessionIdleMs, 720 * 60_000);
  assert.equal(config.sessionMaxMs, 7 * 86_400_000);
  assert.equal(config.cookieSecure, "auto");
  assert.equal(config.logLevel, "info");
  assert.ok(config.trustedProxies?.check("172.18.0.5", "ipv4"));
  assert.ok(config.trustedProxies?.check("127.0.0.1", "ipv4"));
  assert.equal(config.trustedProxies?.check("203.0.113.7", "ipv4"), false);
});

test("explicit values are parsed", () => {
  const config = loadConfig({
    ...baseEnv("https://mac.tailnet.ts.net/gw/", "/tmp/x"),
    PORT: "9000",
    MOONPOOL_WEB_2FA: "OFF",
    SESSION_IDLE_MIN: "30",
    SESSION_MAX_DAYS: "2",
    COOKIE_SECURE: "true",
    TRUSTED_PROXIES: "10.1.2.3, 2001:db8::/32",
    LOG_LEVEL: "debug",
  });
  assert.equal(config.port, 9000);
  assert.equal(config.gatewayUrl.pathname, "/gw");
  assert.equal(config.secondFactor, "off");
  assert.equal(config.sessionIdleMs, 30 * 60_000);
  assert.equal(config.sessionMaxMs, 2 * 86_400_000);
  assert.equal(config.cookieSecure, "true");
  assert.ok(config.trustedProxies?.check("10.1.2.3", "ipv4"));
  assert.equal(config.trustedProxies?.check("10.1.2.4", "ipv4"), false);
  assert.ok(config.trustedProxies?.check("2001:db8::1", "ipv6"));
  assert.equal(loadConfig({ ...baseEnv(GATEWAY, "/d"), TRUSTED_PROXIES: "none" }).trustedProxies, null);
});

test("all problems are reported at once", () => {
  const list = problems({});
  assert.ok(list.some((p) => p.startsWith("MOONPOOL_WEB_USER")));
  assert.ok(list.some((p) => p.startsWith("MOONPOOL_WEB_PASSWORD_HASH") && p.includes("hash-password")));
  assert.ok(list.some((p) => p.startsWith("MOONPOOL_GATEWAY_URL")));
  assert.ok(list.some((p) => p.startsWith("MOONPOOL_GATEWAY_TOKEN")));
  assert.equal(list.length, 4);
});

test("invalid values are rejected", () => {
  const list = problems({
    MOONPOOL_WEB_USER: "../etc",
    MOONPOOL_WEB_PASSWORD_HASH: "$2b$10$abcdefghijklmnopqrstuv",
    MOONPOOL_GATEWAY_URL: "ftp://mac:7777",
    MOONPOOL_GATEWAY_TOKEN: "short",
    MOONPOOL_WEB_2FA: "sms",
    SESSION_IDLE_MIN: "0",
    SESSION_MAX_DAYS: "abc",
    COOKIE_SECURE: "maybe",
    TRUSTED_PROXIES: "10.0.0.0/33,nope",
    LOG_LEVEL: "verbose",
    PORT: "70000",
  });
  for (const name of [
    "MOONPOOL_WEB_USER",
    "MOONPOOL_WEB_PASSWORD_HASH",
    "MOONPOOL_GATEWAY_URL",
    "MOONPOOL_GATEWAY_TOKEN",
    "MOONPOOL_WEB_2FA",
    "SESSION_IDLE_MIN",
    "SESSION_MAX_DAYS",
    "COOKIE_SECURE",
    "LOG_LEVEL",
    "PORT",
  ]) {
    assert.ok(list.some((p) => p.startsWith(name)), `${name} missing in ${list.join("; ")}`);
  }
  assert.equal(list.filter((p) => p.startsWith("TRUSTED_PROXIES")).length, 2);
});

test("gateway URL must not carry credentials, query or fragment", () => {
  for (const url of ["http://user:pw@mac:7777", "http://mac:7777/?token=x", "http://mac:7777/#x", "not a url"]) {
    assert.ok(problems({ ...baseEnv(url, "/d") }).some((p) => p.startsWith("MOONPOOL_GATEWAY_URL")), url);
  }
});

test("weak or malformed password hashes are rejected", () => {
  const weak = PASSWORD_HASH.replace(/^scrypt:32768:/, "scrypt:1024:");
  assert.ok(problems({ ...baseEnv(GATEWAY, "/d"), MOONPOOL_WEB_PASSWORD_HASH: weak }).some((p) => p.startsWith("MOONPOOL_WEB_PASSWORD_HASH")));
  const truncated = PASSWORD_HASH.split(":").slice(0, 5).join(":");
  assert.ok(problems({ ...baseEnv(GATEWAY, "/d"), MOONPOOL_WEB_PASSWORD_HASH: truncated }).length === 1);
});
