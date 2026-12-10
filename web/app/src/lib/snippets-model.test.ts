import assert from "node:assert/strict";
import { test } from "node:test";
import { deleteSnippet, displayTitle, editSnippet, filterSnippets, markUsed, mergeSnippet, mergeSnippets, newSnippet, sanitizeSnippets, sortSnippets } from "./snippets-model.ts";

test("displayTitle falls back to first content line", () => {
  assert.equal(displayTitle(newSnippet("\n  git status\nmore", "", 0, "a")), "git status");
  assert.equal(displayTitle(newSnippet("x", " Title ", 0, "a")), "Title");
});

test("sort: pinned, then recently used / created", () => {
  const a = { ...newSnippet("a", "", 1, "a") };
  const b = { ...newSnippet("b", "", 2, "b") };
  const c = { ...newSnippet("c", "", 0, "c"), pinned: true };
  const d = { ...newSnippet("d", "", 0, "d"), lastUsedAt: 10 };
  assert.deepEqual(sortSnippets([a, b, c, d]).map((s) => s.id), ["c", "d", "b", "a"]);
});

test("filter is case/diacritic-insensitive, all words", () => {
  const items = [newSnippet("Prüfe die Änderungen", "Review", 0, "a"), newSnippet("git push", "", 0, "b")];
  assert.deepEqual(filterSnippets(items, "pRUFE aenderungen").map((s) => s.id), []);
  assert.deepEqual(filterSnippets(items, "prufe anderungen").map((s) => s.id), ["a"]);
  assert.deepEqual(filterSnippets(items, "review").map((s) => s.id), ["a"]);
  assert.deepEqual(filterSnippets(items, "").length, 2);
});

test("markUsed and sanitize", () => {
  const items = markUsed([newSnippet("x", "", 0, "a")], "a", 5);
  assert.equal(items[0]!.lastUsedAt, 5);
  assert.equal(items[0]!.useCount, 1);
  assert.deepEqual(sanitizeSnippets([{ id: "a", content: "x" }, { id: 1 }, null]).map((s) => s.id), ["a"]);
  assert.deepEqual(sanitizeSnippets("nope"), []);
});

test("edits bump updatedAt, deletions are tombstones", () => {
  const items = [newSnippet("x", "", 10, "a")];
  const edited = editSnippet(items, "a", { content: "y" }, 5);
  assert.equal(edited[0]!.content, "y");
  assert.equal(edited[0]!.updatedAt, 11, "always newer than before, even with a slow clock");
  const gone = deleteSnippet(edited, "a", 100);
  assert.deepEqual([gone[0]!.deleted, gone[0]!.content, gone[0]!.updatedAt], [true, "", 100]);
});

test("merge: newer edit wins, usage max, ties deterministic, old tombstones dropped", () => {
  const a = { ...newSnippet("alt", "", 0, "a"), updatedAt: 2, useCount: 5, lastUsedAt: 9 };
  const b = { ...newSnippet("neu", "", 0, "a"), updatedAt: 3, useCount: 2, lastUsedAt: 4 };
  const m = mergeSnippet(a, b);
  assert.deepEqual([m.content, m.useCount, m.lastUsedAt], ["neu", 5, 9]);
  assert.deepEqual(mergeSnippet(b, a), m);
  const dead = { ...a, updatedAt: 3, deleted: true, content: "" };
  assert.equal(mergeSnippet(b, dead).deleted, true);
  const now = 200 * 86_400_000;
  const merged = mergeSnippets([{ ...dead, updatedAt: 1 }], [newSnippet("z", "", 0, "z")], now);
  assert.deepEqual(merged.map((s) => s.id), ["z"]);
});

test("sanitize: lower-case ids, updatedAt fallback, tombstones without content", () => {
  const [s, t] = sanitizeSnippets([{ id: "ABC", content: "x", createdAt: 7 }, { id: "d", deleted: true, title: "geheim" }]);
  assert.deepEqual([s!.id, s!.updatedAt], ["abc", 7]);
  assert.deepEqual([t!.deleted, t!.title, t!.content], [true, "", ""]);
});
