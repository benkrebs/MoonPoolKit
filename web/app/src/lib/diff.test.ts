import { test } from "node:test";
import assert from "node:assert/strict";
import { diffStats, inlineChange, inlineRanges, parseUnifiedDiff, splitRows } from "./diff.ts";

const MODIFIED = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,4 +1,5 @@ export function main() {
 const a = 1;
-const b = 2;
+const b = 3;
+const c = 4;
 const d = 5;
--- not a header
@@ -10,2 +11,2 @@
 x
-y
\\ No newline at end of file
+z
\\ No newline at end of file
`;

test("parses files, hunks and line numbers", () => {
  const files = parseUnifiedDiff(MODIFIED);
  assert.equal(files.length, 1);
  const f = files[0]!;
  assert.equal(f.oldPath, "src/app.ts");
  assert.equal(f.newPath, "src/app.ts");
  assert.equal(f.hunks.length, 2);
  const h = f.hunks[0]!;
  assert.equal(h.section, "export function main() {");
  assert.deepEqual(
    h.lines.map((l) => [l.kind, l.oldNo, l.newNo, l.text]),
    [
      ["ctx", 1, 1, "const a = 1;"],
      ["del", 2, null, "const b = 2;"],
      ["add", null, 2, "const b = 3;"],
      ["add", null, 3, "const c = 4;"],
      ["ctx", 3, 4, "const d = 5;"],
      ["del", 4, null, "-- not a header"],
    ],
  );
  const h2 = f.hunks[1]!;
  assert.deepEqual(
    h2.lines.map((l) => l.kind),
    ["ctx", "del", "meta", "add", "meta"],
  );
  assert.equal(f.added, 3);
  assert.equal(f.removed, 3);
  assert.deepEqual(diffStats(files), { added: 3, removed: 3 });
});

test("new, deleted, renamed and binary files", () => {
  const text = `diff --git a/new.txt b/new.txt
new file mode 100644
index 0000000..e69de29
--- /dev/null
+++ b/new.txt
@@ -0,0 +1,2 @@
+hello
+world
diff --git a/old.txt b/old.txt
deleted file mode 100644
--- a/old.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/a.png b/b.png
similarity index 90%
rename from a.png
rename to b.png
Binary files a/a.png and b/b.png differ
`;
  const files = parseUnifiedDiff(text);
  assert.equal(files.length, 3);
  assert.equal(files[0]!.isNew, true);
  assert.equal(files[0]!.oldPath, null);
  assert.equal(files[0]!.hunks[0]!.lines.length, 2);
  assert.equal(files[1]!.isDeleted, true);
  assert.equal(files[1]!.hunks[0]!.lines[0]!.oldNo, 1);
  assert.equal(files[2]!.binary, true);
  assert.equal(files[2]!.renamedFrom, "a.png");
  assert.equal(files[2]!.hunks.length, 0);
});

test("empty input and CRLF", () => {
  assert.deepEqual(parseUnifiedDiff(""), []);
  const files = parseUnifiedDiff("--- a/x\r\n+++ b/x\r\n@@ -1 +1 @@\r\n-a\r\n+b\r\n");
  assert.equal(files.length, 1);
  assert.deepEqual(files[0]!.hunks[0]!.lines.map((l) => l.text), ["a", "b"]);
});

test("splitRows pairs deletions with additions", () => {
  const h = parseUnifiedDiff(MODIFIED)[0]!.hunks[0]!;
  const rows = splitRows(h.lines);
  assert.deepEqual(
    rows.map((r) => [r.left?.kind ?? null, r.right?.kind ?? null]),
    [
      ["ctx", "ctx"],
      ["del", "add"],
      [null, "add"],
      ["ctx", "ctx"],
      ["del", null],
    ],
  );
});

test("inline change ranges", () => {
  assert.deepEqual(inlineChange("const b = 2;", "const b = 3;"), { a: [10, 11], b: [10, 11] });
  assert.deepEqual(inlineChange("abc", "abc"), { a: [3, 3], b: [3, 3] });
  const h = parseUnifiedDiff(MODIFIED)[0]!.hunks[0]!;
  const ranges = inlineRanges(h.lines);
  assert.deepEqual(ranges.get(h.lines[1]!), [10, 11]);
  assert.deepEqual(ranges.get(h.lines[2]!), [10, 11]);
  assert.equal(ranges.has(h.lines[3]!), false);
});
