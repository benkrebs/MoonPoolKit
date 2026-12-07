// Minimal ANSI SGR parser for preview lines (colors, bold, dim, italic, underline, inverse). Other escape sequences
// are dropped. Pure module (unit-tested with node:test).

export interface AnsiStyle {
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
  strike?: boolean;
}

export interface AnsiSpan {
  text: string;
  style: AnsiStyle;
}

/** xterm default 16-color palette, tuned to the MoonPool background. */
export const ANSI_16 = [
  "#1b2b4d", "#ff6b8a", "#3be0a0", "#f5d76e", "#5aa9ff", "#c792ea", "#1fe8f2", "#cfe3f7",
  "#4a5d7e", "#ff8fa6", "#6ff0bd", "#ffe69a", "#8cc4ff", "#ddb3f5", "#7efdfe", "#ffffff",
];

function color256(n: number): string {
  if (n < 16) return ANSI_16[n] ?? "#ffffff";
  if (n >= 232) {
    const v = 8 + (n - 232) * 10;
    return `rgb(${v},${v},${v})`;
  }
  const i = n - 16;
  const steps = [0, 95, 135, 175, 215, 255];
  return `rgb(${steps[Math.floor(i / 36)]},${steps[Math.floor(i / 6) % 6]},${steps[i % 6]})`;
}

function applySgr(style: AnsiStyle, params: number[]): AnsiStyle {
  const s: AnsiStyle = { ...style };
  for (let i = 0; i < params.length; i++) {
    const p = params[i] ?? 0;
    if (p === 0) {
      for (const k of Object.keys(s) as (keyof AnsiStyle)[]) delete s[k];
    } else if (p === 1) s.bold = true;
    else if (p === 2) s.dim = true;
    else if (p === 3) s.italic = true;
    else if (p === 4) s.underline = true;
    else if (p === 7) s.inverse = true;
    else if (p === 9) s.strike = true;
    else if (p === 22) {
      s.bold = false;
      s.dim = false;
    } else if (p === 23) s.italic = false;
    else if (p === 24) s.underline = false;
    else if (p === 27) s.inverse = false;
    else if (p === 29) s.strike = false;
    else if (p >= 30 && p <= 37) s.fg = ANSI_16[p - 30];
    else if (p >= 90 && p <= 97) s.fg = ANSI_16[p - 90 + 8];
    else if (p >= 40 && p <= 47) s.bg = ANSI_16[p - 40];
    else if (p >= 100 && p <= 107) s.bg = ANSI_16[p - 100 + 8];
    else if (p === 39) delete s.fg;
    else if (p === 49) delete s.bg;
    else if (p === 38 || p === 48) {
      const mode = params[i + 1];
      let value: string | undefined;
      if (mode === 5) {
        value = color256(params[i + 2] ?? 0);
        i += 2;
      } else if (mode === 2) {
        value = `rgb(${params[i + 2] ?? 0},${params[i + 3] ?? 0},${params[i + 4] ?? 0})`;
        i += 4;
      }
      if (value) {
        if (p === 38) s.fg = value;
        else s.bg = value;
      }
    }
  }
  return s;
}

// CSI ... final byte, OSC ... BEL/ST, and other two-byte escapes.
const ESCAPE = /\x1b\[([0-9;:?]*)([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/** Splits one ANSI line into styled spans; `carry` continues the style of the previous line. */
export function parseAnsi(line: string, carry: AnsiStyle = {}): { spans: AnsiSpan[]; style: AnsiStyle } {
  const spans: AnsiSpan[] = [];
  let style = carry;
  let last = 0;
  ESCAPE.lastIndex = 0;
  for (let m = ESCAPE.exec(line); m; m = ESCAPE.exec(line)) {
    if (m.index > last) spans.push({ text: line.slice(last, m.index), style });
    last = m.index + m[0].length;
    if (m[2] === "m") {
      const params = (m[1] ?? "").split(/[;:]/).map((v) => (v === "" ? 0 : Number(v)));
      style = applySgr(style, params.length ? params : [0]);
    }
  }
  if (last < line.length) spans.push({ text: line.slice(last), style });
  return { spans, style };
}

/** Line without escape sequences. */
export function stripAnsi(line: string): string {
  return line.replace(ESCAPE, "");
}
