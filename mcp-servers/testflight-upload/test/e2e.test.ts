import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { AscClient } from "../src/asc.ts";
import { distribute } from "../src/distribute.ts";
import { getJob, startJob } from "../src/jobs.ts";
import { upload } from "../src/pipeline.ts";
import { creds, fakeAsc, fakeExec, files, type Req, tmp, xcodebuildResponder } from "./helpers.ts";

const data = (req: Req) => req.body?.data as Record<string, unknown> | Record<string, unknown>[];

/** Fake ASC with one app; the build becomes VALID after `processingPolls` polls. */
function ascWorld(opts: { processingPolls?: number; groups?: unknown[]; members?: { id: string; email: string }[] } = {}) {
  let polls = 0;
  let groups = opts.groups ?? [];
  return fakeAsc({
    "GET /v1/apps": (_r, u) =>
      u.searchParams.get("filter[bundleId]") === "com.example.app"
        ? { data: [{ type: "apps", id: "app1", attributes: { name: "Example", bundleId: "com.example.app" } }, { type: "apps", id: "app2", attributes: { name: "Ext", bundleId: "com.example.app.ext" } }] }
        : { data: [] },
    "GET /v1/builds": (_r, u) => {
      assert.equal(u.searchParams.get("filter[app]"), "app1");
      polls++;
      if (polls <= (opts.processingPolls ?? 0)) return { data: polls === 1 ? [] : [{ type: "builds", id: "b1", attributes: { version: "42", processingState: "PROCESSING" } }] };
      return {
        data: [{ type: "builds", id: "b1", attributes: { version: "42", processingState: "VALID", usesNonExemptEncryption: null }, relationships: { preReleaseVersion: { data: { id: "v1" } } } }],
        included: [{ type: "preReleaseVersions", id: "v1", attributes: { version: "1.2.0" } }],
      };
    },
    "PATCH /v1/builds/b1": () => ({ data: {} }),
    "GET /v1/builds/b1/betaBuildLocalizations": () => ({ data: [] }),
    "POST /v1/betaBuildLocalizations": () => ({ data: {} }),
    "GET /v1/apps/app1/betaGroups": () => ({ data: groups }),
    "POST /v1/betaGroups": (req) => {
      const g = { type: "betaGroups", id: "g1", attributes: { ...((data(req) as Record<string, unknown>).attributes as object) } };
      groups = [g];
      return { data: g };
    },
    "GET /v1/betaGroups/g1/betaTesters": () => ({ data: (opts.members ?? []).map((m) => ({ type: "betaTesters", id: m.id, attributes: { email: m.email } })) }),
    "DELETE /v1/betaGroups/g1/relationships/betaTesters": () => undefined,
    "GET /v1/users": () => ({
      data: [
        { type: "users", id: "u1", attributes: { username: "dev@x.de", firstName: "Dev", lastName: "Example" } },
        { type: "users", id: "u2", attributes: { username: "other@x.de" } },
      ],
    }),
    "POST /v1/betaTesters": () => ({ data: {} }),
    "POST /v1/betaGroups/g1/relationships/builds": () => undefined,
  });
}

const noSleep = async () => {};

test("distribute: waits for processing, sets compliance + what to test, creates group, adds testers", async () => {
  const { fetch, requests } = ascWorld({ processingPolls: 2 });
  const lines: string[] = [];
  const r = await distribute(new AscClient(creds, { fetch, sleep: noSleep }), {
    bundleId: "com.example.app",
    build: "42",
    group: "Intern",
    testers: ["Dev@x.de", "nobody@x.de"],
    testerMode: "exact",
    whatToTest: "Neuer Login",
    locale: "de-DE",
    usesNonExemptEncryption: false,
    sleep: noSleep,
    log: (l) => lines.push(l),
  });
  assert.equal(r.app.id, "app1");
  assert.equal(r.build.marketingVersion, "1.2.0");
  assert.equal(r.group.created, true);
  assert.equal(r.whatToTest, "created");
  assert.deepEqual(r.testersAdded, ["dev@x.de"]);
  assert.match(r.warnings[0]!, /nobody@x.de is not an App Store Connect user/);
  assert.ok(lines.includes("build 42: NOT_FOUND") && lines.includes("build 42: PROCESSING") && lines.includes("build 42: VALID"));

  const patch = requests.find((q) => q.method === "PATCH")!;
  assert.deepEqual((data(patch) as Record<string, unknown>).attributes, { usesNonExemptEncryption: false });
  const loc = requests.find((q) => q.path === "/v1/betaBuildLocalizations")!;
  assert.deepEqual((data(loc) as Record<string, unknown>).attributes, { locale: "de-DE", whatsNew: "Neuer Login" });
  const group = requests.find((q) => q.method === "POST" && q.path === "/v1/betaGroups")!;
  assert.deepEqual((data(group) as Record<string, unknown>).attributes, { name: "Intern", isInternalGroup: true, hasAccessToAllBuilds: true });
  assert.ok(!requests.some((q) => q.path.endsWith("/relationships/builds")), "group has access to all builds");
});

