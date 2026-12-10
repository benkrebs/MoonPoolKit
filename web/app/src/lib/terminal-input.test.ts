import assert from "node:assert/strict";
import { test } from "node:test";
import { appendToComposer, applyCtrl, cleanText, controlKey, keyEventToInput, mapTerminalData, pasteSafe, pastedFileName, scrollTarget, shellQuote, wheelLines } from "./terminal-input.ts";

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

const key = (k: string, mods: Partial<{ ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean; isComposing: boolean }> = {}) => ({
  key: k,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  ...mods,
});

test("keyEventToInput maps keys outside xterm", () => {
  assert.deepEqual(keyEventToInput(key("a")), { text: "a" });
  assert.deepEqual(keyEventToInput(key("@", { altKey: true })), { text: "@" }, "Option combinations on macOS type characters");
  assert.deepEqual(keyEventToInput(key("Enter")), { keys: ["enter"] });
  assert.deepEqual(keyEventToInput(key("Tab", { shiftKey: true })), { keys: ["shift+tab"] });
  assert.deepEqual(keyEventToInput(key("ArrowUp")), { keys: ["up"] });
  assert.deepEqual(keyEventToInput(key("ArrowLeft", { altKey: true })), { keys: ["alt+left"] });
  assert.deepEqual(keyEventToInput(key("ArrowRight", { ctrlKey: true })), { keys: ["ctrl+right"] });
  assert.deepEqual(keyEventToInput(key("c", { ctrlKey: true })), { keys: ["ctrl+c"] });
  assert.deepEqual(keyEventToInput(key("r"), true), { keys: ["ctrl+r"] }, "sticky ctrl");
  assert.deepEqual(keyEventToInput(key("Delete")), { text: "\x1b[3~" });
  assert.equal(keyEventToInput(key("c", { metaKey: true })), null, "⌘C copies");
  assert.equal(keyEventToInput(key("Shift", { shiftKey: true })), null);
  assert.equal(keyEventToInput(key("Dead")), null);
  assert.equal(keyEventToInput(key("a", { isComposing: true })), null);
  assert.equal(keyEventToInput(key("1", { ctrlKey: true })), null);
});

test("wheelLines and scrollTarget", () => {
  assert.deepEqual(wheelLines(3, 1, 12, 40), { lines: 3, carry: 0 });
  assert.deepEqual(wheelLines(-1, 2, 12, 40), { lines: -39, carry: 0 });
  const slow = wheelLines(5, 0, 10, 40);
  assert.equal(slow.lines, 0);
  assert.equal(wheelLines(6, 0, 10, 40, slow.carry).lines, 1, "fractions carry over");
  assert.equal(wheelLines(-120, 0, 12, 40).lines, -10);
  assert.equal(scrollTarget(0, -10, 250), 10, "wheel up scrolls back");
  assert.equal(scrollTarget(5, 10, 250), 0);
  assert.equal(scrollTarget(245, -10, 250), 250);
});
