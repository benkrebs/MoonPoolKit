import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ConfigError, DEFAULT_RATE_LIMITS, EXIT_CONFIG, loadConfig } from "../src/config.ts";
import { baseEnv, generateKey, SECRET, TOPIC, WATCH_TOPIC } from "./helpers.ts";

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
  const { pem } = generateKey();
  const config = loadConfig({ ...baseEnv(pem), RELAY_TOPICS: ` ${TOPIC} , ${WATCH_TOPIC},${TOPIC}` });
  assert.equal(config.port, 8080);
  assert.deepEqual(config.secret, Buffer.from(SECRET));
  assert.equal(config.previousSecret, null);
  assert.deepEqual(config.topics, [TOPIC, WATCH_TOPIC]);
  assert.deepEqual(config.rate, DEFAULT_RATE_LIMITS);
  assert.equal(config.trustedProxies, null);
  assert.equal(config.logLevel, "info");
  assert.equal(config.apns.keyId, "ABCDE12345");
});

test("every problem is reported at once", () => {
  const found = problems({});
  for (const name of ["RELAY_SECRET", "APNS_KEY_ID", "APNS_TEAM_ID", "APNS_PRIVATE_KEY", "RELAY_TOPICS"]) {
    assert.ok(found.some((p) => p.includes(name)), `missing problem for ${name}: ${found.join(" | ")}`);
  }

  const { pem } = generateKey();
  const bad = problems({
    ...baseEnv(pem),
    PORT: "70000",
    RELAY_SECRET: "short",
    RELAY_SECRET_PREVIOUS: "also-short",
    APNS_KEY_ID: "abc",
    RELAY_TOPICS: "de.example.app,not a topic",
    RATE_PUSH_IP_PER_MIN: "-1",
    TRUSTED_PROXIES: "10.0.0.0/8,10.0.0.0/33,proxy.local",
    LOG_LEVEL: "verbose",
  });
  assert.equal(bad.length, 9, bad.join("\n"));
});

test("APNs key: escaped newlines, base64 PEM, file, conflicts and wrong key types", () => {
  const { pem } = generateKey();
  const env = baseEnv(pem);
  assert.ok(loadConfig({ ...env, APNS_PRIVATE_KEY: pem.replace(/\n/g, "\\n") }));
  assert.ok(loadConfig({ ...env, APNS_PRIVATE_KEY: Buffer.from(pem).toString("base64") }));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-config-"));
  try {
    const file = path.join(dir, "AuthKey_ABCDE12345.p8");
    fs.writeFileSync(file, pem);
    const { APNS_PRIVATE_KEY: _inline, ...withoutInline } = env;
    assert.ok(loadConfig({ ...withoutInline, APNS_PRIVATE_KEY_FILE: file }));
    assert.match(problems({ ...env, APNS_PRIVATE_KEY_FILE: file }).join(), /not both/);
    assert.match(problems({ ...withoutInline, APNS_PRIVATE_KEY_FILE: path.join(dir, "missing.p8") }).join(), /ENOENT/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  assert.match(problems({ ...env, APNS_PRIVATE_KEY: "garbage" }).join(), /not a valid PEM/);
  const rsa = crypto.generateKeyPairSync("rsa", { modulusLength: 1024 }).privateKey.export({ type: "pkcs8", format: "pem" });
  assert.match(problems({ ...env, APNS_PRIVATE_KEY: rsa.toString() }).join(), /EC P-256/);
});

test("trusted proxies accept IPs and CIDR ranges", () => {
  const { pem } = generateKey();
  const config = loadConfig({ ...baseEnv(pem), TRUSTED_PROXIES: "10.0.0.0/8, 172.16.0.0/12,::1,fd00::/8" });
  const list = config.trustedProxies;
  assert.ok(list);
  assert.equal(list.check("10.11.12.13", "ipv4"), true);
  assert.equal(list.check("172.20.0.5", "ipv4"), true);
  assert.equal(list.check("192.168.1.1", "ipv4"), false);
  assert.equal(list.check("::1", "ipv6"), true);
  assert.equal(list.check("fd12::1", "ipv6"), true);
});

test("main exits with 78 and readable messages on invalid configuration", () => {
  const main = path.join(import.meta.dirname, "..", "src", "main.ts");
  const result = spawnSync(process.execPath, [main], {
    env: { PATH: process.env.PATH ?? "", RELAY_SECRET: "short" },
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(result.status, EXIT_CONFIG, result.stderr);
  assert.match(result.stderr, /config error: RELAY_SECRET must be at least 32 bytes/);
  assert.match(result.stderr, /config error: RELAY_TOPICS is required/);
});
