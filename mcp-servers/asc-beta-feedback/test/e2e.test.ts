import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { AnthropicAnalyzer, HeuristicAnalyzer } from "../src/analyze.ts";
import { createContext, deleteFeedback, listFeedback, sync } from "../src/pipeline.ts";
import type { FetchLike } from "../src/types.ts";
import { TEST_PRIVATE_KEY, textCrash } from "./fixtures.ts";

// Isolate from the developer's real secrets (~/.config/moonpool/secrets.env, ~/.config/asc-feedback/.env).
process.env.HOME = mkdtempSync(join(tmpdir(), "asc-feedback-home-"));
delete process.env.MOONPOOL_SECRETS_FILE;
delete process.env.ASC_FEEDBACK_ENV_FILE;
process.env.ASC_KEY_ID = "KEY";
process.env.ASC_ISSUER_ID = "ISS";
process.env.ASC_PRIVATE_KEY = TEST_PRIVATE_KEY;

const ASC = "https://asc.test";
const GH = "https://gh.test";

interface FakeIssue {
  number: number;
  node_id: string;
  title: string;
  body: string;
  state: "open" | "closed";
  labels: { name: string }[];
  html_url: string;
  type?: string;
}

function submission(id: string, kind: "screenshot" | "crash", date: string, comment?: string, screenshots = 0) {
  return {
    type: kind === "crash" ? "betaFeedbackCrashSubmissions" : "betaFeedbackScreenshotSubmissions",
    id,
    attributes: {
      createdDate: date,
      comment: comment ?? null,
      email: "tester@example.com",
      deviceModel: "iPhone15,2",
      osVersion: "18.1",
      devicePlatform: "IOS",
      locale: "de-DE",
      screenshots: Array.from({ length: screenshots }, (_, i) => ({ url: `https://img.test/${id}/${i}.png`, width: 1179, height: 2556 })),
    },
    relationships: { build: { data: { type: "builds", id: "build-1" } }, tester: { data: { type: "betaTesters", id: "t1" } } },
  };
}

