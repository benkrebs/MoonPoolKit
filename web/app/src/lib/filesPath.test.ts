import { test } from "node:test";
import assert from "node:assert/strict";
import {
  abbreviateHome,
  baseName,
  crumbs,
  expandHome,
  extension,
  isInside,
  joinPath,
  matchesFilter,
  normalizePath,
  parentPath,
  sortEntries,
  typeaheadIndex,
  validFileName,
  type PathEntry,
} from "./filesPath.ts";

test("normalizePath", () => {
  assert.equal(normalizePath("/a//b/"), "/a/b");
  assert.equal(normalizePath("/"), "/");
  assert.equal(normalizePath(" ~/x/ "), "~/x");
  assert.equal(normalizePath(""), "");
});

test("joinPath / parentPath / baseName", () => {
  assert.equal(joinPath("/", "a"), "/a");
  assert.equal(joinPath("/a/", "b"), "/a/b");
  assert.equal(parentPath("/a/b"), "/a");
  assert.equal(parentPath("/a"), "/");
  assert.equal(parentPath("/"), null);
  assert.equal(baseName("/a/b.txt"), "b.txt");
  assert.equal(baseName("/"), "/");
});

test("home expansion and abbreviation", () => {
  assert.equal(expandHome("~", "/Users/me"), "/Users/me");
  assert.equal(expandHome("~/dev", "/Users/me"), "/Users/me/dev");
  assert.equal(expandHome("/etc", "/Users/me"), "/etc");
  assert.equal(abbreviateHome("/Users/me/dev", "/Users/me"), "~/dev");
  assert.equal(abbreviateHome("/Users/me", "/Users/me"), "~");
  assert.equal(abbreviateHome("/Users/meX", "/Users/me"), "/Users/meX");
});

test("crumbs", () => {
  assert.deepEqual(crumbs("/Users/me/dev/x", "/Users/me"), [
    { label: "~", path: "/Users/me" },
    { label: "dev", path: "/Users/me/dev" },
    { label: "x", path: "/Users/me/dev/x" },
  ]);
  assert.deepEqual(crumbs("/etc/ssh", "/Users/me"), [
    { label: "/", path: "/" },
    { label: "etc", path: "/etc" },
    { label: "ssh", path: "/etc/ssh" },
  ]);
  assert.deepEqual(crumbs("/", "/Users/me"), [{ label: "/", path: "/" }]);
});

test("isInside", () => {
  assert.ok(isInside("/a", "/a/b"));
  assert.ok(isInside("/a", "/a"));
  assert.ok(!isInside("/a", "/ab"));
  assert.ok(isInside("/", "/x"));
});

const e = (name: string, type: PathEntry["type"], size = 0, mtime = 0): PathEntry => ({ name, path: `/${name}`, type, size, mtime, git: null });

test("sortEntries keeps folders first", () => {
  const list = [e("b.txt", "file", 10, 3), e("src", "dir", 0, 1), e("a10.txt", "file", 5, 2), e("a2.txt", "file", 50, 1)];
  assert.deepEqual(sortEntries(list, "name", "asc").map((x) => x.name), ["src", "a2.txt", "a10.txt", "b.txt"]);
  assert.deepEqual(sortEntries(list, "size", "desc").map((x) => x.name), ["src", "a2.txt", "b.txt", "a10.txt"]);
  const linked: PathEntry = { ...e("lnk", "symlink"), link_type: "dir" };
  assert.equal(sortEntries([...list, linked], "name", "asc")[0]?.name, "lnk");
  assert.deepEqual(sortEntries(list, "mtime", "asc").map((x) => x.name), ["src", "a2.txt", "a10.txt", "b.txt"]);
});

test("matchesFilter", () => {
  assert.ok(matchesFilter("ReadMe.md", "readme"));
  assert.ok(matchesFilter("ReadMe.md", "read md"));
  assert.ok(!matchesFilter("ReadMe.md", "txt"));
  assert.ok(matchesFilter("x", "  "));
});

test("typeaheadIndex wraps", () => {
  const names = ["alpha", "beta", "Bravo", "charlie"];
  assert.equal(typeaheadIndex(names, "b", 0), 1);
  assert.equal(typeaheadIndex(names, "b", 2), 2);
  assert.equal(typeaheadIndex(names, "b", 3), 1);
  assert.equal(typeaheadIndex(names, "z", 0), -1);
});

test("validFileName / extension", () => {
  assert.ok(validFileName("a.txt"));
  assert.ok(!validFileName("a/b"));
  assert.ok(!validFileName(".."));
  assert.ok(!validFileName("  "));
  assert.equal(extension("x.HTML"), "html");
  assert.equal(extension(".env"), "");
});
