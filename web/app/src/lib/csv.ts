// RFC 4180 CSV/TSV parsing and serialisation that round-trips files byte-for-byte where possible: delimiter
// auto-detection (`,` `;` tab `|`), BOM, line endings (CRLF/LF/CR), quoted fields with escaped quotes and embedded
// newlines, empty lines, ragged rows and the file's quoting style (minimal / all / non-numeric).
// Pure module (no DOM) – used by the file panel's grid editor and tested with node:test.

export type Delimiter = "," | ";" | "\t" | "|";
export type LineEnding = "\n" | "\r\n" | "\r";
/**
 * minimal: only when needed; all: every field; nonnumeric: every non-numeric field (Python QUOTE_NONNUMERIC);
 * columns: the columns listed in `quotedColumns` (e.g. text columns quoted, numbers not).
 */
export type QuoteStyle = "minimal" | "all" | "nonnumeric" | "columns";

export interface CsvDoc {
  /** Records; an empty array is an empty line. Rows may have different lengths (kept as is). */
  rows: string[][];
  delimiter: string;
  eol: LineEnding;
  bom: boolean;
  /** The text ended with a line break after the last record. */
  trailingEol: boolean;
  quote: QuoteStyle;
  /** Empty fields were written as `""` (mostly). */
  quoteEmpty: boolean;
  /** Per column (data rows): every non-empty field was quoted. Used by the "columns" style. */
  quotedColumns?: boolean[];
  /** Original quoting of row 0's fields (header rows are often quoted differently); written back exactly. */
  firstRowQuoted?: boolean[];
}

export const DELIMITERS: readonly Delimiter[] = [",", ";", "\t", "|"];
const BOM = "\uFEFF";

const NUMERIC = /^[+-]?(?:\d+(?:[.,]\d+)*|[.,]\d+)(?:[eE][+-]?\d+)?%?$/;

/** Number-like cell (`12`, `-3.5`, `1,234.5`, `1e3`, `12%`). */
export function isNumeric(value: string): boolean {
  return NUMERIC.test(value.trim());
}

/** Line ending of the first record break outside quotes (default LF). */
export function detectLineEnding(text: string): LineEnding {
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') inQuotes = !inQuotes;
    else if (!inQuotes && c === "\r") return text[i + 1] === "\n" ? "\r\n" : "\r";
    else if (!inQuotes && c === "\n") return "\n";
  }
  return "\n";
}

/**
 * Picks the delimiter whose per-record count is the most consistent over the first records (quotes respected).
 * Ties prefer the order `,` `;` tab `|`; falls back to `fallback` when no candidate occurs at all.
 */
export function detectDelimiter(text: string, fallback: Delimiter = ","): Delimiter {
  const sample = text.startsWith(BOM) ? text.slice(1, 65_537) : text.slice(0, 65_536);
  const counts: number[][] = [];
  let current = DELIMITERS.map(() => 0);
  let inQuotes = false;
  let lineHasContent = false;
  for (let i = 0; i < sample.length && counts.length < 50; i++) {
    const c = sample[i];
    if (c === '"') {
      inQuotes = !inQuotes;
      lineHasContent = true;
      continue;
    }
    if (inQuotes) continue;
    if (c === "\n" || c === "\r") {
      if (lineHasContent) counts.push(current);
      current = DELIMITERS.map(() => 0);
      lineHasContent = false;
      continue;
    }
    lineHasContent = true;
    const k = DELIMITERS.indexOf(c as Delimiter);
    if (k >= 0) current[k]! += 1;
  }
  if (lineHasContent) counts.push(current);
  let best: Delimiter | null = null;
  let bestScore = 0;
  DELIMITERS.forEach((d, k) => {
    const perLine = counts.map((line) => line[k] ?? 0);
    const freq = new Map<number, number>();
    for (const n of perLine) if (n > 0) freq.set(n, (freq.get(n) ?? 0) + 1);
    if (freq.size === 0) return;
    let mode = 0;
    let modeLines = 0;
    for (const [n, lines] of freq) {
      if (lines > modeLines || (lines === modeLines && n > mode)) {
        mode = n;
        modeLines = lines;
      }
    }
    // Consistency dominates; the count per line breaks ties between equally consistent candidates.
    const score = modeLines * 1000 + Math.min(mode, 999);
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  });
  return best ?? fallback;
}

