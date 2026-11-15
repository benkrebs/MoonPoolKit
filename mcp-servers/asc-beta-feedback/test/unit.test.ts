import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HeuristicAnalyzer, loadPrompt } from "../src/analyze.ts";
import { createAscToken } from "../src/asc.ts";
import { defaultEnvFiles, loadAscCredentials, loadConfig, loadEnvFiles, parseGitHubRemote } from "../src/config.ts";
import { parseCrashLog } from "../src/crash.ts";
import { detectBundleIds } from "../src/init.ts";
import { pickStatus } from "../src/project.ts";
import { appendOccurrence, indexIssues, parseMarkers, renderIssueBody } from "../src/render.ts";
import type { Feedback } from "../src/types.ts";
import { IPS_CRASH, NSEXCEPTION_CRASH, TEST_PRIVATE_KEY, TEST_PUBLIC_KEY, textCrash } from "./fixtures.ts";

const feedback = (over: Partial<Feedback> = {}): Feedback => ({
  id: "fb-1",
  kind: "screenshot",
  createdDate: "2026-11-01T10:00:00Z",
  comment: "Der Speichern-Button funktioniert nicht",
  device: { model: "iPhone15,2", osVersion: "18.1" },
  build: { id: "b1", buildNumber: "45", version: "1.2" },
  screenshots: [],
  ...over,
});

test("JWT is a valid ES256 token with team or individual claims", () => {
  const token = createAscToken({ keyId: "KEY123", issuerId: "iss-1", privateKey: TEST_PRIVATE_KEY }, 1000);
  const [h, p, s] = token.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h!, "base64url").toString()), { alg: "ES256", kid: "KEY123", typ: "JWT" });
  const payload = JSON.parse(Buffer.from(p!, "base64url").toString());
  assert.equal(payload.iss, "iss-1");
  assert.equal(payload.aud, "appstoreconnect-v1");
  assert.equal(payload.exp - payload.iat, 900);
  const ok = verify("sha256", Buffer.from(`${h}.${p}`), { key: createPublicKey(TEST_PUBLIC_KEY), dsaEncoding: "ieee-p1363" }, Buffer.from(s!, "base64url"));
  assert.ok(ok);

  const individual = createAscToken({ keyId: "K", privateKey: TEST_PRIVATE_KEY });
  assert.equal(JSON.parse(Buffer.from(individual.split(".")[1]!, "base64url").toString()).sub, "user");
});

test("text crash: headline, app frames and signature stable across builds", () => {
  const a = parseCrashLog(textCrash());
  const b = parseCrashLog(textCrash({ addr: "0x0000000104aa0000", line: 57 }));
  assert.equal(a.exceptionType, "EXC_BAD_ACCESS (SIGSEGV)");
  assert.equal(a.crashedThread, "0");
  assert.equal(a.headline, "EXC_BAD_ACCESS (SIGSEGV) in DemoApp ProfileViewModel.load()");
  assert.equal(a.signature, b.signature);
  assert.match(a.excerpt, /Thread 0 Crashed:/);
  assert.doesNotMatch(a.excerpt, /__workq_kernreturn/);
});

test("NSException crash uses the last exception backtrace", () => {
  const c = parseCrashLog(NSEXCEPTION_CRASH);
  assert.equal(c.headline, "EXC_CRASH (SIGABRT) in DemoApp CartStore.remove(at:)");
  assert.match(c.excerpt, /Last Exception Backtrace/);
});

test(".ips JSON crash is parsed", () => {
  const c = parseCrashLog(IPS_CRASH);
  assert.equal(c.exceptionType, "EXC_BREAKPOINT (SIGTRAP)");
  assert.equal(c.headline, "EXC_BREAKPOINT (SIGTRAP) in DemoApp SettingsView.save()");
  assert.match(c.excerpt, /Thread 0 Crashed:/);
});

