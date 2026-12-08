import assert from "node:assert/strict";
import { test } from "node:test";
import { joinMarkdown, splitFrontMatter } from "./markdown-wysiwyg.ts";

test("splitFrontMatter keeps the block verbatim", () => {
  assert.deepEqual(splitFrontMatter("---\ntitle: x\n---\n# Hi\n"), { front: "---\ntitle: x\n---\n", body: "# Hi\n" });
  assert.deepEqual(splitFrontMatter("# Hi\n---\n"), { front: "", body: "# Hi\n---\n" });
  assert.deepEqual(splitFrontMatter("---\na: 1\n...\nText"), { front: "---\na: 1\n...\n", body: "Text" });
});

test("joinMarkdown restores front matter, trailing newline and CRLF", () => {
  assert.equal(joinMarkdown("---\na: 1\n---\n", "# Hi\n\n", "\n", true), "---\na: 1\n---\n# Hi\n");
  assert.equal(joinMarkdown("", "# Hi\n", "\n", false), "# Hi");
  assert.equal(joinMarkdown("---\r\na: 1\r\n---\r\n", "a\nb\n", "\r\n", true), "---\r\na: 1\r\n---\r\na\r\nb\r\n");
  assert.equal(joinMarkdown("---\na: 1\n---", "x", "\n", false), "---\na: 1\n---\nx");
});
