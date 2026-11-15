// Tests for scripts/new-project.sh – no network: temporary HOME, stub `gh`, fake Coolify HTTP server.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(KIT, "scripts", "new-project.sh");
const YEAR = String(new Date().getFullYear());

// Stub gh: records every call (argv + stdin) as JSONL and answers like the real CLI for the commands the script uses.
const GH_STUB = String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const args = process.argv.slice(2);
const stdin = args.includes("--input") ? fs.readFileSync(0, "utf8") : "";
fs.appendFileSync(process.env.GH_STUB_LOG, JSON.stringify({ args, stdin }) + "\n");
const fail = (process.env.GH_STUB_FAIL || "").split(",");
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const out = (v) => process.stdout.write(typeof v === "string" ? v + "\n" : JSON.stringify(v) + "\n");
const die = (msg) => { process.stderr.write(msg + "\n"); process.exit(1); };
const [a, b] = args;
if (a === "api" && b === "user") out({ login: "octo", id: 4242, name: "Octo Cat" });
else if (a === "repo" && b === "view") {
  if ((process.env.GH_STUB_EXISTING || "").split(",").includes(args[2])) out({ name: args[2].split("/")[1] });
  else die("GraphQL: Could not resolve to a Repository with the name '" + args[2] + "'.");
} else if (a === "repo" && b === "create") {
  if (fail.includes("repo-create")) die("HTTP 422: name already exists on this account");
  const bare = path.join(process.env.GH_STUB_REMOTES, args[2] + ".git");
  fs.mkdirSync(bare, { recursive: true });
  execFileSync("git", ["init", "-q", "--bare", bare]);
  execFileSync("git", ["-C", opt("--source"), "remote", "add", opt("--remote"), bare]);
  out("https://github.com/" + args[2]);
} else if (a === "label" && b === "create") process.stderr.write("✓ Label created\n");
else if (a === "project" && b === "create") {
  if (fail.includes("project-create")) die("error: your authentication token is missing required scopes [project]");
  out({ number: 7, url: "https://github.com/users/" + opt("--owner") + "/projects/7", id: "PVT_kwHOAA", title: opt("--title") });
} else if (a === "project" && b === "link") out("Linked");
else if (a === "project" && b === "field-list") out({ fields: [
  { id: "PVTF_title", name: "Title", type: "ProjectV2Field" },
  { id: "PVTSSF_status", name: "Status", type: "ProjectV2SingleSelectField",
    options: [{ id: "opt_todo", name: "Todo" }, { id: "opt_prog", name: "In Progress" }, { id: "opt_done", name: "Done" }] },
], totalCount: 2 });
else if (a === "api" && b === "graphql") {
  const body = JSON.parse(stdin);
  out({ data: { updateProjectV2Field: { projectV2Field: { id: body.variables.fieldId,
    options: body.variables.options.map((o, i) => ({ id: o.id || "new_" + i, name: o.name })) } } } });
} else die("gh stub: unexpected call " + args.join(" "));
`;

interface Call { args: string[]; stdin: string }
interface Result {
  ok: boolean; dir: string; repo: string | null; url: string | null; project_url: string | null; coolify_url: string | null;
  warnings: string[]; error?: string; dry_run?: boolean;
}
interface Run { code: number; stdout: string; stderr: string; result: Result | null; calls: Call[] }
type Json = Record<string, unknown>;
interface CoolifyRequest { method: string; url: string; auth: string | undefined; body: Json | null }
interface StatusOption { id?: string; name: string; color: string; description: string }

let root: string;
let binDir: string;
let counter = 0;

function newHome(): string {
  const home = join(root, `home-${++counter}`);
  mkdirSync(home, { recursive: true });
  return home;
}

function writeSecrets(home: string, content: string): void {
  mkdirSync(join(home, ".config", "moonpool"), { recursive: true });
  writeFileSync(join(home, ".config", "moonpool", "secrets.env"), content, { mode: 0o600 });
}

const IDENTITY = { GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid" };

function run(args: string[], opts: { home?: string; env?: Record<string, string>; identity?: boolean } = {}): Promise<Run> {
  const home = opts.home ?? newHome();
  const log = join(home, "gh-calls.jsonl");
  const env: Record<string, string> = {
    PATH: `${binDir}:${process.env.PATH}`,
    HOME: home,
    TMPDIR: tmpdir(),
    LANG: "C.UTF-8",
    GIT_CONFIG_NOSYSTEM: "1",
    GH_STUB_LOG: log,
    GH_STUB_REMOTES: join(home, "remotes"),
    ...(opts.identity === false ? {} : IDENTITY),
    ...opts.env,
  };
  const { promise, resolve, reject } = Promise.withResolvers<Run>();
  const child = spawn("bash", [SCRIPT, ...args], { env, cwd: home });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  child.on("error", reject);
  child.on("close", (code) => {
    const lines = stdout.trimEnd().split("\n");
    const last = lines[lines.length - 1] ?? "";
    const result = last.startsWith("MOONPOOL_RESULT ") ? (JSON.parse(last.slice("MOONPOOL_RESULT ".length)) as Result) : null;
    const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Call) : [];
    resolve({ code: code ?? -1, stdout, stderr, result, calls });
  });
  return promise;
}

const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
const ghCmds = (r: Run) => r.calls.map((c) => c.args.slice(0, 2).join(" "));

function listFiles(dir: string, rel = ""): string[] {
  return readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    if (e.name === ".git") return [];
    const p = join(rel, e.name);
    return e.isDirectory() ? listFiles(dir, p) : [p];
  });
}

function assertNoPlaceholders(dir: string): void {
  for (const f of listFiles(dir)) {
    if (f.endsWith(".png") || lstatSync(join(dir, f)).isSymbolicLink()) continue;
    assert.doesNotMatch(readFileSync(join(dir, f), "utf8"), /\{\{[A-Z_]+\}\}/, `placeholder left in ${f}`);
  }
}

// ---- fake Coolify ------------------------------------------------------------

let coolify: Server;
let coolifyUrl: string;
const coolifyRequests: CoolifyRequest[] = [];

function readBody(req: IncomingMessage): Promise<string> {
  const { promise, resolve } = Promise.withResolvers<string>();
  let data = "";
  req.on("data", (c) => (data += c));
  req.on("end", () => resolve(data));
  return promise;
}

before(async () => {
  root = mkdtempSync(join(tmpdir(), "np-test-"));
  binDir = join(root, "bin");
  mkdirSync(binDir);
  writeFileSync(join(binDir, "gh"), GH_STUB);
  chmodSync(join(binDir, "gh"), 0o755);

  coolify = createServer(async (req, res) => {
    const raw = await readBody(req);
    const entry: CoolifyRequest = { method: req.method!, url: req.url!, auth: req.headers.authorization, body: raw ? (JSON.parse(raw) as Json) : null };
    coolifyRequests.push(entry);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (entry.auth !== "Bearer cool-token") return send(401, { message: "Unauthenticated." });
    const route = `${req.method} ${req.url}`;
    if (route === "GET /api/v1/projects") return send(200, [{ id: 1, uuid: "proj-existing", name: "Existing", description: "" }]);
    if (route === "POST /api/v1/projects") return send(201, { uuid: "proj-new" });
    if (route === "GET /api/v1/servers") return send(200, [{ id: 0, uuid: "srv-first", name: "localhost" }, { id: 1, uuid: "srv-2", name: "b" }]);
    if (route === "POST /api/v1/applications/public") return send(201, { uuid: "app-public" });
    if (route === "POST /api/v1/applications/private-github-app") return send(201, { uuid: "app-private" });
    const env = req.url!.match(/^\/api\/v1\/projects\/([\w-]+)\/production$/);
    if (req.method === "GET" && env) return send(200, { id: 3, uuid: `env-${env[1]}`, name: "production" });
    send(404, { message: "Not found" });
  });
  const listening = Promise.withResolvers<void>();
  coolify.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  coolifyUrl = `http://127.0.0.1:${(coolify.address() as AddressInfo).port}`;
});

