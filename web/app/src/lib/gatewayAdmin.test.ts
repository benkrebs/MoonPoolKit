import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bytesToBase64,
  commitsAhead,
  errorLine,
  exclusiveSet,
  expectedCommands,
  installableMissing,
  isAccountCredential,
  isExclusive,
  isSelected,
  isValidBundleId,
  isValidKeyFileName,
  isValidProjectName,
  isValidSecretKey,
  missingRequired,
  repoWebUrl,
  toggleSelection,
  uptimeText,
  type SetupSelectLike,
  type SetupStepLike,
} from "./gatewayAdmin.ts";

const tools: SetupSelectLike = {
  group: "tools",
  mode: "many",
  options: [
    { tool: "docker", group: "container" },
    { tool: "orbstack", group: "container" },
    { tool: "xcodegen", group: "dev" },
  ],
  groups: [{ id: "container", mode: "one" }],
};

const agents: SetupSelectLike = { group: "agents", mode: "many", options: [{ tool: "omp" }, { tool: "claude" }] };

test("exclusive sets follow one-groups and single selects", () => {
  assert.deepEqual([...exclusiveSet(tools, "docker")].sort(), ["docker", "orbstack"]);
  assert.equal(isExclusive(tools, "xcodegen"), false);
  assert.equal(exclusiveSet({ group: "x", mode: "one", options: [{ tool: "a" }, { tool: "b" }] }, "a").size, 2);
  assert.equal(isExclusive(agents, "omp"), false);
});

test("toggling selection", () => {
  const empty = { agents: ["omp"], tools: [] as string[] };
  let next = toggleSelection(empty, tools, "docker");
  assert.deepEqual(next.tools, ["docker"]);
  next = toggleSelection(next, tools, "orbstack");
  assert.deepEqual(next.tools, ["orbstack"]);
  next = toggleSelection(next, tools, "orbstack");
  assert.deepEqual(next.tools, []);
  next = toggleSelection(next, tools, "xcodegen");
  assert.deepEqual(next.tools, ["xcodegen"]);
  assert.deepEqual(next.agents, ["omp"]);
  next = toggleSelection(next, agents, "claude");
  assert.deepEqual(next.agents, ["omp", "claude"]);
  assert.equal(isSelected(next, agents, "claude"), true);
  next = toggleSelection(next, agents, "omp");
  assert.deepEqual(next.agents, ["claude"]);
});

const steps: SetupStepLike[] = [
  {
    id: "basics",
    items: [
      { id: "node", ok: true, command: "brew install node", action: { kind: "tool", tool: "node" } },
      { id: "git", ok: false, command: "brew install git", action: { kind: "tool", tool: "git" } },
      { id: "brew", ok: false, command: null, action: { kind: "terminal", command: "x" } },
    ],
  },
  {
    id: "kit",
    items: [
      { id: "kit", ok: false, command: "git clone …", action: { kind: "kit", id: "kit", op: "install" } },
      { id: "gh", ok: false, optional: true, action: { kind: "secret", keys: [] } },
    ],
  },
];

test("installable missing + expected commands", () => {
  assert.deepEqual(installableMissing(steps).map((i) => i.id), ["git", "kit"]);
  assert.deepEqual(installableMissing(steps, { step: "kit" }).map((i) => i.id), ["kit"]);
  assert.deepEqual(expectedCommands(steps), { git: "brew install git", kit: "git clone …" });
  assert.deepEqual(expectedCommands(steps, { items: ["kit"] }), { kit: "git clone …" });
  assert.equal(missingRequired(steps), 3);
});

test("secret keys", () => {
  assert.equal(isValidSecretKey("MY_KEY_1"), true);
  assert.equal(isValidSecretKey("my_key"), false);
  assert.equal(isValidSecretKey("1KEY"), false);
  assert.equal(isAccountCredential("CLAUDE_AI_TOKEN"), true);
  assert.equal(isAccountCredential("ANTHROPIC_API_KEY"), false);
  assert.equal(isValidKeyFileName("AuthKey_ABC.p8"), true);
  assert.equal(isValidKeyFileName("../x"), false);
  assert.equal(isValidKeyFileName("a..b"), false);
});

test("error line parsing", () => {
  assert.equal(errorLine("Zeile 12: Unerwartetes Zeichen"), 12);
  assert.equal(errorLine("Line 3: bad"), 3);
  assert.equal(errorLine("invalid"), null);
  assert.equal(errorLine(null), null);
});

test("kit helpers", () => {
  assert.equal(commitsAhead("v0.1.0-3-gabc1234"), 3);
  assert.equal(commitsAhead("v0.1.0"), null);
  assert.equal(repoWebUrl("https://github.com/a/b.git"), "https://github.com/a/b");
  assert.equal(repoWebUrl("git@github.com:a/b.git"), "https://github.com/a/b");
  assert.equal(repoWebUrl("/Users/x/repo"), null);
});

test("base64 + validation + uptime", () => {
  assert.equal(bytesToBase64(new TextEncoder().encode("hello")), "aGVsbG8=");
  assert.equal(isValidProjectName("my-app"), true);
  assert.equal(isValidProjectName("my app"), false);
  assert.equal(isValidBundleId("de.example.app"), true);
  assert.equal(isValidBundleId("app"), false);
  assert.equal(uptimeText(90061), "1 d 1 h");
  assert.equal(uptimeText(3720), "1 h 2 min");
  assert.equal(uptimeText(42), "42 s");
});
