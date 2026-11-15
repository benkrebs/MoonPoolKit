import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { ApnsClient, JWT_TTL_MS } from "../src/apns.ts";
import { generateKey, startFakeApns, TOKEN_A, TOKEN_GONE } from "./helpers.ts";

test("ApnsClient signs an ES256 provider token and caches it for ~50 minutes", () => {
  const { pem, publicKey } = generateKey();
  let now = 1_800_000_000_000;
  const client = new ApnsClient(
    { keyId: "ABCDE12345", teamId: "TEAM123456", key: crypto.createPrivateKey(pem) },
    undefined,
    () => now,
  );
  const token = client.token();
  const [header, claims, signature] = token.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header ?? "", "base64url").toString()), { alg: "ES256", kid: "ABCDE12345" });
  assert.deepEqual(JSON.parse(Buffer.from(claims ?? "", "base64url").toString()), { iss: "TEAM123456", iat: now / 1000 });
  const valid = crypto.verify(
    "sha256",
    Buffer.from(`${header}.${claims}`),
    { key: publicKey, dsaEncoding: "ieee-p1363" },
    Buffer.from(signature ?? "", "base64url"),
  );
  assert.ok(valid, "JWT signature must verify with the key's public half");
  assert.equal(JWT_TTL_MS, 50 * 60_000);

  now += JWT_TTL_MS - 60_000;
  assert.equal(client.token(), token, "cached within the TTL");
  now += 120_000;
  assert.notEqual(client.token(), token, "refreshed after the TTL");
});

test("ApnsClient routes environments to their origins, reuses sessions and reports apns-id/reason", async () => {
  const production = await startFakeApns();
  const sandbox = await startFakeApns();
  const { pem } = generateKey();
  const client = new ApnsClient(
    { keyId: "ABCDE12345", teamId: "TEAM123456", key: crypto.createPrivateKey(pem) },
    { production: production.origin, sandbox: sandbox.origin },
  );
  try {
    const request = { topic: "de.example.app", pushType: "alert" as const, priority: 10 as const, body: "{}" };
    const ok = await client.send("production", TOKEN_A, request);
    assert.equal(ok.status, 200);
    assert.equal(ok.reason, undefined);
    assert.equal(typeof ok.apnsId, "string");
    await client.send("production", TOKEN_A, request);
    const gone = await client.send("sandbox", TOKEN_GONE, request);
    assert.equal(gone.status, 410);
    assert.equal(gone.reason, "Unregistered");

    assert.equal(production.seen.length, 2);
    assert.equal(sandbox.seen.length, 1);
    assert.equal(production.sessions(), 1, "one HTTP/2 session per environment");
    assert.equal(sandbox.sessions(), 1);
  } finally {
    client.close();
    await production.close();
    await sandbox.close();
  }
});
