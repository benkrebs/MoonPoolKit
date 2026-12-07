import assert from "node:assert/strict";
import { test } from "node:test";
import { appendToComposer, applyCtrl, cleanText, controlKey, mapTerminalData, pasteSafe, pastedFileName, shellQuote } from "./terminal-input.ts";

test("special sequences map to herdr key names", () => {
  assert.deepEqual(mapTerminalData("\r"), { keys: ["enter"] });
  assert.deepEqual(mapTerminalData("\x7f"), { keys: ["backspace"] });
  assert.deepEqual(mapTerminalData("\x1b"), { keys: ["esc"] });
  assert.deepEqual(mapTerminalData("\x1b[Z"), { keys: ["shift+tab"] });
  assert.deepEqual(mapTerminalData("\x1b[A"), { keys: ["up"] });
  assert.deepEqual(mapTerminalData("\x1bOD"), { keys: ["left"] });
  assert.deepEqual(mapTerminalData("\x03"), { keys: ["ctrl+c"] });
  assert.deepEqual(mapTerminalData("\x1b[3~"), { text: "\x1b[3~" });
});

test("plain text and pastes", () => {
  assert.deepEqual(mapTerminalData("a"), { text: "a" });
  assert.deepEqual(mapTerminalData("hello"), { text: "hello" });
  assert.deepEqual(mapTerminalData("a\rb\r"), { text: "\x1b[200~a\rb\x1b[201~" });
  assert.equal(mapTerminalData(""), null);
});

test("sticky ctrl", () => {
  assert.deepEqual(mapTerminalData("c", true), { keys: ["ctrl+c"] });
  assert.deepEqual(mapTerminalData("\x1b[D", true), { keys: ["ctrl+left"] });
  assert.deepEqual(applyCtrl({ keys: ["up"] }, true), { keys: ["ctrl+up"] });
  assert.deepEqual(applyCtrl({ text: "r" }, true), { keys: ["ctrl+r"] });
  assert.deepEqual(applyCtrl({ text: "1" }, true), { text: "1" });
  assert.deepEqual(applyCtrl({ keys: ["enter"] }, false), { keys: ["enter"] });
  assert.equal(controlKey(" "), "ctrl+space");
});

test("pasteSafe wraps multi-line text only", () => {
  assert.equal(pasteSafe("ls"), "ls");
  assert.equal(pasteSafe("a\nb"), "\x1b[200~a\nb\x1b[201~");
});

test("shellQuote", () => {
  assert.equal(shellQuote("/tmp/a.png"), "/tmp/a.png");
  assert.equal(shellQuote("/tmp/a b.png"), "'/tmp/a b.png'");
  assert.equal(shellQuote("it's"), "'it'\\''s'");
  assert.equal(shellQuote(""), "''");
  assert.equal(shellQuote("~user"), "'~user'");
});

test("cleanText and composer append", () => {
  assert.equal(cleanText("a  \r\nb\t\n\n\n"), "a\nb");
  assert.equal(appendToComposer("", "x"), "x");
  assert.equal(appendToComposer("hi", "x"), "hi x");
  assert.equal(appendToComposer("hi ", "x"), "hi x");
});

test("pastedFileName", () => {
  assert.equal(pastedFileName("image/png", "shot.png"), "shot.png");
  assert.equal(pastedFileName("image/jpeg", "image.png", new Date(2026, 0, 2, 3, 4, 5)), "paste-20260102-030405.jpg");
});