test("distribute: exact mode removes extra members; existing group without all-builds access gets the build", async () => {
  const { fetch, requests } = ascWorld({
    groups: [{ type: "betaGroups", id: "g1", attributes: { name: "Intern", isInternalGroup: true, hasAccessToAllBuilds: false } }],
    members: [
      { id: "t1", email: "dev@x.de" },
      { id: "t2", email: "stranger@x.de" },
    ],
  });
  const r = await distribute(new AscClient(creds, { fetch, sleep: noSleep }), {
    bundleId: "com.example.app",
    build: "42",
    group: "Intern",
    testers: ["dev@x.de"],
    testerMode: "exact",
    locale: "de-DE",
    usesNonExemptEncryption: true,
    sleep: noSleep,
  });
  assert.deepEqual(r.testersRemoved, ["stranger@x.de"]);
  assert.deepEqual(r.testersAdded, []);
  assert.deepEqual(data(requests.find((q) => q.method === "DELETE")!), [{ type: "betaTesters", id: "t2" }]);
  assert.deepEqual(data(requests.find((q) => q.path === "/v1/betaGroups/g1/relationships/builds")!), [{ type: "builds", id: "b1" }]);
  assert.ok(!requests.some((q) => q.path === "/v1/users"), "no user lookup when nobody is missing");
});

test("distribute: no testers configured → membership untouched even in exact mode; unknown app fails", async () => {
  const { fetch, requests } = ascWorld({
    groups: [{ type: "betaGroups", id: "g1", attributes: { name: "Intern", isInternalGroup: true, hasAccessToAllBuilds: true } }],
    members: [{ id: "t2", email: "stranger@x.de" }],
  });
  const client = new AscClient(creds, { fetch, sleep: noSleep });
  const base = { build: "42", group: "Intern", testers: [], testerMode: "exact" as const, locale: "de-DE", usesNonExemptEncryption: false, sleep: noSleep };
  await distribute(client, { ...base, bundleId: "com.example.app" });
  assert.ok(!requests.some((q) => q.method === "DELETE" || q.path.includes("betaTesters")));
  await assert.rejects(distribute(client, { ...base, bundleId: "com.unknown" }), /No App Store Connect app with bundle id com.unknown/);
});

test("distribute: processing timeout and failed builds", async () => {
  const stuck = ascWorld({ processingPolls: 1000 });
  const base = { bundleId: "com.example.app", build: "42", group: "Intern", testers: [], testerMode: "add" as const, locale: "de-DE", usesNonExemptEncryption: false, sleep: noSleep };
  await assert.rejects(distribute(new AscClient(creds, { fetch: stuck.fetch }), { ...base, timeoutMs: 90_000, pollMs: 30_000 }), /still PROCESSING after 2 min/);

  const failed = fakeAsc({
    "GET /v1/apps": () => ({ data: [{ type: "apps", id: "app1", attributes: { name: "E", bundleId: "com.example.app" } }] }),
    "GET /v1/builds": () => ({ data: [{ type: "builds", id: "b1", attributes: { version: "42", processingState: "INVALID" } }] }),
  });
  await assert.rejects(distribute(new AscClient(creds, { fetch: failed.fetch }), base), /INVALID/);
});

test("upload pipeline: project detection → archive → upload → distribution (all mocked)", async () => {
  const root = files(tmp(), { "App.xcodeproj/project.pbxproj": "", ".testflight.json": JSON.stringify({ outputDir: "out", testflight: { group: "Intern" } }) });
  const { exec, calls } = fakeExec(xcodebuildResponder());
  const { fetch } = ascWorld();
  const lines: string[] = [];
  const r = await upload(
    { projectDir: root, build: "42", whatToTest: "Test" },
    { exec, fetch, sleep: noSleep, creds, env: { TESTFLIGHT_TESTERS: "dev@x.de" }, log: (l) => lines.push(l) },
  );
  assert.equal(r.project.bundleId, "com.example.app");
  assert.equal(r.build.outDir, join(root, "out", "42"));
  assert.deepEqual(r.distribution?.testersAdded, ["dev@x.de"]);
  assert.deepEqual(
    calls.map((c) => `${c.cmd} ${c.args[0]}`),
    ["xcodebuild -list", "xcodebuild -showBuildSettings", "xcodebuild archive", "xcodebuild -exportArchive"],
  );
  assert.match(lines[0]!, /scheme App · com.example.app · version 1.2.0 \(42\)/);

  const exportOnly = await upload({ projectDir: root, build: "43", upload: false }, { exec, env: {}, log: () => {} });
  assert.equal(exportOnly.distribution, undefined);
  assert.equal(exportOnly.build.uploaded, false);
});

test("background jobs: CLI child writes a result file", async () => {
  const jobsDir = tmp();
  const job = startJob("help", [], tmp(), jobsDir);
  // The job is a detached child process without a handle to await; polling its state file is the real interface.
  for (let i = 0; i < 100 && getJob(job.id, 5, jobsDir).state === "running"; i++) await new Promise((r) => setTimeout(r, 50));
  const done = getJob(job.id, 200, jobsDir);
  assert.equal(done.state, "succeeded");
  assert.match(done.tail, /testflight-upload – archive an Xcode app/);
  assert.throws(() => getJob("../etc", 1, jobsDir), /Invalid job id/);
});

test("MCP server: lists tools and reports missing configuration as tool error", async () => {
  const empty = tmp();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(import.meta.dirname, "..", "src", "server.ts")],
    cwd: empty,
    env: { PATH: process.env.PATH ?? "", HOME: empty, TESTFLIGHT_CONFIG_DIR: join(empty, "cfg"), TESTFLIGHT_CACHE_DIR: join(empty, "cache") },
  });
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      "testflight_apps",
      "testflight_builds",
      "testflight_distribute",
      "testflight_job",
      "testflight_jobs",
      "testflight_status",
      "testflight_upload",
    ]);
    const res = await client.callTool({ name: "testflight_status", arguments: { projectDir: empty } });
    assert.equal(res.isError, true);
    const text = (res.content as { text: string }[])[0]!.text;
    assert.match(text, /No App Store Connect API key configured/);
    assert.match(text, /No Xcode project/);
  } finally {
    await client.close();
  }
});
