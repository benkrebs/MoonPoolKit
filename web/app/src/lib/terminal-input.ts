// Pure terminal input mapping (iOS InputMapping / ShellQuote / pasteSafe). xterm.js `onData` strings become herdr
// named keys where herdr knows the key (so the app's cursor mode is respected), everything else stays raw text.

export type TerminalInput = { text: string } | { keys: string[] };

/** xterm escape sequences → herdr key names. */
const SEQUENCES: Record<string, string> = {
  "\r": "enter",
  "\x7f": "backspace",
  "\b": "backspace",
  "\x1b": "esc",
  "\t": "tab",
  "\x1b[Z": "shift+tab",
  "\x1b[A": "up",
  "\x1b[B": "down",
  "\x1b[C": "right",
  "\x1b[D": "left",
  "\x1bOA": "up",
  "\x1bOB": "down",
  "\x1bOC": "right",
  "\x1bOD": "left",
  "\x1b[1;5A": "ctrl+up",
  "\x1b[1;5B": "ctrl+down",
  "\x1b[1;5C": "ctrl+right",
  "\x1b[1;5D": "ctrl+left",
  "\x1b[1;3C": "alt+right",
  "\x1b[1;3D": "alt+left",
  "\x1bf": "alt+right",
  "\x1bb": "alt+left",
};

const ARROW_KEYS: Record<string, true> = { up: true, down: true, left: true, right: true };

/** `ctrl+<letter>` for one ASCII letter (case-insensitive) or space. */
export function controlKey(text: string): string | null {
  if (text.length !== 1) return null;
  const c = text.toLowerCase();
  if (c >= "a" && c <= "z") return `ctrl+${c}`;
  if (c === " ") return "ctrl+space";
  return null;
}

/** Several lines typed into a terminal would submit at the first break: wrap them in bracketed paste. */
export function pasteSafe(text: string): string {
  return /[\r\n]/.test(text) ? `\x1b[200~${text}\x1b[201~` : text;
}

/** Maps one xterm `onData` chunk; `ctrl` is the sticky ⌃ of the key bar. */
export function mapTerminalData(data: string, ctrl = false): TerminalInput | null {
  if (data === "") return null;
  if (ctrl) {
    const key = controlKey(data);
    if (key) return { keys: [key] };
    const named = SEQUENCES[data];
    if (named && ARROW_KEYS[named]) return { keys: [`ctrl+${named}`] };
  }
  const named = SEQUENCES[data];
  if (named) return { keys: [named] };
  // Control characters from Ctrl+<letter> (except the ones above: tab, enter, backspace).
  if (data.length === 1) {
    const code = data.charCodeAt(0);
    if (code >= 1 && code <= 26) return { keys: [`ctrl+${String.fromCharCode(code + 96)}`] };
    if (code === 0) return { keys: ["ctrl+space"] };
  }
  // Pastes come in one chunk; xterm already turns "\n" into "\r".
  if (data.length > 1 && !data.startsWith("\x1b") && /[\r\n]/.test(data)) {
    const normalized = data.replace(/\r\n/g, "\r").replace(/\n/g, "\r");
    return { text: pasteSafe(normalized.replace(/\r$/, "")) };
  }
  return { text: data };
}

/** A key-bar key with the sticky ⌃ applied (letters → ctrl+letter, arrows → ctrl+arrow). */
export function applyCtrl(input: TerminalInput, ctrl: boolean): TerminalInput {
  if (!ctrl) return input;
  if ("text" in input) {
    const key = controlKey(input.text);
    return key ? { keys: [key] } : input;
  }
  const [name] = input.keys;
  if (input.keys.length !== 1 || !name) return input;
  if (ARROW_KEYS[name]) return { keys: [`ctrl+${name}`] };
  const key = controlKey(name);
  return key ? { keys: [key] } : input;
}

const SAFE = /^[A-Za-z0-9@%+=:,./\-_~]+$/;

/** POSIX shell quoting for paths typed into a terminal. */
export function shellQuote(value: string): string {
  if (value === "") return "''";
  if (SAFE.test(value) && (!value.startsWith("~") || value === "~" || value.startsWith("~/"))) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** Copy-ready text: CRLF normalised, trailing whitespace per line and trailing blank lines removed. */
export function cleanText(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.replace(/[ \t\r]+$/, ""))
    .join("\n")
    .replace(/\n+$/, "");
}

/** Appends `insert` to composer text with a separating space (iOS PaneInputController.insert). */
export function appendToComposer(current: string, insert: string): string {
  if (!insert) return current;
  if (current === "" || /\s$/.test(current)) return current + insert;
  return `${current} ${insert}`;
}

/** File name for a pasted clipboard image without a useful name. */
export function pastedFileName(type: string, original: string | undefined, now = new Date()): string {
  if (original && original !== "image.png" && original !== "blob") return original;
  const ext = type.split("/")[1]?.replace("jpeg", "jpg").replace(/[^a-z0-9]/gi, "") || "bin";
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `paste-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.${ext}`;
}
