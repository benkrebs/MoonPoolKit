import assert from "node:assert/strict";
import { test } from "node:test";
import type { PaneInfo, PaneStats } from "../api/types.ts";
import {
  buildTabs,
  expandHome,
  groupWorkspaces,
  matches,
  metricsFor,
  newItems,
  sortTabs,
  statusCounts,
  sumTotals,
  suggestedAgentName,
  tabStatus,
  tabTitle,
  tildePath,
  type PaneRow,
} from "./spaces-model.ts";

function row(id: string, ws: number, tab: number, extra: Partial<PaneInfo> = {}, stats?: PaneStats, session = "main"): PaneRow {
  return {
    session,
    pane: { pane_id: id, workspace_id: `w${ws}`, tab_id: `t${ws}-${tab}`, ...extra },
    tab: { tab_id: `t${ws}-${tab}`, workspace_id: `w${ws}`, number: tab, label: String(tab) },
    workspace: { workspace_id: `w${ws}`, number: ws, label: `WS${ws}` },
    stats,
  };
}

function usage(total: number, cost: number | null, context: number | null): PaneStats {
  return { last_activity: total, usage: { agent: "claude", model: null, input: 0, output: 0, cache_read: 0, cache_write: 0, total, cost, context, updated_at: 0 } };
}

test("buildTabs groups panes by tab in first-seen order", () => {
  const tabs = buildTabs([row("a", 1, 1), row("b", 1, 1), row("c", 1, 2), row("d", 2, 1)], ["main"]);
  assert.deepEqual(tabs.map((t) => t.panes.map((p) => p.pane.pane_id)), [["a", "b"], ["c"], ["d"]]);
});

test("tab title prefers non-numeric label, else first pane title", () => {
  const [t] = buildTabs([row("a", 1, 1, { terminal_title: "claude: fix bug" })], ["main"]);
  assert.equal(tabTitle(t!), "claude: fix bug");
  t!.tab = { ...t!.tab!, label: "Backend" };
  assert.equal(tabTitle(t!), "Backend");
});

test("tabStatus picks the most urgent agent status", () => {
  const [t] = buildTabs([row("a", 1, 1, { agent: "claude", agent_status: "working" }), row("b", 1, 1, { agent: "codex", agent_status: "blocked" }), row("c", 1, 1, { agent_status: "done" })], ["main"]);
  assert.equal(tabStatus(t!), "blocked");
});

test("sumTotals sums tokens and cost, keeps max context", () => {
  const t = sumTotals([row("a", 1, 1, {}, usage(100, 0.5, 2000)), row("b", 1, 1, {}, usage(50, null, 9000)), row("c", 1, 1)]);
  assert.deepEqual(t, { total: 150, cost: 0.5, context: 9000, count: 2 });
});

test("matches filters by status and all search words", () => {
  const r = row("p1", 1, 1, { agent: "claude", agent_status: "working", cwd: "/Users/x/dev/MoonPool" });
  assert.equal(matches(r, "", "working"), true);
  assert.equal(matches(r, "", "done"), false);
  assert.equal(matches(r, "moonpool claude", null), true);
  assert.equal(matches(r, "moonpool codex", null), false);
  assert.equal(matches(row("p2", 1, 1, { agent_status: "working" }), "", "working"), false);
});

test("sortTabs: status, tokens, name and herdr fallback", () => {
  const tabs = buildTabs(
    [
      row("a", 1, 1, { agent: "x", agent_status: "working", terminal_title: "b" }, usage(10, null, null)),
      row("b", 1, 2, { agent: "x", agent_status: "blocked", terminal_title: "c" }, usage(30, null, null)),
      row("c", 2, 1, { terminal_title: "a" }, usage(20, null, null)),
    ],
    ["main"],
  );
  const ids = (list: typeof tabs): string[] => list.map((t) => t.panes[0]!.pane.pane_id);
  assert.deepEqual(ids(sortTabs(tabs, "herdr")), ["a", "b", "c"]);
  assert.deepEqual(ids(sortTabs(tabs, "status")), ["b", "a", "c"]);
  assert.deepEqual(ids(sortTabs(tabs, "tokens", metricsFor(tabs, "tokens", () => undefined))), ["b", "c", "a"]);
  assert.deepEqual(ids(sortTabs(tabs, "name")), ["c", "a", "b"]);
  assert.deepEqual(ids(sortTabs(tabs, "activity", metricsFor(tabs, "activity", () => undefined))), ["b", "c", "a"]);
  const recent = metricsFor(tabs, "recent", (k) => (k === "main|c" ? 5 : undefined));
  assert.deepEqual(ids(sortTabs(tabs, "recent", recent)), ["c", "a", "b"]);
});

test("groupWorkspaces keeps the position of the best tab", () => {
  const tabs = buildTabs([row("a", 1, 1), row("b", 2, 1), row("c", 1, 2)], ["main"]);
  const groups = groupWorkspaces([tabs[1]!, tabs[0]!, tabs[2]!]);
  assert.deepEqual(groups.map((g) => [g.workspace?.label, g.tabs.length]), [["WS2", 1], ["WS1", 2]]);
});

test("statusCounts counts agent panes only", () => {
  const c = statusCounts([row("a", 1, 1, { agent: "x", agent_status: "working" }), row("b", 1, 1, { agent_status: "working" }), row("c", 1, 1, { agent: "y", agent_status: "done" })]);
  assert.deepEqual(c, { working: 1, blocked: 0, done: 1, idle: 0 });
});

test("newItems matches repo/app paths", () => {
  const notices = { github: [{ paths: ["/a"], new: [1, 2] }, { paths: ["/b"], new: [1] }], feedback: [{ paths: ["/a"], new: [1] }] };
  assert.equal(newItems(notices, new Set(["/a"])), 3);
  assert.equal(newItems(notices, new Set(["/c"])), 0);
  assert.equal(newItems(null, new Set(["/a"])), 0);
});

test("home helpers", () => {
  assert.equal(expandHome("~/dev", "/Users/x"), "/Users/x/dev");
  assert.equal(expandHome("~", "/Users/x"), "/Users/x");
  assert.equal(tildePath("/Users/x/dev", "/Users/x"), "~/dev");
  assert.equal(tildePath("/opt", "/Users/x"), "/opt");
  assert.match(suggestedAgentName("claude"), /^claude-[a-z2-9]{4}$/);
});