test("render: markers, occurrences, idempotent append", () => {
  const f = feedback();
  const crash = parseCrashLog(textCrash());
  const body = renderIssueBody(
    { ...f, kind: "crash" },
    { type: "fix", title: "t", summary: "Summary text", severity: "high", source: "test" },
    { screenshotUrls: ["https://x/1.png"] },
    { language: "de" },
    crash,
  );
  assert.match(body, /## Zusammenfassung/);
  assert.match(body, /\*\*Schweregrad:\*\* hoch/);
  assert.match(body, /<img src="https:\/\/x\/1.png"/);
  assert.deepEqual(parseMarkers(body), { feedbackIds: ["fb-1"], signature: crash.signature });
  assert.doesNotMatch(body, /@/); // no tester e-mail by default

  const f2 = feedback({ id: "fb-2", kind: "crash", build: { id: "b2", buildNumber: "46", version: "1.2" } });
  const once = appendOccurrence(body, f2, "de");
  assert.equal(appendOccurrence(once, f2, "de"), once);
  assert.deepEqual(parseMarkers(once).feedbackIds, ["fb-1", "fb-2"]);
  assert.ok(once.indexOf("`fb-2`") < once.indexOf("<!-- occurrences:end -->"));

  const index = indexIssues([{ number: 7, nodeId: "n", title: "x", state: "open", body: once, url: "u", labels: [] }]);
  assert.equal(index.byFeedbackId.get("fb-2"), 7);
  assert.equal(index.bySignature.get(crash.signature)?.number, 7);
});

test("heuristic analyser", async () => {
  const h = new HeuristicAnalyzer();
  const run = (comment?: string, kind: Feedback["kind"] = "screenshot") =>
    h.analyze({ feedback: feedback({ comment, kind }), images: [], openIssues: [] });
  assert.equal((await run("Der Speichern-Button funktioniert nicht")).type, "fix");
  assert.equal((await run("Es wäre schön, wenn es einen Dark Mode gäbe")).type, "feature");
  assert.equal((await run("Die Schrift könnte etwas größer sein")).type, "improvement");
  assert.equal((await run(undefined)).type, null);
  assert.equal((await run(undefined, "crash")).type, "fix");
  assert.equal((await run("App stürzt beim Start ab, Datenverlust")).severity, "critical");
});

test("parseGitHubRemote", () => {
  for (const url of ["git@github.com:acme/demo-app.git", "https://github.com/acme/demo-app", "ssh://git@github.com/acme/demo-app.git\n"]) {
    assert.deepEqual(parseGitHubRemote(url), { owner: "acme", name: "demo-app" });
  }
  assert.equal(parseGitHubRemote("https://gitlab.com/a/b.git"), null);
});

test("pickStatus: exact, contains, missing", () => {
  const project = {
    id: "p",
    number: 1,
    title: "Demo",
    url: "u",
    closed: false,
    fields: { nodes: [{}, { id: "f1", name: "Status", options: [{ id: "o1", name: "Todo" }, { id: "o2", name: "📋 Backlog" }] }] },
  };
  assert.equal(pickStatus(project, "status", "Backlog").status?.optionId, "o2");
  assert.equal(pickStatus(project, "Status", "todo").status?.optionId, "o1");
  assert.match(pickStatus(project, "Status", "Inbox").warning ?? "", /no option "Inbox"/);
  assert.match(pickStatus(project, "Lane", "Backlog").warning ?? "", /no single-select field/);
});

test("config: defaults, false project, validation", () => {
  const dir = mkdtempSync(join(tmpdir(), "ascfb-"));
  writeFileSync(join(dir, ".asc-feedback.json"), JSON.stringify({ app: { bundleId: "com.x" }, github: { repo: "a/b", project: false } }));
  mkdirSync(join(dir, "sub"));
  const cfg = loadConfig(join(dir, "sub"));
  assert.equal(cfg.projectDir, dir);
  assert.deepEqual(cfg.repo, { owner: "a", name: "b" });
  assert.equal(cfg.github.project.enabled, false);
  assert.deepEqual(cfg.github.labels.fix, ["bug"]);
  assert.equal(cfg.analysis.language, "de");
  assert.throws(() => loadConfig(dir, { app: { bundleId: undefined, id: undefined }, github: { screenshots: "nope" } }), /screenshots/);
});

test("prompt template variables are filled", () => {
  const dir = mkdtempSync(join(tmpdir(), "ascfb-"));
  const cfg = loadConfig(dir, { app: { bundleId: "com.x" }, github: { repo: "a/b" }, analysis: { context: "Fitness tracker" } });
  const prompt = loadPrompt(cfg, [{ number: 3, title: "Login hängt" }]);
  assert.match(prompt, /in \*\*German\*\*/);
  assert.match(prompt, /#3 Login hängt/);
  assert.match(prompt, /Fitness tracker/);
  assert.doesNotMatch(prompt, /\{\{|^---/m);
});

test("detectBundleIds prefers the app over extensions/tests", () => {
  const dir = mkdtempSync(join(tmpdir(), "ascfb-"));
  mkdirSync(join(dir, "Demo.xcodeproj"));
  writeFileSync(
    join(dir, "Demo.xcodeproj", "project.pbxproj"),
    [
      "PRODUCT_BUNDLE_IDENTIFIER = com.acme.demo.widget;",
      "PRODUCT_BUNDLE_IDENTIFIER = com.acme.demo;",
      "PRODUCT_BUNDLE_IDENTIFIER = com.acme.demo;",
      "PRODUCT_BUNDLE_IDENTIFIER = com.acme.demoTests;",
      'PRODUCT_BUNDLE_IDENTIFIER = "$(BASE_ID).share";',
    ].join("\n"),
  );
  assert.equal(detectBundleIds(dir)[0], "com.acme.demo");
  assert.ok(!detectBundleIds(dir).includes("com.acme.demoTests"));
});

test("defaultEnvFiles: explicit file, MoonPool secrets.env, then ~/.config/asc-feedback/.env", () => {
  assert.deepEqual(defaultEnvFiles({ HOME: "/h" }), ["/h/.config/moonpool/secrets.env", "/h/.config/asc-feedback/.env"]);
  assert.deepEqual(defaultEnvFiles({ HOME: "/h", ASC_FEEDBACK_ENV_FILE: "/x.env", MOONPOOL_SECRETS_FILE: "/s.env" }), [
    "/x.env",
    "/s.env",
    "/h/.config/asc-feedback/.env",
  ]);
});

test("loadEnvFiles: process env > MoonPool secrets.env > tool .env; key aliases come from one source", () => {
  const home = mkdtempSync(join(tmpdir(), "asc-home-"));
  mkdirSync(join(home, ".config", "moonpool", "keys"), { recursive: true });
  mkdirSync(join(home, ".config", "asc-feedback"), { recursive: true });
  writeFileSync(join(home, ".config", "moonpool", "keys", "AuthKey_CENTRAL.p8"), TEST_PRIVATE_KEY);
  writeFileSync(
    join(home, ".config", "moonpool", "secrets.env"),
    "ASC_KEY_ID=CENTRAL\nASC_PRIVATE_KEY_PATH=~/.config/moonpool/keys/AuthKey_CENTRAL.p8\nANTHROPIC_MODEL=central\n",
  );
  writeFileSync(
    join(home, ".config", "asc-feedback", ".env"),
    "ASC_KEY_ID=TOOL\nASC_KEY_PATH=/tool/AuthKey_TOOL.p8\nASC_ISSUER_ID=tool-issuer\nANTHROPIC_MODEL=tool\nANTHROPIC_API_KEY=sk-tool\n",
  );
  const env: NodeJS.ProcessEnv = { HOME: home, ANTHROPIC_API_KEY: "sk-process" };
  assert.equal(loadEnvFiles(undefined, env).length, 2);
  assert.equal(env.ANTHROPIC_API_KEY, "sk-process");
  assert.equal(env.ANTHROPIC_MODEL, "central");
  assert.equal(env.ASC_KEY_ID, "CENTRAL");
  assert.equal(env.ASC_ISSUER_ID, "tool-issuer");
  assert.equal(env.ASC_KEY_PATH, undefined);
  const c = loadAscCredentials(env);
  assert.equal(c.keyId, "CENTRAL");
  assert.equal(c.privateKey, TEST_PRIVATE_KEY);
});

test("loadAscCredentials: ASC_KEY_PATH alias and the MoonPool key directory", () => {
  const home = mkdtempSync(join(tmpdir(), "asc-home-"));
  mkdirSync(join(home, ".config", "moonpool", "keys"), { recursive: true });
  writeFileSync(join(home, "k.p8"), TEST_PRIVATE_KEY);
  writeFileSync(join(home, ".config", "moonpool", "keys", "AuthKey_DDKEY12345.p8"), TEST_PRIVATE_KEY);
  assert.equal(loadAscCredentials({ HOME: home, ASC_KEY_ID: "A", ASC_KEY_PATH: join(home, "k.p8") }).privateKey, TEST_PRIVATE_KEY);
  assert.equal(loadAscCredentials({ HOME: home, ASC_KEY_ID: "DDKEY12345" }).privateKey, TEST_PRIVATE_KEY);
  assert.throws(() => loadAscCredentials({ HOME: home, ASC_KEY_ID: "MISSING" }), /No App Store Connect private key found/);
});