/** Parses CSV text. `delimiter` overrides auto-detection. Never throws (lenient on stray quotes). */
export function parseCsv(text: string, opts: { delimiter?: string } = {}): CsvDoc {
  const bom = text.startsWith(BOM);
  const start = bom ? 1 : 0;
  const delimiter = opts.delimiter ?? detectDelimiter(text);
  const eol = detectLineEnding(text.slice(start));
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let fieldQuoted = false;
  let inQuotes = false;
  // Quoting statistics for the style detection. Row 0 (usually the header) is tracked separately per field.
  const firstRowQuoted: boolean[] = [];
  let quotedFields = 0;
  let quotedNumeric = 0;
  let quotedEmpty = 0;
  let unquotedEmpty = 0;
  let unquotedNumeric = 0;
  let unquotedText = 0;
  const colQuoted: number[] = [];
  const colUnquoted: number[] = [];

  const endField = (): void => {
    if (rows.length === 0) {
      firstRowQuoted.push(fieldQuoted);
    } else {
      const c = row.length;
      if (fieldQuoted) {
        quotedFields++;
        if (field === "") quotedEmpty++;
        else {
          colQuoted[c] = (colQuoted[c] ?? 0) + 1;
          if (isNumeric(field)) quotedNumeric++;
        }
      } else if (field === "") unquotedEmpty++;
      else {
        colUnquoted[c] = (colUnquoted[c] ?? 0) + 1;
        if (isNumeric(field)) unquotedNumeric++;
        else unquotedText++;
      }
    }
    row.push(field);
    field = "";
    fieldQuoted = false;
  };
  const endRow = (): void => {
    rows.push(row);
    row = [];
  };

  const n = text.length;
  let i = start;
  let endedWithBreak = false;
  const dl = delimiter.length;
  while (i < n) {
    const c = text[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i++;
        }
        continue;
      }
      // Copy a run of plain characters at once.
      let j = text.indexOf('"', i);
      if (j < 0) j = n;
      field += text.slice(i, j);
      i = j;
      continue;
    }
    endedWithBreak = false;
    if (c === '"' && field === "" && !fieldQuoted) {
      inQuotes = true;
      fieldQuoted = true;
      i++;
      continue;
    }
    if (c === delimiter[0] && (dl === 1 || text.startsWith(delimiter, i))) {
      endField();
      i += dl;
      continue;
    }
    if (c === "\r" || c === "\n") {
      if (row.length === 0 && field === "" && !fieldQuoted) {
        rows.push([]);
      } else {
        endField();
        endRow();
      }
      i += c === "\r" && text[i + 1] === "\n" ? 2 : 1;
      endedWithBreak = true;
      continue;
    }
    field += c;
    i++;
  }
  if (!endedWithBreak && (field !== "" || fieldQuoted || row.length > 0 || inQuotes)) {
    endField();
    endRow();
  }
  const trailingEol = endedWithBreak;

  let quote: QuoteStyle = "minimal";
  const unquoted = unquotedEmpty + unquotedNumeric + unquotedText;
  const quotedColumns: boolean[] = [];
  for (let c = 0; c < colQuoted.length; c++) quotedColumns.push((colQuoted[c] ?? 0) > 0 && (colUnquoted[c] ?? 0) === 0);
  if (quotedFields > 0 && unquoted === 0) quote = "all";
  else if (quotedFields > 0 && quotedNumeric === 0 && unquotedText === 0 && unquotedNumeric > 0 && quotedFields - quotedEmpty > 0) quote = "nonnumeric";
  else if (quotedColumns.some(Boolean)) quote = "columns";
  else if (rows.length === 1 && firstRowQuoted.length > 0 && firstRowQuoted.every(Boolean)) quote = "all";
  return { rows, delimiter, eol, bom, trailingEol, quote, quoteEmpty: quotedEmpty > unquotedEmpty, quotedColumns, firstRowQuoted };
}