/** In-memory App Store Connect + GitHub (REST/GraphQL) + screenshot CDN. */
function createFakeWorld() {
  const issues: FakeIssue[] = [];
  const labels = new Set(["bug"]);
  const refs = new Map<string, string>();
  const files = new Map<string, string>();
  const projectItems: { content: string; status?: string }[] = [];
  const calls: string[] = [];

  const screenshots = [
    submission("s1", "screenshot", "2026-11-01T10:00:00Z", "Der Speichern-Button funktioniert nicht", 1),
    submission("s2", "screenshot", "2026-11-02T10:00:00Z", "Es wäre schön, wenn es einen Dark Mode gäbe"),
    submission("s3", "screenshot", "2026-11-03T10:00:00Z", undefined, 1),
  ];
  const crashes = [
    submission("c1", "crash", "2026-11-04T10:00:00Z"),
    submission("c2", "crash", "2026-11-05T10:00:00Z", "Beim Öffnen des Profils"),
  ];
  const crashLogs: Record<string, string> = { c1: textCrash(), c2: textCrash({ addr: "0x0000000104aa0000", line: 50 }) };

  const json = (v: unknown, status = 200) =>
    new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

  const fetch: FetchLike = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push(`${method} ${url.host}${url.pathname}`);

    if (url.origin === "https://img.test") {
      return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": "image/png" } });
    }

    if (url.origin === ASC) {
      assert.match(String(new Headers(init.headers).get("authorization")), /^Bearer ey/);
      const p = url.pathname;
      if (p === "/v1/apps") return json({ data: [{ type: "apps", id: "app-1", attributes: { name: "Demo", bundleId: "com.acme.demo" } }] });
      if (p === "/v1/builds/build-1") {
        return json({
          data: { type: "builds", id: "build-1", attributes: { version: "45" } },
          included: [{ type: "preReleaseVersions", id: "pre-1", attributes: { version: "1.2" } }],
        });
      }
      const list = (items: ReturnType<typeof submission>[]) => {
        assert.equal(url.searchParams.get("sort"), "-createdDate");
        return json({ data: [...items].reverse(), included: [{ type: "builds", id: "build-1", attributes: { version: "45" } }], links: {} });
      };
      const del = p.match(/^\/v1\/(betaFeedbackScreenshotSubmissions|betaFeedbackCrashSubmissions)\/(\w+)$/);
      if (del && method === "DELETE") {
        const list = del[1] === "betaFeedbackCrashSubmissions" ? crashes : screenshots;
        const index = list.findIndex((f) => f.id === del[2]);
        if (index < 0) return json({ errors: [{ title: "Not found" }] }, 404);
        list.splice(index, 1);
        return new Response(null, { status: 204 });
      }
      if (p === "/v1/apps/app-1/betaFeedbackScreenshotSubmissions") return list(screenshots);
      if (p === "/v1/apps/app-1/betaFeedbackCrashSubmissions") return list(crashes);
      const log = p.match(/^\/v1\/betaFeedbackCrashSubmissions\/(\w+)\/crashLog$/);
      if (log) return json({ data: { type: "betaCrashLogs", id: `log-${log[1]}`, attributes: { logText: crashLogs[log[1]!] } } });
      return json({ errors: [{ title: "Not found", detail: p }] }, 404);
    }

    if (url.origin === GH) {
      const p = url.pathname;
      if (p === "/graphql") {
        const q: string = body.query;
        if (q.includes("projectsV2(first: 20)")) {
          return json({
            data: {
              repository: {
                projectsV2: {
                  nodes: [
                    {
                      id: "proj-1",
                      number: 4,
                      title: "Demo Roadmap",
                      url: "https://github.com/users/acme/projects/4",
                      closed: false,
                      fields: {
                        nodes: [
                          {},
                          { id: "status-field", name: "Status", options: [{ id: "opt-todo", name: "Todo" }, { id: "opt-backlog", name: "Backlog" }] },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          });
        }
        if (q.includes("addProjectV2ItemById")) {
          projectItems.push({ content: body.variables.content });
          return json({ data: { addProjectV2ItemById: { item: { id: `item-${projectItems.length}` } } } });
        }
        if (q.includes("updateProjectV2ItemFieldValue")) {
          const idx = Number(String(body.variables.item).split("-")[1]) - 1;
          assert.equal(body.variables.field, "status-field");
          projectItems[idx]!.status = body.variables.option;
          return json({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: body.variables.item } } } });
        }
        throw new Error(`unexpected graphql: ${q}`);
      }
      const repo = "/repos/acme/demo";
      if (p === `${repo}/issues` && method === "GET") {
        const label = url.searchParams.get("labels");
        return json(issues.filter((i) => i.labels.some((l) => l.name === label)));
      }
      if (p === `${repo}/issues` && method === "POST") {
        const n = issues.length + 1;
        const issue: FakeIssue = {
          number: n,
          node_id: `I_${n}`,
          title: body.title,
          body: body.body,
          state: "open",
          labels: body.labels.map((name: string) => ({ name })),
          html_url: `https://github.com/acme/demo/issues/${n}`,
          type: body.type,
        };
        for (const l of body.labels) assert.ok(labels.has(l), `label ${l} must exist before use`);
        issues.push(issue);
        return json(issue, 201);
      }
      const issueMatch = p.match(new RegExp(`^${repo}/issues/(\\d+)(/comments)?$`));
      if (issueMatch) {
        const issue = issues[Number(issueMatch[1]) - 1]!;
        if (issueMatch[2]) return json({ id: 1, body: body.body }, 201);
        if (method === "PATCH") issue.body = body.body;
        return json(issue);
      }
      const label = p.match(new RegExp(`^${repo}/labels/(.+)$`));
      if (label) return labels.has(decodeURIComponent(label[1]!)) ? json({ name: label[1] }) : json({ message: "Not Found" }, 404);
      if (p === `${repo}/labels`) {
        labels.add(body.name);
        return json(body, 201);
      }
      const ref = p.match(new RegExp(`^${repo}/git/ref/heads/(.+)$`));
      if (ref) return refs.has(ref[1]!) ? json({ object: { sha: refs.get(ref[1]!) } }) : json({ message: "Not Found" }, 404);
      if (p === `${repo}/git/trees`) return json({ sha: "tree-sha" }, 201);
      if (p === `${repo}/git/commits`) {
        assert.deepEqual(body.parents, []);
        return json({ sha: "commit-sha" }, 201);
      }
      if (p === `${repo}/git/refs`) {
        refs.set(body.ref.replace("refs/heads/", ""), body.sha);
        return json({}, 201);
      }
      const content = p.match(new RegExp(`^${repo}/contents/(.+)$`));
      if (content && method === "PUT") {
        assert.ok(refs.has(body.branch), "asset branch must exist");
        if (files.has(content[1]!)) return json({ message: "sha wasn't supplied" }, 422);
        files.set(content[1]!, body.content);
        return json({}, 201);
      }
      throw new Error(`unexpected GitHub call ${method} ${p}`);
    }
    throw new Error(`unexpected fetch ${url}`);
  };

  return { fetch, issues, labels, refs, files, projectItems, calls, screenshots, crashes };
}

let projectDir: string;
let stateDir: string;
beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), "ascfb-e2e-"));
  stateDir = mkdtempSync(join(tmpdir(), "ascfb-state-"));
  writeFileSync(join(projectDir, ".asc-feedback.json"), JSON.stringify({ app: { bundleId: "com.acme.demo" }, github: { repo: "acme/demo" } }));
});

