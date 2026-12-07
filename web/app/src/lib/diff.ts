// Unified diff parsing for the Git panel: files → hunks → numbered lines, side-by-side pairing and intra-line
// change ranges. Pure (no DOM), tested with node:test.

export type DiffLineKind = "add" | "del" | "ctx" | "meta";

export interface DiffLine {
  kind: DiffLineKind;
  /** Line text without the +/-/space prefix (meta lines keep their full text, e.g. "\ No newline at end of file"). */
  text: string;
  oldNo: number | null;
  newNo: number | null;
}

export interface DiffHunk {
  /** The full `@@ -a,b +c,d @@ section` line. */
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Function/section context after the second `@@`. */
  section: string;
  lines: DiffLine[];
}

export interface DiffFile {
  oldPath: string | null;
  newPath: string | null;
  /** Extended header lines (`diff --git`, `index`, `new file mode`, …). */
  headers: string[];
  hunks: DiffHunk[];
  binary: boolean;
  isNew: boolean;
  isDeleted: boolean;
  renamedFrom: string | null;
  added: number;
  removed: number;
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

function stripPrefix(p: string): string | null {
  const path = p.replace(/\t.*$/, "").trim();
  if (path === "/dev/null") return null;
  const unquoted = path.startsWith('"') && path.endsWith('"') ? path.slice(1, -1) : path;
  return unquoted.replace(/^[ab]\//, "");
}

function emptyFile(): DiffFile {
  return { oldPath: null, newPath: null, headers: [], hunks: [], binary: false, isNew: false, isDeleted: false, renamedFrom: null, added: 0, removed: 0 };
}

/** Parses `git diff` output (one or more files). Tolerates CRLF and a missing trailing newline. */
export function parseUnifiedDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  if (!text) return files;
  const raw = text.replace(/\r\n/g, "\n").split("\n");
  if (raw.length > 0 && raw[raw.length - 1] === "") raw.pop();

  let file: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let oldLeft = 0;
  let newLeft = 0;
  let oldNo = 0;
  let newNo = 0;

  const startFile = (): DiffFile => {
    const f = emptyFile();
    files.push(f);
    hunk = null;
    return f;
  };

  for (const line of raw) {
    const inHunk: boolean = hunk !== null && (oldLeft > 0 || newLeft > 0);
    if (inHunk && hunk) {
      const h: DiffHunk = hunk;
      const c = line[0];
      if (c === "+") {
        h.lines.push({ kind: "add", text: line.slice(1), oldNo: null, newNo: newNo++ });
        newLeft--;
        if (file) file.added++;
        continue;
      }
      if (c === "-") {
        h.lines.push({ kind: "del", text: line.slice(1), oldNo: oldNo++, newNo: null });
        oldLeft--;
        if (file) file.removed++;
        continue;
      }
      if (c === " " || line === "") {
        h.lines.push({ kind: "ctx", text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
        oldLeft--;
        newLeft--;
        continue;
      }
      if (c === "\\") {
        h.lines.push({ kind: "meta", text: line, oldNo: null, newNo: null });
        continue;
      }
      // Anything else ends the hunk early (malformed counts); fall through to header handling.
      oldLeft = 0;
      newLeft = 0;
    }
    if (line.startsWith("\\") && hunk) {
      // "\ No newline at end of file" right after the last line of a hunk.
      (hunk as DiffHunk).lines.push({ kind: "meta", text: line, oldNo: null, newNo: null });
      continue;
    }
    if (line.startsWith("diff --git ") || line.startsWith("diff --cc ") || line.startsWith("diff --combined ")) {
      file = startFile();
      file.headers.push(line);
      const m = /^diff --git (?:"?a\/(.+?)"?) (?:"?b\/(.+?)"?)$/.exec(line);
      if (m) {
        file.oldPath = m[1] ?? null;
        file.newPath = m[2] ?? null;
      }
      continue;
    }
    const m = HUNK_RE.exec(line);
    if (m) {
      file ??= startFile();
      const h: DiffHunk = {
        header: line,
        oldStart: Number(m[1]),
        oldLines: m[2] === undefined ? 1 : Number(m[2]),
        newStart: Number(m[3]),
        newLines: m[4] === undefined ? 1 : Number(m[4]),
        section: (m[5] ?? "").trim(),
        lines: [],
      };
      file.hunks.push(h);
      hunk = h;
      oldLeft = h.oldLines;
      newLeft = h.newLines;
      oldNo = h.oldStart;
      newNo = h.newStart;
      continue;
    }
    if (line.startsWith("--- ")) {
      if (!file || file.hunks.length > 0) file = startFile();
      file.headers.push(line);
      file.oldPath = stripPrefix(line.slice(4));
      if (file.oldPath === null) file.isNew = true;
      continue;
    }
    if (line.startsWith("+++ ")) {
      file ??= startFile();
      file.headers.push(line);
      file.newPath = stripPrefix(line.slice(4));
      if (file.newPath === null) file.isDeleted = true;
      continue;
    }
    file ??= startFile();
    file.headers.push(line);
    if (line.startsWith("new file mode")) file.isNew = true;
    else if (line.startsWith("deleted file mode")) file.isDeleted = true;
    else if (line.startsWith("rename from ")) file.renamedFrom = line.slice("rename from ".length);
    else if (line.startsWith("Binary files ") || line === "GIT binary patch") file.binary = true;
  }
  return files;
}

export interface SplitRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

/**
 * Side-by-side rows of one hunk: context on both sides, a run of deletions paired line by line with the
 * following run of additions, meta lines on the side they belong to.
 */
export function splitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.kind === "ctx") {
      rows.push({ left: line, right: line });
      i++;
      continue;
    }
    if (line.kind === "meta") {
      const prev = rows[rows.length - 1];
      const side = prev && prev.right && prev.right.kind === "add" && !prev.left ? "right" : "left";
      rows.push(side === "right" ? { left: null, right: line } : { left: line, right: null });
      i++;
      continue;
    }
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i]!.kind === "del") dels.push(lines[i++]!);
    while (i < lines.length && lines[i]!.kind === "add") adds.push(lines[i++]!);
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k++) rows.push({ left: dels[k] ?? null, right: adds[k] ?? null });
  }
  return rows;
}

/** Changed range [start, end) of `a` and `b` after removing their common prefix and suffix. */
export function inlineChange(a: string, b: string): { a: [number, number]; b: [number, number] } {
  let start = 0;
  const max = Math.min(a.length, b.length);
  while (start < max && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  return { a: [start, endA], b: [start, endB] };
}

/**
 * Intra-line highlight ranges for paired deletion/addition lines (only when the lines are similar enough that
 * marking the difference helps: the unchanged part covers at least 30 % of the longer line).
 */
export function inlineRanges(lines: DiffLine[]): Map<DiffLine, [number, number]> {
  const out = new Map<DiffLine, [number, number]>();
  for (const row of splitRows(lines)) {
    const { left, right } = row;
    if (!left || !right || left.kind !== "del" || right.kind !== "add") continue;
    const change = inlineChange(left.text, right.text);
    const longer = Math.max(left.text.length, right.text.length);
    const common = left.text.length - (change.a[1] - change.a[0]);
    if (longer === 0 || common / longer < 0.3) continue;
    if (change.a[1] > change.a[0]) out.set(left, change.a);
    if (change.b[1] > change.b[0]) out.set(right, change.b);
  }
  return out;
}

export function diffStats(files: DiffFile[]): { added: number; removed: number } {
  return files.reduce((acc, f) => ({ added: acc.added + f.added, removed: acc.removed + f.removed }), { added: 0, removed: 0 });
}
