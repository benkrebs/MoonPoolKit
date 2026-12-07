import { test } from "node:test";
import assert from "node:assert/strict";
import {
  boardColumns,
  DEFAULT_FILTER,
  imageSrc,
  isLocalIssue,
  isRepoAsset,
  issueNumberFromUrl,
  issueQuery,
  labelPillStyle,
  matchesCard,
  matchesIssue,
  matchesText,
  NO_STATUS_ID,
  parseHex,
  pillTextHex,
  prefersDarkText,
  settledOptionIds,
  statusByIssue,
  statusHex,
  type GHIssue,
  type GHProject,
} from "./github-model.ts";

const issue = (over: Partial<GHIssue> = {}): GHIssue => ({
  id: "I1",
  number: 12,
  title: "Crash beim Start",
  state: "open",
  url: "https://github.com/o/r/issues/12",
  labels: [{ name: "bug", color: "d73a4a" }],
  assignees: ["alice"],
  author: "bob",
  comments: 0,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
  images: [],
  ...over,
});

test("issue query", () => {
  assert.deepEqual(issueQuery("/r", DEFAULT_FILTER), { path: "/r", state: "open", limit: "100" });
  assert.deepEqual(issueQuery("/r", { state: "all", labels: ["z", "a"], mine: true, q: "  foo " }, 50), {
    path: "/r",
    state: "all",
    limit: "50",
    labels: "a,z",
    assignee: "@me",
    q: "foo",
  });
});

test("text matching", () => {
  assert.ok(matchesText("", "x", 1, [], []));
  assert.ok(matchesText("#12", "x", 12, [], []));
  assert.ok(matchesText("12", "x", 12, [], []));
  assert.ok(matchesText("crash start", "Crash beim Start", 1, [], []));
  assert.ok(matchesText("BUG", "x", 1, [{ name: "bug", color: "" }], []));
  assert.ok(matchesText("@ali", "x", 1, [], ["alice"]));
  assert.ok(!matchesText("crash nope", "Crash", 1, [], []));
});

test("issue and card matching", () => {
  const f = { ...DEFAULT_FILTER };
  assert.ok(matchesIssue(f, issue(), "alice"));
  assert.ok(!matchesIssue(f, issue({ state: "closed" }), "alice"));
  assert.ok(matchesIssue({ ...f, state: "all" }, issue({ state: "closed" }), "alice"));
  assert.ok(matchesIssue({ ...f, labels: ["BUG"] }, issue(), null));
  assert.ok(!matchesIssue({ ...f, labels: ["bug", "ui"] }, issue(), null));
  assert.ok(matchesIssue({ ...f, mine: true }, issue(), "Alice"));
  assert.ok(!matchesIssue({ ...f, mine: true }, issue(), null));
  assert.ok(!matchesIssue({ ...f, q: "nope" }, issue(), null, true));
  assert.ok(matchesIssue({ ...f, q: "nope" }, issue(), null, false));
  assert.ok(matchesCard({ ...f, q: "crash" }, { type: "Issue", id: "I1", number: 12, title: "Crash", labels: [], assignees: [] }, null));
});

const project: GHProject = {
  id: "P",
  number: 1,
  title: "Board",
  url: "",
  status_field: {
    id: "F",
    name: "Status",
    options: [
      { id: "todo", name: "Todo", color: "GRAY" },
      { id: "doing", name: "In Progress", color: "YELLOW" },
      { id: "review", name: "In Review", color: "BLUE" },
      { id: "done", name: "Done", color: "GREEN" },
    ],
  },
  items: [
    { id: "a", status_option_id: "todo", content: { type: "Issue", id: "I1", number: 1, title: "one", labels: [], assignees: [] } },
    { id: "b", status_option_id: null, content: { type: "DraftIssue", id: "D1", title: "draft", labels: [], assignees: [] } },
    { id: "c", status_option_id: "done", content: { type: "Issue", id: "I3", number: 3, title: "three", labels: [], assignees: [], repo: "o/other" } },
    { id: "d", status_option_id: "gone", content: { type: "Issue", id: "I4", number: 4, title: "four", labels: [], assignees: [] } },
  ],
};

test("board columns", () => {
  const cols = boardColumns(project);
  assert.deepEqual(cols.map((c) => c.id), [NO_STATUS_ID, "todo", "doing", "review", "done"]);
  assert.deepEqual(cols[0]!.items.map((i) => i.id), ["b", "d"]);
  const filtered = boardColumns(project, (i) => i.content.title === "one");
  assert.equal(filtered.length, 5);
  assert.equal(filtered[0]!.items.length, 0);
  assert.equal(filtered[0]!.total, 2);
  assert.equal(filtered[1]!.items.length, 1);
  const noField = boardColumns({ ...project, status_field: null, items: [] });
  assert.deepEqual(noField.map((c) => c.id), [NO_STATUS_ID]);
});

test("settled options, status by issue, local issues", () => {
  assert.deepEqual([...settledOptionIds(project)], ["review", "done"]);
  assert.equal(settledOptionIds(null).size, 0);
  const s = statusByIssue(project);
  assert.equal(s.get("I1")?.name, "Todo");
  assert.equal(s.has("I4"), false);
  assert.ok(isLocalIssue(project.items[0]!.content, "o/r"));
  assert.ok(!isLocalIssue(project.items[1]!.content, "o/r"));
  assert.ok(!isLocalIssue(project.items[2]!.content, "o/r"));
  assert.ok(isLocalIssue(project.items[2]!.content, "O/Other"));
});

test("colors", () => {
  assert.deepEqual(parseHex("#fff"), { r: 1, g: 1, b: 1 });
  assert.equal(parseHex("xyz"), null);
  assert.ok(prefersDarkText("fbca04"));
  assert.ok(!prefersDarkText("b60205"));
  assert.equal(pillTextHex("ffffff"), "ffffff");
  assert.notEqual(pillTextHex("0052cc"), "0052cc");
  assert.match(labelPillStyle("d73a4a").background, /^rgba\(215, 58, 74, 0\.18\)$/);
  assert.equal(statusHex("green"), "3fb950");
  assert.equal(statusHex(undefined), "9198a1");
});

test("repo assets and issue links", () => {
  assert.ok(isRepoAsset("https://github.com/o/r/blob/moonpool-assets/issues/a.png?raw=true"));
  assert.ok(isRepoAsset("https://github.com/o/r/raw/main/a.png"));
  assert.ok(isRepoAsset("https://raw.githubusercontent.com/o/r/main/a.png"));
  assert.ok(!isRepoAsset("https://github.com/o/r/blob/main/a.png"));
  assert.ok(!isRepoAsset("https://github.com/user-attachments/assets/123"));
  assert.ok(!isRepoAsset("http://raw.githubusercontent.com/o/r/main/a.png"));
  assert.equal(imageSrc("https://example.com/a.png"), "https://example.com/a.png");
  assert.equal(imageSrc("https://github.com/o/r/raw/main/a.png"), "/api/gh/asset?url=https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fraw%2Fmain%2Fa.png");
  assert.equal(issueNumberFromUrl("https://github.com/O/R/issues/7", "o/r"), 7);
  assert.equal(issueNumberFromUrl("https://github.com/o/x/issues/7", "o/r"), null);
  assert.equal(issueNumberFromUrl("https://github.com/o/r/pull/7", "o/r"), null);
});