const ctxFor = (world: ReturnType<typeof createFakeWorld>, analyzer = new HeuristicAnalyzer()) =>
  createContext(projectDir, undefined, {
    fetch: world.fetch,
    ascBaseUrl: ASC,
    githubBaseUrl: GH,
    githubToken: "test-token",
    analyzer,
    stateDir,
    log: () => {},
  });

test("sync: creates typed issues, groups crashes, fills backlog, is idempotent", async () => {
  const world = createFakeWorld();
  const report = await sync(ctxFor(world));

  const byAction = (a: string) => report.results.filter((r) => r.action === a);
  assert.equal(byAction("error").length, 0, JSON.stringify(byAction("error")));
  assert.equal(byAction("created").length, 3);
  assert.equal(byAction("occurrence").length, 1);
  assert.equal(byAction("skipped").length, 1);

  // chronological: s1 (fix), s2 (feature), c1 (crash); c2 grouped into c1; s3 (no comment) skipped
  const [bug, feature, crash] = world.issues;
  assert.deepEqual(bug!.labels.map((l) => l.name), ["beta-feedback", "bug"]);
  assert.deepEqual(feature!.labels.map((l) => l.name), ["beta-feedback", "feature-request"]);
  assert.deepEqual(crash!.labels.map((l) => l.name), ["beta-feedback", "bug", "crash"]);
  assert.match(crash!.title, /^Crash: EXC_BAD_ACCESS/);
  assert.match(crash!.body, /`c1`[\s\S]*`c2`[\s\S]*<!-- occurrences:end -->/);
  assert.match(crash!.body, /<!-- asc-feedback:crash:c2 -->/);
  assert.doesNotMatch(bug!.body, /tester@example.com/);

  // screenshot + crash log committed to the orphan asset branch and referenced in the issue
  assert.ok(world.refs.has("beta-feedback-assets"));
  assert.ok(world.files.has("feedback/2026-11/s1/screenshot-1.png"));
  assert.ok(world.files.has("feedback/2026-11/c1/crash.log"));
  assert.match(bug!.body, /blob\/beta-feedback-assets\/feedback\/2026-11\/s1\/screenshot-1\.png\?raw=true/);

  // all new issues in the project, status = Backlog
  assert.deepEqual(world.projectItems, [
    { content: "I_1", status: "opt-backlog" },
    { content: "I_2", status: "opt-backlog" },
    { content: "I_3", status: "opt-backlog" },
  ]);

  // second run: nothing new (markers in issues + skipped state)
  const again = await sync(ctxFor(world));
  assert.equal(again.results.length, 0);
  assert.equal(world.issues.length, 3);
});

test("delete: removes imported feedback in App Store Connect, keeps the rest", async () => {
  const world = createFakeWorld();
  await sync(ctxFor(world));
  // s3 was skipped (no comment): not imported, so it stays unless forced.
  const results = await deleteFeedback(ctxFor(world), { imported: true });
  assert.deepEqual(
    results.map((r) => [r.feedbackId, r.deleted]).sort(),
    [["c1", true], ["c2", true], ["s1", true], ["s2", true]],
  );
  assert.deepEqual(world.screenshots.map((f) => f.id), ["s3"]);
  assert.deepEqual(world.crashes.map((f) => f.id), []);
  const refused = await deleteFeedback(ctxFor(world), { ids: ["s3", "nope"] });
  assert.deepEqual(refused.map((r) => [r.feedbackId, r.deleted, r.error]), [
    ["s3", false, "not imported as a GitHub issue yet (use --force)"],
    ["nope", false, "not found"],
  ]);
  const forced = await deleteFeedback(ctxFor(world), { ids: ["s3"], force: true });
  assert.deepEqual(forced.map((r) => [r.feedbackId, r.deleted]), [["s3", true]]);
});

