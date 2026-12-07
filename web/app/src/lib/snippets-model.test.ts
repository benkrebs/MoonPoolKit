import assert from "node:assert/strict";
import { test } from "node:test";
import { displayTitle, filterSnippets, markUsed, newSnippet, sanitizeSnippets, sortSnippets } from "./snippets-model.ts";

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
