// xterm.js host for one pane: applies the gateway's screen frames (absolute lines, like public/app.js), scales the
// font to the panel and forwards keystrokes. The terminal never scrolls back by itself: herdr owns the screen.

import { Terminal } from "@xterm/xterm";
import type { ScreenFrame } from "../../api/types.ts";
import { ANSI_16 } from "../../lib/ansi.ts";

export interface FontPrefs {
  /** Scale the font so the whole screen fits the panel. */
  fit: boolean;
  /** Fixed size when `fit` is off. */
  size: number;
  /** Smallest size while fitting; below that the view scrolls. */
  min: number;
}

export const DEFAULT_FONT: FontPrefs = { fit: true, size: 13, min: 9 };
const MAX_FIT_SIZE = 22;
/** Absolute floor while fitting the width: below the chosen minimum, but the whole line stays visible. */
const MIN_WIDTH_FIT_SIZE = 4;
/** Narrowest width the fit assumes, so a short screen does not blow the font up. */
const FIT_MIN_COLS = 80;

function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

export class TermController {
  readonly term: Terminal;
  private readonly wrap: HTMLElement;
  private readonly observer: ResizeObserver;
  private screen = { cols: 0, rows: 0, lineCount: 0 };
  /** Columns actually in use (rightmost text, at least FIT_MIN_COLS): the width fit scales to these, not to the pane. */
  private usedCols = 0;
  private font: FontPrefs = DEFAULT_FONT;
  private fitFrame = 0;
  private disposed = false;
  /** Called after every applied frame (text view refresh, focus hints). */
  onFrameApplied: (() => void) | null = null;
  /** Keydown before xterm sees it; return true when handled (e.g. ⇧PageUp scrolls herdr's scrollback). */
  onKey: ((e: KeyboardEvent) => boolean) | null = null;

  constructor(wrap: HTMLElement, host: HTMLElement, onData: (data: string) => void, onFocus: (focused: boolean) => void) {
    this.wrap = wrap;
    const [black, red, green, yellow, blue, magenta, cyan, white, brightBlack, brightRed, brightGreen, brightYellow, brightBlue, brightMagenta, brightCyan, brightWhite] = ANSI_16;
    this.term = new Terminal({
      fontFamily: cssVar("--mono", "ui-monospace, Menlo, monospace"),
      fontSize: DEFAULT_FONT.size,
      lineHeight: 1,
      scrollback: 0,
      cursorBlink: false,
      cursorStyle: "bar",
      cursorInactiveStyle: "none",
      allowProposedApi: false,
      convertEol: false,
      theme: {
        background: cssVar("--term-bg", "#010f3b"),
        foreground: cssVar("--term-fg", "#e6f4ff"),
        cursor: "rgba(0,0,0,0)",
        selectionBackground: "rgba(31, 232, 242, 0.32)",
        black, red, green, yellow, blue, magenta, cyan, white,
        brightBlack, brightRed, brightGreen, brightYellow, brightBlue, brightMagenta, brightCyan, brightWhite,
      },
    });
    this.term.open(host);
    // Browser/app shortcuts (⌘K, ⌘W, ⌘C, ⌘V → paste event) stay with the browser.
    this.term.attachCustomKeyEventHandler((e) => {
      if (e.metaKey) return false;
      if (e.type === "keydown" && this.onKey?.(e)) {
        e.preventDefault();
        return false;
      }
      return true;
    });
    this.term.onData(onData);
    this.term.textarea?.addEventListener("focus", () => onFocus(true));
    this.term.textarea?.addEventListener("blur", () => onFocus(false));
    this.term.write("\x1b[?7l\x1b[?25l");
    this.observer = new ResizeObserver(() => this.scheduleFit());
    this.observer.observe(wrap);
    // Typing moves xterm's hidden textarea with the caret; the browser then scrolls the view sideways to keep it
    // visible (space, long lines). While fitting, the screen is as wide as the view, so stay at the left edge.
    wrap.addEventListener("scroll", () => {
      if (this.font.fit && wrap.scrollLeft !== 0) wrap.scrollLeft = 0;
    });
  }

  setInputEnabled(enabled: boolean): void {
    this.term.options.disableStdin = !enabled;
  }

  setFont(prefs: FontPrefs): void {
    this.font = prefs;
    this.wrap.classList.toggle("is-fit", prefs.fit);
    this.scheduleFit();
  }

  /**
   * Rightmost used column of the screen, rounded up to tens (a new long line widens the fit, a few characters do not
   * make the font jump). herdr panes are as wide as the Mac's terminal window, usually with empty space on the right.
   */
  private measureUsedCols(): number {
    const buffer = this.term.buffer.active;
    let used = buffer.cursorX + 1;
    const count = Math.min(buffer.length, this.screen.lineCount || buffer.length);
    for (let i = 0; i < count; i++) used = Math.max(used, buffer.getLine(i)?.translateToString(true).length ?? 0);
    return Math.min(this.screen.cols, Math.max(FIT_MIN_COLS, Math.ceil(used / 10) * 10));
  }

