// Shared fixtures: generated APNs key, a local cleartext HTTP/2 fake of APNs and a relay listening on loopback.

import crypto from "node:crypto";
import http2 from "node:http2";
import type { AddressInfo } from "node:net";
import { ApnsClient } from "../src/apns.ts";
import { loadConfig, type RelayConfig } from "../src/config.ts";
import { Logger } from "../src/log.ts";
import { createRelay, type Relay } from "../src/server.ts";

export const SECRET = "test-secret-0123456789abcdefghijklmnopqrstuvwxyz";
export const OLD_SECRET = "old-secret-0123456789abcdefghijklmnopqrstuvwxyz";
export const TOPIC = "de.example.moonpool";
export const WATCH_TOPIC = "de.example.moonpool.watchkitapp";
export const TOKEN_A = "a".repeat(64);
export const TOKEN_B = "b".repeat(64);
export const TOKEN_GONE = "c".repeat(64);
export const TOKEN_BAD = "d".repeat(64);

export function generateKey(): { pem: string; publicKey: crypto.KeyObject } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return { pem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), publicKey };
}

export function baseEnv(pem: string): Record<string, string> {
  return {
    RELAY_SECRET: SECRET,
    APNS_KEY_ID: "ABCDE12345",
    APNS_TEAM_ID: "TEAM123456",
    APNS_PRIVATE_KEY: pem,
    RELAY_TOPICS: `${TOPIC},${WATCH_TOPIC}`,
  };
}

export interface SeenRequest {
  headers: http2.IncomingHttpHeaders;
  body: string;
}

export interface FakeApns {
  origin: string;
  seen: SeenRequest[];
  /** HTTP/2 sessions accepted so far (connection reuse). */
  sessions: () => number;
  close(): Promise<void>;
}

/** APNs stand-in: TOKEN_GONE → 410 Unregistered, TOKEN_BAD → 400 BadDeviceToken, everything else 200. */
export async function startFakeApns(): Promise<FakeApns> {
  const seen: SeenRequest[] = [];
  let sessions = 0;
  const server = http2.createServer();
  server.on("session", () => sessions++);
  server.on("stream", (stream: http2.ServerHttp2Stream, headers: http2.IncomingHttpHeaders) => {
    const chunks: Buffer[] = [];
    stream.on("data", (c: Buffer) => chunks.push(c));
    stream.on("end", () => {
      seen.push({ headers, body: Buffer.concat(chunks).toString("utf8") });
      const path = String(headers[":path"]);
      const apnsId = crypto.randomUUID().toUpperCase();
      if (path.endsWith(TOKEN_GONE)) {
        stream.respond({ ":status": 410, "apns-id": apnsId });
        stream.end(JSON.stringify({ reason: "Unregistered", timestamp: Date.now() }));
      } else if (path.endsWith(TOKEN_BAD)) {
        stream.respond({ ":status": 400, "apns-id": apnsId });
        stream.end(JSON.stringify({ reason: "BadDeviceToken" }));
      } else {
        stream.respond({ ":status": 200, "apns-id": apnsId });
        stream.end();
      }
    });
  });
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", () => listening.resolve());
  await listening.promise;
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    seen,
    sessions: () => sessions,
    close: async () => {
      const closed = Promise.withResolvers<void>();
      server.close(() => closed.resolve());
      await closed.promise;
    },
  };
}

export interface TestRelay {
  url: string;
  apns: FakeApns;
  config: RelayConfig;
  logs: string[];
  relay: Relay;
  close(): Promise<void>;
}

export async function startRelay(env: Record<string, string> = {}): Promise<TestRelay> {
  const { pem } = generateKey();
  const config = loadConfig({ ...baseEnv(pem), ...env });
  const apns = await startFakeApns();
  const logs: string[] = [];
  const log = new Logger("debug", (line) => logs.push(line));
  const client = new ApnsClient(config.apns, { production: apns.origin, sandbox: apns.origin });
  const relay = createRelay({ config, apns: client, log, version: "0.0.0-test" });
  const listening = Promise.withResolvers<void>();
  relay.server.listen(0, "127.0.0.1", () => listening.resolve());
  await listening.promise;
  const { port } = relay.server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    apns,
    config,
    logs,
    relay,
    close: async () => {
      await relay.close(1000);
      await apns.close();
    },
  };
}

export async function post(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Headers; json: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, json: (await res.json()) as Record<string, unknown> };
}

export function errorCode(json: Record<string, unknown>): string | undefined {
  const { error } = json;
  return error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : undefined;
}
