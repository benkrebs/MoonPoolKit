import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { FetchLike } from "../src/asc.ts";
import type { AscCredentials } from "../src/config.ts";
import type { Exec, ExecOptions } from "../src/exec.ts";

export const privateKey = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();

export const creds: AscCredentials = { keyId: "ABCDEFGHIJ", issuerId: "issuer-1", privateKey, source: "test" };

export function tmp(): string {
  return mkdtempSync(join(tmpdir(), "testflight-upload-"));
}

export function files(root: string, tree: Record<string, string>): string {
  for (const [rel, content] of Object.entries(tree)) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return root;
}

export interface Call {
  cmd: string;
  args: string[];
  opts: ExecOptions;
}

/** Records calls; `respond` returns [code, output] per call. */
export function fakeExec(respond: (c: Call) => [number, string] | undefined = () => undefined): { exec: Exec; calls: Call[] } {
  const calls: Call[] = [];
  const exec: Exec = async (cmd, args, opts) => {
    const call = { cmd, args, opts };
    calls.push(call);
    const [code, output] = respond(call) ?? [0, ""];
    return { code, output };
  };
  return { exec, calls };
}

export const settingsJson = (entries: { target: string; buildSettings: Record<string, string> }[]) => JSON.stringify(entries);

/** xcodebuild responder for a project with one app scheme. */
export function xcodebuildResponder(opts: { schemes?: string[]; bundleId?: string; team?: string } = {}) {
  return (c: Call): [number, string] | undefined => {
    if (c.cmd !== "xcodebuild") return undefined;
    if (c.args.includes("-list")) return [0, `warning: noise\n${JSON.stringify({ project: { schemes: opts.schemes ?? ["App", "AppTests"] } })}`];
    if (c.args.includes("-showBuildSettings")) {
      return [
        0,
        settingsJson([
          { target: "AppWidgets", buildSettings: { WRAPPER_EXTENSION: "appex", PRODUCT_BUNDLE_IDENTIFIER: "com.example.app.widgets" } },
          {
            target: "App",
            buildSettings: {
              WRAPPER_EXTENSION: "app",
              PRODUCT_BUNDLE_IDENTIFIER: opts.bundleId ?? "com.example.app",
              DEVELOPMENT_TEAM: opts.team ?? "TEAM123456",
              MARKETING_VERSION: "1.2.0",
              PRODUCT_NAME: "App",
            },
          },
        ]),
      ];
    }
    return undefined;
  };
}

export interface Req {
  method: string;
  path: string;
  /** Parsed JSON request body (JSON:API document). */
  body?: { data?: unknown };
}

/** Minimal fake App Store Connect API: route handlers keyed by "METHOD /path" (path without query). */
export function fakeAsc(routes: Record<string, (req: Req, url: URL) => unknown>): { fetch: FetchLike; requests: Req[] } {
  const requests: Req[] = [];
  const fetch: FetchLike = async (url, init) => {
    const u = new URL(url);
    const req: Req = { method: init?.method ?? "GET", path: u.pathname + u.search, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    requests.push(req);
    const handler = routes[`${req.method} ${u.pathname}`];
    if (!handler) return new Response(JSON.stringify({ errors: [{ detail: `no route ${req.method} ${u.pathname}` }] }), { status: 404 });
    const out = handler(req, u);
    return out === undefined ? new Response(null, { status: 204 }) : new Response(JSON.stringify(out), { status: 200 });
  };
  return { fetch, requests };
}