/** True when the value must be quoted to survive a round trip. */
export function needsQuotes(value: string, delimiter: string): boolean {
  return value.includes(delimiter) || value.includes('"') || value.includes("\n") || value.includes("\r");
}

/** Quoting decision for one field under a style (`column` for the "columns" style). */
function shouldQuote(value: string, delimiter: string, quote: QuoteStyle, quoteEmpty: boolean, quotedColumn: boolean): boolean {
  if (value === "") return quote === "all" || quoteEmpty;
  if (needsQuotes(value, delimiter)) return true;
  if (quote === "all") return true;
  if (quote === "nonnumeric") return !isNumeric(value);
  if (quote === "columns") return quotedColumn;
  return false;
}

export function formatField(value: string, delimiter: string, quote: QuoteStyle = "minimal", quoteEmpty = false, quotedColumn = false): string {
  return shouldQuote(value, delimiter, quote, quoteEmpty, quotedColumn) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** Serialises a document with its delimiter, quoting style, line ending, BOM and trailing line break. */
export function serializeCsv(doc: CsvDoc): string {
  const { delimiter, quote, quoteEmpty } = doc;
  const cols = doc.quotedColumns ?? [];
  const first = doc.firstRowQuoted ?? [];
  const lines = doc.rows.map((row, r) =>
    row
      .map((v, c) => {
        // Row 0 keeps its exact original quoting (headers are often quoted differently from data).
        const original = r === 0 ? first[c] : undefined;
        const wrap = original === undefined ? shouldQuote(v, delimiter, quote, quoteEmpty, cols[c] ?? false) : original || needsQuotes(v, delimiter);
        return wrap ? `"${v.replaceAll('"', '""')}"` : v;
      })
      .join(delimiter),
  );
  let out = lines.join(doc.eol);
  if (doc.trailingEol && doc.rows.length > 0) out += doc.eol;
  return (doc.bom ? BOM : "") + out;
}

/** Widest row. */
export function columnCount(rows: readonly (readonly string[])[]): number {
  let max = 0;
  for (const r of rows) if (r.length > max) max = r.length;
  return max;
}

/** Rows → TSV for the clipboard (fields with tabs/newlines/quotes get quoted, like spreadsheets do). */
export function toClipboardText(rows: readonly (readonly string[])[]): string {
  return rows.map((r) => r.map((v) => formatField(v, "\t")).join("\t")).join("\n");
}

/** Clipboard text → rows (TSV from spreadsheets; comma/semicolon CSV when it contains no tab). */
export function parseClipboardText(text: string): string[][] {
  const trimmed = text.replace(/\r?\n$/, "");
  if (trimmed === "") return [[""]];
  const delimiter = trimmed.includes("\t") ? "\t" : detectDelimiter(trimmed, "\t");
  const doc = parseCsv(trimmed, { delimiter: /[\n\r]/.test(trimmed) || trimmed.includes(delimiter) ? delimiter : "\t" });
  return doc.rows.map((r) => (r.length === 0 ? [""] : r));
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Sort comparison: numbers numerically (also `1,5` decimal commas), then natural text order; empty last. */
export function compareCells(a: string, b: string): number {
  if (a === b) return 0;
  if (a === "") return 1;
  if (b === "") return -1;
  const na = toNumber(a);
  const nb = toNumber(b);
  if (na !== null && nb !== null) return na - nb;
  return collator.compare(a, b);
}

function toNumber(value: string): number | null {
  const v = value.trim();
  if (!isNumeric(v)) return null;
  let s = v.replace(/%$/, "");
  // "1.234,5" (de) vs "1,234.5" (en): the last separator is the decimal one.
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma > lastDot) s = s.replaceAll(".", "").replace(",", ".");
  else s = s.replaceAll(",", "");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function delimiterLabel(d: string): string {
  return d === "\t" ? "Tab" : d;
}
