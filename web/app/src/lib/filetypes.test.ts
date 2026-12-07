import assert from "node:assert/strict";
import { test } from "node:test";
import { basename, dirname, extname, fileType, joinPath, lineFromFragment, looksBinary, resolveLocalHref, slugify, textLineEnding } from "./filetypes.ts";

test("kinds", () => {
  assert.equal(fileType("/a/README.md").kind, "markdown");
  assert.equal(fileType("/a/data.CSV").kind, "csv");
  assert.equal(fileType("/a/data.tsv").delimiter, "\t");
  assert.equal(fileType("/a/x.ts").kind, "code");
  assert.equal(fileType("/a/Makefile").kind, "code");
  assert.equal(fileType("/a/.env.local").kind, "code");
  assert.equal(fileType("/a/notes.txt").kind, "text");
  assert.equal(fileType("/a/p.png").kind, "image");
  assert.equal(fileType("/a/logo.svg").kind, "svg");
  assert.equal(fileType("/a/doc.pdf").kind, "pdf");
  assert.equal(fileType("/a/v.mp4").kind, "video");
  assert.equal(fileType("/a/s.mp3").kind, "audio");
  assert.equal(fileType("/a/i.html").kind, "html");
  assert.equal(fileType("/a/blob.bin").kind, "binary");
  assert.equal(fileType("/a/unknown", "text/plain; charset=utf-8").kind, "text");
  assert.equal(fileType("/a/x.foo", "application/json").kind, "code");
  assert.ok(fileType("/a/README.md").editable);
  assert.ok(!fileType("/a/p.png").editable);
  assert.ok(fileType("/a/x.csv").rendered);
});

test("paths", () => {
  assert.equal(basename("/a/b/c.md"), "c.md");
  assert.equal(dirname("/a/b/c.md"), "/a/b");
  assert.equal(dirname("/c.md"), "/");
  assert.equal(extname("/a/.gitignore"), "");
  assert.equal(extname("/a/x.tar.GZ"), "gz");
  assert.equal(joinPath("/a/b", "../c/./d.md"), "/a/c/d.md");
  assert.equal(joinPath("/a/b", "/x/y"), "/x/y");
  assert.equal(joinPath("~/p", "../q"), "~/q");
  assert.equal(joinPath("~", "../q"), "~/../q");
});

test("local hrefs", () => {
  assert.equal(resolveLocalHref("/r/docs", "https://x.y/z"), null);
  assert.equal(resolveLocalHref("/r/docs", "#intro"), null);
  assert.equal(resolveLocalHref("/r/docs", "mailto:a@b"), null);
  assert.deepEqual(resolveLocalHref("/r/docs", "../src/a%20b.ts#L12-L20"), { path: "/r/src/a b.ts", fragment: "L12-L20", line: 12 });
  assert.deepEqual(resolveLocalHref("/r/docs", "other.md#setup"), { path: "/r/docs/other.md", fragment: "setup" });
  assert.equal(lineFromFragment("L7"), 7);
  assert.equal(lineFromFragment("x"), undefined);
});

test("slugs", () => {
  const used = new Map<string, number>();
  assert.equal(slugify("Hello World!", used), "hello-world");
  assert.equal(slugify("Hello World", used), "hello-world-1");
  assert.equal(slugify("Über `code`", used), "über-code");
  assert.equal(slugify("!!!"), "section");
});

test("binary sniffing and line endings", () => {
  assert.ok(looksBinary(new Uint8Array([0x89, 0x50, 0, 1])));
  assert.ok(!looksBinary(new TextEncoder().encode("hello\nworld\t✓")));
  assert.equal(textLineEnding("a\r\nb\r\n"), "\r\n");
  assert.equal(textLineEnding("a\r\nb\n"), "\n");
  assert.equal(textLineEnding("a\nb"), "\n");
});
