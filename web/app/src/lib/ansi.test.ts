import assert from "node:assert/strict";
import test from "node:test";
import { ANSI_16, parseAnsi, stripAnsi } from "./ansi.ts";

test("plain text is one unstyled span", () => {
  assert.deepEqual(parseAnsi("hello").spans, [{ text: "hello", style: {} }]);
});

test("16-color, bold and reset", () => {
  const { spans } = parseAnsi("\x1b[1;31mred\x1b[0m plain");
  assert.equal(spans[0]?.text, "red");
  assert.equal(spans[0]?.style.fg, ANSI_16[1]);
  assert.equal(spans[0]?.style.bold, true);
  assert.deepEqual(spans[1], { text: " plain", style: {} });
});

test("256 and truecolor foreground/background", () => {
  const { spans } = parseAnsi("\x1b[38;5;196ma\x1b[48;2;1;2;3mb");
  assert.equal(spans[0]?.style.fg, "rgb(255,0,0)");
  assert.equal(spans[1]?.style.bg, "rgb(1,2,3)");
  assert.equal(spans[1]?.style.fg, "rgb(255,0,0)");
});

test("style carries over to the next line", () => {
  const first = parseAnsi("\x1b[32mgreen");
  const second = parseAnsi("still", first.style);
  assert.equal(second.spans[0]?.style.fg, ANSI_16[2]);
});

test("non-SGR escapes are dropped", () => {
  assert.equal(stripAnsi("\x1b]0;title\x07\x1b[2Ka\x1b[?25lb"), "ab");
  assert.deepEqual(parseAnsi("\x1b[2Kx").spans, [{ text: "x", style: {} }]);
});