test("sync --id: only the chosen feedback, skipped items included when chosen", async () => {
  const world = createFakeWorld();
  // s3 (no comment) would be skipped by a full sync; chosen explicitly it is evaluated again.
  const report = await sync(ctxFor(world), { ids: ["s2", "s3"] });
  assert.deepEqual(report.results.map((r) => r.feedbackId).sort(), ["s2", "s3"]);
  assert.equal(world.issues.length, 1);
  const rest = await sync(ctxFor(world), { ids: ["s2", "nope"] });
  assert.equal(rest.results.length, 0, "already imported / unknown ids are ignored");
});

test("list --crash: crash items carry log and analysis, screenshots stay as they are", async () => {
  const world = createFakeWorld();
  const plain = await listFeedback(ctxFor(world));
  assert.ok(plain.every((f) => f.crash === undefined && f.crashLog === undefined));
  const items = await listFeedback(ctxFor(world), { crash: true });
  const crash = items.find((f) => f.id === "c2")!;
  assert.match(crash.crash!.headline, /^EXC_BAD_ACCESS/);
  assert.match(crash.crashLog!, /Exception Type/);
  assert.equal(crash.crash!.signature, items.find((f) => f.id === "c1")!.crash!.signature, "same crash, same signature");
  assert.ok(items.filter((f) => f.kind === "screenshot").every((f) => f.crash === undefined));
});

test("sync --dry-run writes nothing", async () => {
  const world = createFakeWorld();
  const report = await sync(ctxFor(world), { dryRun: true });
  assert.deepEqual(report.results.map((r) => r.action), ["created", "created", "skipped", "created", "occurrence"]);
  assert.equal(world.issues.length, 0);
  assert.equal(world.projectItems.length, 0);
  assert.ok(!world.calls.some((c) => /^(POST|PUT|PATCH) gh\.test\/repos/.test(c)), world.calls.join("\n"));
});

test("Anthropic analyser: tool-use result, images, duplicate detection", async () => {
  const world = createFakeWorld();
  interface LlmRequest {
    system: string;
    tool_choice: { name: string };
    messages: { content: { type: string }[] }[];
  }
  const requests: LlmRequest[] = [];
  const anthropicFetch: FetchLike = async (input, init) => {
    if (String(input).startsWith("https://llm.test")) {
      const request: LlmRequest = JSON.parse(String(init?.body));
      requests.push(request);
      const isS2 = JSON.stringify(request).includes("Dark Mode");
      return new Response(
        JSON.stringify({
          content: [
            {
              type: "tool_use",
              name: "record_triage",
              input: isS2
                ? { type: "feature", title: "Dark Mode unterstützen", summary: "Tester wünscht Dark Mode.", severity: "low", duplicateOf: 1 }
                : { type: "fix", title: "Speichern-Button reagiert nicht", summary: "Tippen auf Speichern hat keine Wirkung.", severity: "high", area: "Editor", stepsToReproduce: ["Eintrag öffnen", "Speichern tippen"] },
            },
          ],
        }),
      );
    }
    return world.fetch(input, init);
  };
  const deps = { fetch: anthropicFetch, ascBaseUrl: ASC, githubBaseUrl: GH, githubToken: "t", stateDir, log: () => {} };
  const analyzer = new AnthropicAnalyzer(createContext(projectDir, undefined, deps).cfg, "sk-test", {
    fetch: anthropicFetch,
    baseUrl: "https://llm.test",
  });
  const report = await sync(createContext(projectDir, undefined, { ...deps, analyzer }), { kinds: ["screenshot"], limit: 2 });
  assert.deepEqual(report.results.map((r) => r.action), ["created", "occurrence"]);
  assert.equal(world.issues.length, 1);
  assert.equal(world.issues[0]!.title, "Speichern-Button reagiert nicht");
  assert.match(world.issues[0]!.body, /1\. Eintrag öffnen/);
  assert.match(world.issues[0]!.body, /<!-- asc-feedback:screenshot:s2 -->/);
  assert.equal(requests[0]!.tool_choice.name, "record_triage");
  assert.equal(requests[0]!.messages[0]!.content[0]!.type, "image"); // screenshot sent to the model
  assert.match(requests[1]!.system, /#1 Speichern-Button reagiert nicht/); // open issues offered for dedupe
});
