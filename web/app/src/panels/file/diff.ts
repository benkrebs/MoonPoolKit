// Minimal line diff for the save-conflict dialog: common prefix/suffix trimming + LCS on the middle (bounded), then
// unified hunks with context.

export type DiffLine = { type: "eq" | "add" | "del"; text: string; a?: number; b?: number };

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface DiffResult {
  added: number;
  removed: number;
  hunks: DiffHunk[];
  /** Middle section too big for an exact LCS; reported as one replace block. */
  approximate: boolean;
}

const MAX_CELLS = 4_000_000;

function diffOps(a: string[], b: string[]): { ops: DiffLine[]; approximate: boolean } {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const ops: DiffLine[] = [];
  for (let i = 0; i < start; i++) ops.push({ type: "eq", text: a[i]!, a: i + 1, b: i + 1 });
  const n = endA - start;
  const m = endB - start;
  let approximate = false;
  if (n * m > MAX_CELLS) {
    approximate = true;
    for (let i = start; i < endA; i++) ops.push({ type: "del", text: a[i]!, a: i + 1 });
    for (let j = start; j < endB; j++) ops.push({ type: "add", text: b[j]!, b: j + 1 });
  } else if (n > 0 || m > 0) {
    // LCS lengths from the end: dp[i][j] = LCS(a[start+i..], b[start+j..]).
    const w = m + 1;
    const dp = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * w + j] = a[start + i] === b[start + j] ? dp[(i + 1) * w + j + 1]! + 1 : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {
        ops.push({ type: "eq", text: a[start + i]!, a: start + i + 1, b: start + j + 1 });
        i++;
        j++;
      } else if (i < n && (j >= m || dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!)) {
        ops.push({ type: "del", text: a[start + i]!, a: start + i + 1 });
        i++;
      } else {
        ops.push({ type: "add", text: b[start + j]!, b: start + j + 1 });
        j++;
      }
    }
  }
  for (let i = endA, j = endB; i < a.length; i++, j++) ops.push({ type: "eq", text: a[i]!, a: i + 1, b: j + 1 });
  return { ops, approximate };
}

/** Diff from `before` to `after` as unified hunks (`context` lines around changes). */
export function diffText(before: string, after: string, context = 3): DiffResult {
  const { ops, approximate } = diffOps(before.split("\n"), after.split("\n"));
  let added = 0;
  let removed = 0;
  for (const op of ops) {
    if (op.type === "add") added++;
    else if (op.type === "del") removed++;
  }
  const hunks: DiffHunk[] = [];
  let i = 0;
  while (i < ops.length) {
    if (ops[i]!.type === "eq") {
      i++;
      continue;
    }
    const from = Math.max(0, i - context);
    let end = i;
    // Extend while the next change is within 2×context equal lines.
    for (;;) {
      while (end < ops.length && ops[end]!.type !== "eq") end++;
      let k = end;
      while (k < ops.length && ops[k]!.type === "eq" && k - end < context * 2) k++;
      if (k < ops.length && ops[k]!.type !== "eq") end = k;
      else break;
    }
    const to = Math.min(ops.length, end + context);
    const lines = ops.slice(from, to);
    const firstA = lines.find((l) => l.a !== undefined)?.a ?? 0;
    const firstB = lines.find((l) => l.b !== undefined)?.b ?? 0;
    hunks.push({ header: `@@ -${firstA} +${firstB} @@`, lines });
    i = to;
  }
  return { added, removed, hunks, approximate };
}