  get fontSize(): number {
    return this.term.options.fontSize ?? DEFAULT_FONT.size;
  }

  /** Rendered height of one terminal row in CSS pixels. */
  get cellHeight(): number {
    const screenEl = this.term.element?.querySelector<HTMLElement>(".xterm-screen");
    const h = screenEl?.offsetHeight ?? 0;
    return h > 0 && this.screen.rows > 0 ? h / this.screen.rows : this.fontSize * 1.2;
  }

  get size(): { cols: number; rows: number } {
    return { cols: this.screen.cols, rows: this.screen.rows };
  }

  applyFrame(frame: ScreenFrame): void {
    if (this.disposed) return;
    if (frame.cols !== this.screen.cols || frame.rows !== this.screen.rows) {
      this.screen.cols = frame.cols;
      this.screen.rows = frame.rows;
      this.term.resize(Math.max(frame.cols, 2), Math.max(frame.rows, 1));
      this.scheduleFit();
    }
    let out = frame.full ? "\x1b[0m\x1b[2J" : "";
    for (const [i, line] of frame.changes) {
      if (i < frame.rows) out += `\x1b[${i + 1};1H\x1b[0m\x1b[2K${line}`;
    }
    if (!frame.full) {
      for (let i = frame.line_count; i < this.screen.lineCount; i++) out += `\x1b[${i + 1};1H\x1b[0m\x1b[2K`;
    }
    this.screen.lineCount = frame.line_count;
    const wrap = this.wrap;
    const atBottom = wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 40;
    this.term.write(`${out}\x1b[0m`, () => {
      if (frame.full || atBottom) wrap.scrollTop = wrap.scrollHeight;
      const used = this.measureUsedCols();
      if (used !== this.usedCols) {
        this.usedCols = used;
        if (this.font.fit) this.scheduleFit();
      }
      this.onFrameApplied?.();
    });
  }

  private scheduleFit(): void {
    if (this.fitFrame || this.disposed) return;
    this.fitFrame = requestAnimationFrame(() => {
      this.fitFrame = 0;
      this.fit(2);
    });
  }

  /** Picks the font size; `passes` re-measures the rendered screen to correct the metric estimate. */
  private fit(passes: number): void {
    if (this.disposed) return;
    const { cols, rows } = this.screen;
    if (!this.font.fit) {
      this.setFontSize(this.font.size);
      return;
    }
    if (!cols || !rows) return;
    const availW = this.wrap.clientWidth - 12;
    const availH = this.wrap.clientHeight - 12;
    if (availW <= 0 || availH <= 0) return;
    const current = this.fontSize;
    const screenEl = this.term.element?.querySelector<HTMLElement>(".xterm-screen");
    const w = screenEl?.offsetWidth ?? 0;
    const h = screenEl?.offsetHeight ?? 0;
    // Rendered size scales linearly with the font size; fall back to typical monospace metrics before first render.
    const cellW = w > 0 ? w / cols / current : 0.602;
    const cellH = h > 0 ? h / rows / current : 1.2;
    // The width always fits (no horizontal scrolling – the caret would run out of view while typing); the height
    // shrinks the font down to the chosen minimum, below that the view scrolls vertically.
    const byWidth = Math.floor((availW / ((this.usedCols || cols) * cellW)) * 2) / 2;
    const byHeight = Math.floor((availH / (rows * cellH)) * 2) / 2;
    const size = Math.max(MIN_WIDTH_FIT_SIZE, Math.min(MAX_FIT_SIZE, byWidth, Math.max(byHeight, this.font.min)));
    if (size !== current) {
      this.setFontSize(size);
      if (passes > 1) requestAnimationFrame(() => this.fit(passes - 1));
    }
  }

  private setFontSize(size: number): void {
    if (this.term.options.fontSize !== size) this.term.options.fontSize = size;
  }

  /** Visible screen as plain text. */
  screenText(): string {
    const buffer = this.term.buffer.active;
    const lines: string[] = [];
    const count = Math.min(buffer.length, this.screen.lineCount || buffer.length);
    for (let i = 0; i < count; i++) lines.push(buffer.getLine(i)?.translateToString(true) ?? "");
    return lines.join("\n");
  }

  selection(): string {
    return this.term.getSelection();
  }

  focus(): void {
    this.term.focus();
  }

  blur(): void {
    this.term.blur();
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.fitFrame);
    this.observer.disconnect();
    this.term.dispose();
  }
}