after(async () => {
  const closed = Promise.withResolvers<void>();
  coolify.close(() => closed.resolve());
  await closed.promise;
  rmSync(root, { recursive: true, force: true });
});

// ---- tests -------------------------------------------------------------------

describe("new-project.sh", () => {
  test("English (MOONPOOL_LANG=en): @en template variants, English messages and board descriptions", async () => {
    const home = newHome();
    const r = await run(["--name", "enweb", "--template", "web", "--no-github", "--json"], { home, env: { MOONPOOL_LANG: "en" } });
    assert.equal(r.code, 0, r.stderr);
    const dir = join(home, "dev", "enweb");
    const readme = readFileSync(join(dir, "README.md"), "utf8");
    assert.match(readme, /^Created with `new-project.sh`/m);
    assert.match(readme, /^## Web service$/m);
    assert.doesNotMatch(readme, /Angelegt|Web-Dienst/);
    assert.match(readFileSync(join(dir, "public", "index.html"), "utf8"), /<html lang="en">/);
    assert.ok(!existsSync(join(dir, "README.md@en")) && !existsSync(join(dir, "public", "index.html@en")));
    assertNoPlaceholders(dir);

    const bad = await run(["--name", "-x", "--json"], { home, env: { MOONPOOL_LANG: "en" } });
    assert.match(bad.result!.error ?? "", /^Invalid name/);
  });

  test("German default: @en variants are not copied", async () => {
    const home = newHome();
    const r = await run(["--name", "deweb", "--template", "web", "--no-github", "--json"], { home });
    assert.equal(r.code, 0, r.stderr);
    const dir = join(home, "dev", "deweb");
    assert.match(readFileSync(join(dir, "README.md"), "utf8"), /^## Web-Dienst$/m);
    assert.match(readFileSync(join(dir, "public", "index.html"), "utf8"), /<html lang="de">/);
    assert.ok(!existsSync(join(dir, "README.md@en")));
  });

  test("base + GitHub: files, labels, board with status columns, push, JSON result", async () => {
    const home = newHome();
    const r = await run(["--name", "demo", "--json"], { home });
    assert.equal(r.code, 0, r.stderr);
    const dir = join(home, "dev", "demo");
    assert.deepEqual(r.result, {
      ok: true, dir, repo: "octo/demo", url: "https://github.com/octo/demo",
      project_url: "https://github.com/users/octo/projects/7", coolify_url: null, warnings: [],
    });

    assert.equal(readlinkSync(join(dir, "CLAUDE.md")), "AGENTS.md");
    const agents = readFileSync(join(dir, "AGENTS.md"), "utf8");
    for (const s of ["octo/demo", "Backlog → Ready → In progress → In review → Done", ".omp/PROGRESS.md", "Tests vor Abschluss", "testflight-upload", "testflight-feedback-triage"]) {
      assert.ok(agents.includes(s), `AGENTS.md: ${s}`);
    }
    assert.match(readFileSync(join(dir, "README.md"), "utf8"), new RegExp(`© ${YEAR} octo`));
    assert.match(readFileSync(join(dir, ".gitignore"), "utf8"), /^\.omp\/$/m);
    assert.ok(!existsSync(join(dir, "_gitignore")));
    assert.ok(!existsSync(join(dir, "project.yml")));
    assertNoPlaceholders(dir);
    assert.equal(git(dir, "status", "--porcelain"), "");

    assert.deepEqual(ghCmds(r), [
      "api user", "repo view", "repo create",
      "label create", "label create", "label create", "label create",
      "project create", "project link", "project field-list", "api graphql",
    ]);
    const create = r.calls[2]!.args;
    assert.deepEqual(create.slice(0, 4), ["repo", "create", "octo/demo", "--private"]);
    assert.equal(create[create.indexOf("--source") + 1], dir);
    const labels = r.calls.filter((c) => c.args[1] === "create" && c.args[0] === "label");
    assert.deepEqual(labels.map((c) => c.args[2]), ["fix", "feature", "improvement", "beta-feedback"]);
    for (const c of labels) {
      assert.ok(c.args.includes("--force"));
      assert.equal(c.args[c.args.indexOf("--repo") + 1], "octo/demo");
      assert.match(c.args[c.args.indexOf("--color") + 1]!, /^[0-9a-f]{6}$/);
    }
    const project = r.calls.find((c) => c.args[0] === "project" && c.args[1] === "create")!.args;
    assert.equal(project[project.indexOf("--owner") + 1], "octo");
    assert.equal(project[project.indexOf("--title") + 1], "demo");
    const link = r.calls.find((c) => c.args[1] === "link")!.args;
    assert.deepEqual([link[2], link[link.indexOf("--repo") + 1]], ["7", "demo"]);

    const mutation = JSON.parse(r.calls.find((c) => c.args[1] === "graphql")!.stdin) as {
      query: string; variables: { fieldId: string; options: StatusOption[] };
    };
    assert.match(mutation.query, /updateProjectV2Field\(input: \{fieldId: \$fieldId, singleSelectOptions: \$options\}\)/);
    assert.equal(mutation.variables.fieldId, "PVTSSF_status");
    assert.deepEqual(mutation.variables.options.map((o) => o.name), ["Backlog", "Ready", "In progress", "In review", "Done"]);
    const byName = Object.fromEntries(mutation.variables.options.map((o) => [o.name, o]));
    assert.equal(byName["In progress"]?.id, "opt_prog");
    assert.equal(byName.Done?.id, "opt_done");
    assert.equal(byName.Backlog?.id, undefined);
    for (const o of mutation.variables.options) {
      assert.match(o.color, /^(GRAY|BLUE|GREEN|YELLOW|ORANGE|RED|PINK|PURPLE)$/);
      assert.ok(o.description);
    }

    const bare = join(home, "remotes", "octo", "demo.git");
    assert.equal(git(bare, "rev-parse", "main"), git(dir, "rev-parse", "HEAD"));
    assert.equal(git(dir, "rev-parse", "--abbrev-ref", "main@{upstream}"), "origin/main");
  });

  test("ios: XcodeGen skeleton, team id from secrets.env, .asc-feedback.json with board number", async () => {
    const home = newHome();
    writeSecrets(home, [
      "# MoonPool secrets",
      'export TESTFLIGHT_TEAM_ID="AB12CD34EF" # team',
      "BASH_ENV=/tmp/evil",
      "COOLIFY_URL=$(touch /tmp/np-injected)",
      "",
    ].join("\n"));
    const r = await run(["--name", "My-App", "--template", "ios", "--bundle-id", "com.example.myapp", "--public", "--json"], { home });
    assert.equal(r.code, 0, r.stderr);
    const dir = join(home, "dev", "My-App");
    assert.equal(r.result!.ok, true);
    assert.equal(r.result!.dir, dir);
    assert.deepEqual(r.result!.warnings, []);
    assert.ok(r.calls[2]!.args.includes("--public"));

    const yml = readFileSync(join(dir, "project.yml"), "utf8");
    assert.match(yml, /^name: "My-App"$/m);
    assert.match(yml, /DEVELOPMENT_TEAM: "AB12CD34EF"/);
    assert.match(yml, /PRODUCT_BUNDLE_IDENTIFIER: "com\.example\.myapp"$/m);
    assert.match(yml, /PRODUCT_MODULE_NAME: "My_App"/);
    assert.match(yml, /iOS: "17\.0"/);
    assert.match(yml, /ITSAppUsesNonExemptEncryption: false/);
    assert.match(readFileSync(join(dir, "Tests", "AppInfoTests.swift"), "utf8"), /@testable import My_App/);
    assert.match(readFileSync(join(dir, "App", "ContentView.swift"), "utf8"), /static let name = "My-App"/);

    const icon = readFileSync(join(dir, "App", "Assets.xcassets", "AppIcon.appiconset", "AppIcon.png"));
    assert.equal(icon.subarray(1, 4).toString(), "PNG");
    assert.equal(icon.readUInt32BE(16), 1024);
    assert.equal(icon[25], 2, "colour type 2 = RGB without alpha");

    const asc = JSON.parse(readFileSync(join(dir, ".asc-feedback.json"), "utf8"));
    assert.deepEqual(asc.app, { bundleId: "com.example.myapp" });
    assert.equal(asc.github.repo, "octo/My-App");
    assert.deepEqual(asc.github.project, { owner: "octo", statusField: "Status", statusValue: "Backlog", number: 7 });
    assert.deepEqual(asc.github.labels.common, ["beta-feedback"]);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, ".testflight.json"), "utf8")), { scheme: "My-App", bundleId: "com.example.myapp" });
    assert.match(readFileSync(join(dir, ".gitignore"), "utf8"), /^\*\.xcodeproj\/$/m);
    assert.match(readFileSync(join(dir, "AGENTS.md"), "utf8"), /xcodebuild -scheme My-App/);
    assertNoPlaceholders(dir);

    assert.equal(git(dir, "rev-list", "--count", "HEAD"), "2");
    assert.equal(git(dir, "status", "--porcelain"), "");
    assert.equal(git(join(home, "remotes", "octo", "My-App.git"), "rev-parse", "main"), git(dir, "rev-parse", "HEAD"));
    assert.ok(!existsSync("/tmp/np-injected"), "secrets.env must not be evaluated");
  });

  test("ios without bundle id/team id: defaults and warnings; environment beats secrets.env", async () => {
    const home = newHome();
    writeSecrets(home, "TESTFLIGHT_TEAM_ID=FROMSECRET\n");
    const r = await run(["--name", "1app", "--template", "ios", "--json"], { home, env: { TESTFLIGHT_TEAM_ID: "" } });
    assert.equal(r.code, 0, r.stderr);
    const dir = join(home, "dev", "1app");
    const yml = readFileSync(join(dir, "project.yml"), "utf8");
    assert.match(yml, /PRODUCT_BUNDLE_IDENTIFIER: "com\.octo\.1app"$/m);
    assert.match(yml, /DEVELOPMENT_TEAM: ""/);
    assert.match(yml, /PRODUCT_MODULE_NAME: "_1app"/);
    assert.equal(r.result!.warnings.length, 2);
    assert.match(r.result!.warnings.join("\n"), /com\.octo\.1app/);
    assert.match(r.result!.warnings.join("\n"), /TESTFLIGHT_TEAM_ID/);
  });

  test("ios: Swift keywords, `_` and SDK module names get an App_ module prefix", async () => {
    const cases: [string, string][] = [["_", "App__"], ["class", "App_class"], ["import", "App_import"], ["protocol", "App_protocol"],
      ["Self", "App_Self"], ["Testing", "App_Testing"], ["Class", "Class"], ["my-app", "my_app"]];
    for (const [name, module] of cases) {
      const home = newHome();
      const r = await run(["--name", name, "--template", "ios", "--bundle-id", "com.example.kw", "--no-github", "--json"], { home });
      assert.equal(r.code, 0, `${name}: ${r.stderr}`);
      const dir = join(home, "dev", name);
      assert.match(readFileSync(join(dir, "project.yml"), "utf8"), new RegExp(`PRODUCT_MODULE_NAME: "${module}"`), name);
      assert.match(readFileSync(join(dir, "Tests", "AppInfoTests.swift"), "utf8"), new RegExp(`^@testable import ${module}$`, "m"), name);
    }
  });

  test("web + --coolify (public): finds/creates project, first server, dockercompose app without deploy", async () => {
    const home = newHome();
    writeSecrets(home, `COOLIFY_URL=${coolifyUrl}/\nCOOLIFY_TOKEN='cool-token'\n`);
    coolifyRequests.length = 0;
    const r = await run(["--name", "site", "--template", "web", "--public", "--coolify", "--json"], { home });
    assert.equal(r.code, 0, r.stderr);
    const dir = join(home, "dev", "site");
    assert.equal(r.result!.coolify_url, `${coolifyUrl}/project/proj-new/environment/env-proj-new/application/app-public`);
    assert.deepEqual(coolifyRequests.map((q) => `${q.method} ${q.url}`), [
      "GET /api/v1/projects", "POST /api/v1/projects", "GET /api/v1/servers",
      "POST /api/v1/applications/public", "GET /api/v1/projects/proj-new/production",
    ]);
    assert.deepEqual(coolifyRequests[1]!.body, { name: "site", description: "octo/site" });
    const app = coolifyRequests[3]!.body!;
    assert.equal(app.project_uuid, "proj-new");
    assert.equal(app.server_uuid, "srv-first");
    assert.equal(app.environment_name, "production");
    assert.equal(app.git_repository, "https://github.com/octo/site");
    assert.equal(app.git_branch, "main");
    assert.equal(app.build_pack, "dockercompose");
    assert.equal(app.docker_compose_location, "/docker-compose.yml");
    assert.equal(app.instant_deploy, false);
    assert.ok(!r.stdout.includes("cool-token") && !r.stderr.includes("cool-token"));

    const compose = readFileSync(join(dir, "docker-compose.yml"), "utf8");
    assert.match(compose, /\$\{WEB_PORT:-3000\}:3000/);
    assert.match(compose, /healthcheck:/);
    assert.match(compose, /\/health/);
    assert.match(readFileSync(join(dir, "Dockerfile"), "utf8"), /HEALTHCHECK/);
    assert.equal(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).name, "site");
    assert.match(readFileSync(join(dir, ".gitignore"), "utf8"), /^node_modules\/$/m);
    assertNoPlaceholders(dir);

    execFileSync("node", ["--test"], { cwd: dir, stdio: "pipe" }); // template's own tests (throws on failure)
  });

  test("web + --coolify (private): GitHub-App endpoint, configured project/server", async () => {
    coolifyRequests.length = 0;
    const r = await run(["--name", "intern", "--template", "web", "--coolify", "--json"], {
      env: {
        COOLIFY_URL: `${coolifyUrl}/api/v1`, COOLIFY_TOKEN: "cool-token", COOLIFY_PROJECT_UUID: "proj-cfg",
        COOLIFY_SERVER_UUID: "srv-cfg", COOLIFY_GITHUB_APP_UUID: "gh-app-1",
      },
    });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(coolifyRequests.map((q) => `${q.method} ${q.url}`), [
      "POST /api/v1/applications/private-github-app", "GET /api/v1/projects/proj-cfg/production",
    ]);
    const app = coolifyRequests[0]!.body!;
    assert.deepEqual([app.project_uuid, app.server_uuid, app.github_app_uuid, app.git_repository, app.build_pack],
      ["proj-cfg", "srv-cfg", "gh-app-1", "octo/intern", "dockercompose"]);
    assert.equal(r.result!.coolify_url, `${coolifyUrl}/project/proj-cfg/environment/env-proj-cfg/application/app-private`);
  });

  test("--coolify without credentials: hint, project still created", async () => {
    const r = await run(["--name", "nocool", "--template", "web", "--coolify", "--json"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.result!.ok, true);
    assert.equal(r.result!.coolify_url, null);
    assert.match(r.result!.warnings.join("\n"), /COOLIFY_URL, COOLIFY_TOKEN fehlt/);
  });

  test("--coolify with private repo but no GitHub App: hint", async () => {
    const r = await run(["--name", "nocool2", "--template", "web", "--coolify", "--json"], {
      env: { COOLIFY_URL: coolifyUrl, COOLIFY_TOKEN: "cool-token" },
    });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.result!.warnings.join("\n"), /COOLIFY_GITHUB_APP_UUID/);
  });

  test("--no-github: local repo only, no gh calls, repo fields stripped from .asc-feedback.json", async () => {
    const home = newHome();
    const base = join(home, "projects");
    const r = await run(["--name", "offline", "--template", "ios", "--bundle-id", "com.example.offline", "--no-github", "--dir", base, "--json"], { home });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.calls, []);
    const dir = join(base, "offline");
    assert.equal(r.result!.dir, dir);
    assert.equal(r.result!.repo, null);
    assert.equal(r.result!.url, null);
    assert.equal(r.result!.project_url, null);
    const asc = JSON.parse(readFileSync(join(dir, ".asc-feedback.json"), "utf8"));
    assert.equal(asc.github.repo, undefined);
    assert.equal(asc.github.project.owner, undefined);
    assert.equal(git(dir, "rev-list", "--count", "HEAD"), "1");
    assert.equal(git(dir, "remote"), "");
  });

  test("--dry-run: nothing is created", async () => {
    const home = newHome();
    const r = await run(["--name", "plan", "--template", "web", "--dry-run", "--json"], { home });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.result, {
      ok: true, dry_run: true, dir: join(home, "dev", "plan"), repo: "octo/plan", url: "https://github.com/octo/plan",
      project_url: null, coolify_url: null, warnings: [],
    });
    assert.ok(!existsSync(join(home, "dev", "plan")));
    assert.deepEqual(ghCmds(r), ["api user"]);
  });

  test("existing non-empty directory → error, directory untouched", async () => {
    const home = newHome();
    const dir = join(home, "dev", "taken");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "keep.txt"), "x");
    const r = await run(["--name", "taken", "--json"], { home });
    assert.notEqual(r.code, 0);
    assert.equal(r.result!.ok, false);
    assert.match(r.result!.error ?? "", /existiert bereits/);
    assert.deepEqual(readdirSync(dir), ["keep.txt"]);
    assert.ok(!ghCmds(r).includes("repo create"));
  });

  test("existing empty directory is used", async () => {
    const home = newHome();
    mkdirSync(join(home, "dev", "empty"), { recursive: true });
    const r = await run(["--name", "empty", "--no-github", "--json"], { home });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(existsSync(join(home, "dev", "empty", "AGENTS.md")));
  });

  test("invalid names → error without side effects", async () => {
    for (const name of ["bad name", "x.git", "-x", ".hidden", "a/b", "ü", "x".repeat(101)]) {
      const home = newHome();
      const r = await run(["--name", name, "--json"], { home });
      assert.notEqual(r.code, 0, name);
      assert.equal(r.result!.ok, false, name);
      assert.match(r.result!.error ?? "", /Ungültiger Name/, name);
      assert.deepEqual(r.calls, [], name);
      assert.ok(!existsSync(join(home, "dev")), name);
    }
  });

  test("other usage errors: missing name, unknown template/option, invalid bundle id", async () => {
    const cases: [string[], RegExp][] = [
      [["--json"], /--name fehlt/],
      [["--name", "x", "--template", "android", "--json"], /Unbekannte Vorlage/],
      [["--name", "x", "--frobnicate", "--json"], /Unbekannte Option/],
      [["--name", "x", "--template", "ios", "--bundle-id", "com.x/../y", "--no-github", "--json"], /Ungültige Bundle-ID/],
      [["--name", "--json"], /braucht einen Wert/],
    ];
    for (const [args, error] of cases) {
      const r = await run(args);
      assert.notEqual(r.code, 0, args.join(" "));
      assert.equal(r.result!.ok, false, args.join(" "));
      assert.match(r.result!.error ?? "", error);
    }
  });

  test("existing GitHub repo → error before anything is written", async () => {
    const home = newHome();
    const r = await run(["--name", "dup", "--json"], { home, env: { GH_STUB_EXISTING: "octo/dup" } });
    assert.notEqual(r.code, 0);
    assert.match(r.result!.error ?? "", /octo\/dup existiert bereits/);
    assert.ok(!existsSync(join(home, "dev", "dup")));
  });

  test("gh repo create fails → error, local directory removed", async () => {
    const home = newHome();
    const r = await run(["--name", "boom", "--json"], { home, env: { GH_STUB_FAIL: "repo-create" } });
    assert.notEqual(r.code, 0);
    assert.match(r.result!.error ?? "", /gh repo create fehlgeschlagen: HTTP 422/);
    assert.ok(!existsSync(join(home, "dev", "boom")));
  });

  test("board creation fails → ok with warning, no project_url", async () => {
    const r = await run(["--name", "noscope", "--template", "ios", "--bundle-id", "com.example.noscope", "--json"], {
      env: { GH_STUB_FAIL: "project-create" },
    });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.result!.ok, true);
    assert.equal(r.result!.project_url, null);
    assert.match(r.result!.warnings.join("\n"), /gh auth refresh -s project/);
    assert.equal(JSON.parse(readFileSync(join(r.result!.dir, ".asc-feedback.json"), "utf8")).github.project.number, undefined);
  });

  test("no git identity: falls back to the GitHub noreply address for this repo only", async () => {
    const r = await run(["--name", "anon", "--json"], { identity: false });
    assert.equal(r.code, 0, r.stderr);
    const dir = r.result!.dir;
    assert.equal(git(dir, "config", "--local", "user.email"), "4242+octo@users.noreply.github.com");
    assert.equal(git(dir, "log", "-1", "--format=%an"), "Octo Cat");
  });

  test("without --json: human summary, no MOONPOOL_RESULT", async () => {
    const r = await run(["--name", "human", "--no-github"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.result, null);
    assert.match(r.stdout, /==> Fertig: /);
  });
});
