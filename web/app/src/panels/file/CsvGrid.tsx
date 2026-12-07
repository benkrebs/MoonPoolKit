// Spreadsheet-style CSV/TSV grid: virtualised rows, sticky header + row numbers, column resize, view sort/filter,
// range selection, keyboard navigation, in-cell editing, TSV clipboard, row/column operations and undo/redo.
// Serialises back through lib/csv.ts with the file's delimiter, quoting style, line endings and BOM.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  ArrowDown,
  ArrowDownAZ,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpZA,
  BetweenHorizontalStart,
  BetweenVerticalStart,
  Check,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Pencil,
  Plus,
  Redo2,
  Scissors,
  Search,
  Trash,
  Undo2,
  X,
} from "lucide-preact";
import { fmtNumber, tr } from "../../i18n.ts";
import { columnCount, compareCells, delimiterLabel, isNumeric, parseClipboardText, parseCsv, serializeCsv, toClipboardText, type CsvDoc } from "../../lib/csv.ts";
import { Checkbox, IconButton, Input, Pill, Select } from "../../ui/controls.tsx";
import { useDebounced, useStoredState } from "../../ui/hooks.ts";
import { openMenu, toast, type MenuItem } from "../../ui/overlay.tsx";

const ROW_H = 28;
const HEAD_H = 32;
const NUM_W = 56;
const OVERSCAN = 12;
const HISTORY = 300;

interface Pos {
  r: number;
  c: number;
}

interface Edit {
  /** View row; -1 = header row. */
  r: number;
  c: number;
  value: string;
  original: string;
}

export function colLetter(c: number): string {
  let s = "";
  let n = c + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function displayValue(v: string): string {
  return v.includes("\n") || v.includes("\r") ? v.replace(/\r?\n|\r/g, " ↵ ") : v;
}

const spliceCopy = <T,>(arr: readonly T[] | undefined, index: number, deleteCount: number, ...items: T[]): T[] | undefined => {
  if (!arr) return arr;
  const out = arr.slice();
  if (index <= out.length) out.splice(index, deleteCount, ...items);
  return out;
};

export interface CsvGridProps {
  text: string;
  /** Absent → read-only grid (sort/filter/copy only). */
  onText?: (text: string) => void;
  /** Delimiter from the extension (.tsv → tab); otherwise auto-detected. */
  delimiter?: string;
  path: string;
}

export function CsvGrid({ text, onText, delimiter, path }: CsvGridProps) {
  const editable = onText !== undefined;
  const [doc, setDoc] = useState<CsvDoc>(() => parseCsv(text, delimiter ? { delimiter } : {}));
  const docRef = useRef(doc);
  docRef.current = doc;
  const lastText = useRef(text);
  const undoStack = useRef<CsvDoc[]>([]);
  const redoStack = useRef<CsvDoc[]>([]);
  const [structure, setStructure] = useState(0);
  const [header, setHeader] = useStoredState<boolean>(`file.csv.header:${path}`, true);
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const [filterInput, setFilterInput] = useState("");
  const filter = useDebounced(filterInput.trim().toLowerCase(), 150);
  const [sel, setSel] = useState<{ a: Pos; f: Pos }>({ a: { r: 0, c: 0 }, f: { r: 0, c: 0 } });
  const [edit, setEdit] = useState<Edit | null>(null);
  const [widths, setWidths] = useState<number[]>([]);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(600);
  const scroller = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  // External text (initial load, reload, raw editor in split mode).
  useEffect(() => {
    if (text === lastText.current) return;
    lastText.current = text;
    const next = parseCsv(text, { delimiter: delimiter ?? docRef.current.delimiter });
    docRef.current = next;
    setDoc(next);
    undoStack.current = [];
    redoStack.current = [];
    setStructure((s) => s + 1);
  }, [text, delimiter]);

  const rows = doc.rows;
  const dataStart = header && rows.length > 0 ? 1 : 0;
  const colCount = useMemo(() => Math.max(1, columnCount(rows)), [rows]);

  // View order (doc row indices). Recomputed on sort/filter/structure changes only, so editing a sorted column
  // does not make rows jump away under the cursor.
  const order = useMemo(() => {
    const all = docRef.current.rows;
    let idx: number[] = [];
    for (let i = dataStart; i < all.length; i++) idx.push(i);
    if (filter) idx = idx.filter((i) => (all[i] ?? []).some((v) => v.toLowerCase().includes(filter)));
    if (sort) {
      const { col, dir } = sort;
      idx.sort((a, b) => compareCells(all[a]?.[col] ?? "", all[b]?.[col] ?? "") * dir || a - b);
    }
    return idx;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [structure, dataStart, filter, sort, rows.length]);

  const n = order.length;
  const viewIsIdentity = !sort && !filter;

  // Column widths: keep resized ones, auto-size new columns from a sample.
  useEffect(() => {
    setWidths((prev) => {
      if (prev.length === colCount) return prev;
      const next = prev.slice(0, colCount);
      const sample = docRef.current.rows.slice(0, 400);
      for (let c = next.length; c < colCount; c++) {
        let len = 4;
        for (const r of sample) len = Math.max(len, Math.min(60, (r[c] ?? "").length));
        next.push(Math.round(Math.max(72, Math.min(360, 24 + len * 7.4))));
      }
      return next;
    });
  }, [colCount]);

  // Viewport size.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el);
    setViewH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const up = (): void => {
      dragging.current = false;
    };
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);

  // ---- mutations --------------------------------------------------------------------------------

  const apply = (next: CsvDoc, structural: boolean): void => {
    docRef.current = next;
    setDoc(next);
    const s = serializeCsv(next);
    lastText.current = s;
    onText?.(s);
    if (structural) setStructure((v) => v + 1);
  };

  const commit = (next: CsvDoc, structural = false): void => {
    if (!editable) return;
    undoStack.current.push(docRef.current);
    if (undoStack.current.length > HISTORY) undoStack.current.shift();
    redoStack.current = [];
    apply(next, structural);
  };

  const undo = (): void => {
    const prev = undoStack.current.pop();
    if (!prev) return;
    redoStack.current.push(docRef.current);
    apply(prev, true);
  };

  const redo = (): void => {
    const next = redoStack.current.pop();
    if (!next) return;
    undoStack.current.push(docRef.current);
    apply(next, true);
  };

  /** Writes cells (doc row index, column, value); `appendRows` new rows first when pasting past the end. */
  const setCells = (cells: { row: number; c: number; v: string }[], appendRows = 0): void => {
    const d = docRef.current;
    const next = d.rows.slice();
    for (let i = 0; i < appendRows; i++) next.push(Array.from({ length: colCount }, () => ""));
    const touched = new Map<number, string[]>();
    let changed = appendRows > 0;
    for (const { row, c, v } of cells) {
      let r = touched.get(row);
      if (!r) {
        r = (next[row] ?? []).slice();
        touched.set(row, r);
      }
      if ((r[c] ?? "") === v && c < r.length) continue;
      while (r.length <= c) r.push("");
      r[c] = v;
      changed = true;
    }
    if (!changed) return;
    for (const [i, r] of touched) next[i] = r;
    commit({ ...d, rows: next }, appendRows > 0);
  };

  const range = (): { r0: number; r1: number; c0: number; c1: number } => {
    const r0 = Math.max(0, Math.min(sel.a.r, sel.f.r));
    const r1 = Math.min(Math.max(0, n - 1), Math.max(sel.a.r, sel.f.r));
    const c0 = Math.max(0, Math.min(sel.a.c, sel.f.c));
    const c1 = Math.min(colCount - 1, Math.max(sel.a.c, sel.f.c));
    return { r0, r1, c0, c1 };
  };

  const cell = (r: number, c: number): string => rows[order[r] ?? -1]?.[c] ?? "";

  const rangeValues = (): string[][] => {
    const { r0, r1, c0, c1 } = range();
    const out: string[][] = [];
    for (let r = r0; r <= r1 && n > 0; r++) {
      const line: string[] = [];
      for (let c = c0; c <= c1; c++) line.push(cell(r, c));
      out.push(line);
    }
    return out;
  };

  const clearRange = (): void => {
    const { r0, r1, c0, c1 } = range();
    const cells: { row: number; c: number; v: string }[] = [];
    for (let r = r0; r <= r1 && n > 0; r++) for (let c = c0; c <= c1; c++) if (cell(r, c) !== "") cells.push({ row: order[r]!, c, v: "" });
    setCells(cells);
  };

  const pasteBlock = (block: string[][]): void => {
    if (!editable || block.length === 0) return;
    const { r0, r1, c0, c1 } = range();
    const cells: { row: number; c: number; v: string }[] = [];
    // A single value fills the whole selection.
    if (block.length === 1 && block[0]!.length === 1 && (r1 > r0 || c1 > c0)) {
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) cells.push({ row: order[r]!, c, v: block[0]![0]! });
      setCells(cells);
      return;
    }
    const start = n === 0 ? 0 : r0;
    const extra = Math.max(0, start + block.length - n);
    const base = docRef.current.rows.length;
    block.forEach((line, i) => {
      const r = start + i;
      const row = r < n ? order[r]! : base + (r - n);
      line.forEach((v, j) => cells.push({ row, c: c0 + j, v }));
    });
    setCells(cells, extra);
    setSel({ a: { r: start, c: c0 }, f: { r: start + block.length - 1, c: c0 + Math.max(0, ...block.map((l) => l.length)) - 1 } });
  };

  const copy = (cut = false): string => {
    const textOut = toClipboardText(rangeValues());
    if (cut && editable) clearRange();
    return textOut;
  };

  const insertRows = (below: boolean, count = 1): void => {
    const d = docRef.current;
    const { r0, r1 } = range();
    const anchorRow = n === 0 ? d.rows.length : (below ? order[r1]! + 1 : order[r0]!);
    const next = d.rows.slice();
    next.splice(anchorRow, 0, ...Array.from({ length: count }, () => Array.from({ length: colCount }, () => "")));
    commit({ ...d, rows: next }, true);
    if (viewIsIdentity) {
      const r = anchorRow - dataStart;
      setSel({ a: { r, c: sel.f.c }, f: { r, c: sel.f.c } });
    }
  };

  const deleteRows = (): void => {
    if (n === 0) return;
    const d = docRef.current;
    const { r0, r1 } = range();
    const drop = new Set<number>();
    for (let r = r0; r <= r1; r++) drop.add(order[r]!);
    commit({ ...d, rows: d.rows.filter((_, i) => !drop.has(i)) }, true);
    const r = Math.max(0, Math.min(r0, n - drop.size - 1));
    setSel({ a: { r, c: sel.f.c }, f: { r, c: sel.f.c } });
  };

  const duplicateRows = (): void => {
    if (n === 0) return;
    const d = docRef.current;
    const { r0, r1 } = range();
    const picked: string[][] = [];
    for (let r = r0; r <= r1; r++) picked.push((d.rows[order[r]!] ?? []).slice());
    const next = d.rows.slice();
    next.splice(order[r1]! + 1, 0, ...picked);
    commit({ ...d, rows: next }, true);
  };

  const moveRows = (dir: 1 | -1): void => {
    if (!viewIsIdentity || n === 0) return;
    const d = docRef.current;
    const { r0, r1 } = range();
    if ((dir < 0 && r0 === 0) || (dir > 0 && r1 >= n - 1)) return;
    const next = d.rows.slice();
    const block = next.splice(dataStart + r0, r1 - r0 + 1);
    next.splice(dataStart + r0 + dir, 0, ...block);
    commit({ ...d, rows: next }, true);
    setSel({ a: { r: sel.a.r + dir, c: sel.a.c }, f: { r: sel.f.r + dir, c: sel.f.c } });
  };

  const insertColumn = (right: boolean): void => {
    const d = docRef.current;
    const { c0, c1 } = range();
    const at = right ? c1 + 1 : c0;
    const next = d.rows.map((r) => (r.length >= at && r.length > 0 ? [...r.slice(0, at), "", ...r.slice(at)] : r));
    commit({ ...d, rows: next, quotedColumns: spliceCopy(d.quotedColumns, at, 0, false), firstRowQuoted: spliceCopy(d.firstRowQuoted, at, 0, d.firstRowQuoted?.[0] ?? false) }, true);
    setWidths((w) => [...w.slice(0, at), 120, ...w.slice(at)]);
    setSort(null);
    setSel({ a: { r: sel.f.r, c: at }, f: { r: sel.f.r, c: at } });
  };

  const deleteColumns = (): void => {
    const d = docRef.current;
    const { c0, c1 } = range();
    const count = c1 - c0 + 1;
    if (count >= colCount) {
      toast(tr("Mindestens eine Spalte muss bleiben", "At least one column must remain"), "info");
      return;
    }
    const next = d.rows.map((r) => (r.length > c0 ? [...r.slice(0, c0), ...r.slice(c1 + 1)] : r));
    commit({ ...d, rows: next, quotedColumns: spliceCopy(d.quotedColumns, c0, count), firstRowQuoted: spliceCopy(d.firstRowQuoted, c0, count) }, true);
    setWidths((w) => [...w.slice(0, c0), ...w.slice(c1 + 1)]);
    setSort(null);
    const c = Math.min(c0, colCount - count - 1);
    setSel({ a: { r: sel.f.r, c }, f: { r: sel.f.r, c } });
  };

  const moveColumn = (dir: 1 | -1): void => {
    const d = docRef.current;
    const c = sel.f.c;
    const t = c + dir;
    if (t < 0 || t >= colCount) return;
    const hi = Math.max(c, t);
    const swap = <T,>(arr: T[], fill: T): T[] => {
      const out = arr.slice();
      while (out.length <= hi) out.push(fill);
      const tmp = out[c]!;
      out[c] = out[t]!;
      out[t] = tmp;
      return out;
    };
    const next = d.rows.map((r) => (r.length === 0 ? r : swap(r, "")));
    commit({ ...d, rows: next, quotedColumns: d.quotedColumns ? swap(d.quotedColumns, false) : undefined, firstRowQuoted: d.firstRowQuoted ? swap(d.firstRowQuoted, false) : undefined }, true);
    setWidths((w) => swap(w, 120));
    if (sort?.col === c) setSort({ ...sort, col: t });
    setSel({ a: { r: sel.a.r, c: t }, f: { r: sel.f.r, c: t } });
  };

  const applySort = (): void => {
    if (!sort || filter) return;
    const d = docRef.current;
    commit({ ...d, rows: [...d.rows.slice(0, dataStart), ...order.map((i) => d.rows[i]!)] }, true);
    setSort(null);
  };

  const setDelimiter = (value: string): void => {
    const d = docRef.current;
    if (value === d.delimiter) return;
    commit({ ...d, delimiter: value });
  };

  // ---- navigation -------------------------------------------------------------------------------

  const ensureVisible = (pos: Pos): void => {
    const el = scroller.current;
    if (!el) return;
    const top = HEAD_H + pos.r * ROW_H;
    if (top - HEAD_H < el.scrollTop) el.scrollTop = top - HEAD_H;
    else if (top + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H - el.clientHeight;
    let left = NUM_W;
    for (let c = 0; c < pos.c; c++) left += widths[c] ?? 120;
    const right = left + (widths[pos.c] ?? 120);
    if (left - NUM_W < el.scrollLeft) el.scrollLeft = left - NUM_W;
    else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth;
  };

  const select = (f: Pos, extend = false): void => {
    const p = { r: Math.max(0, Math.min(Math.max(0, n - 1), f.r)), c: Math.max(0, Math.min(colCount - 1, f.c)) };
    setSel((s) => (extend ? { a: s.a, f: p } : { a: p, f: p }));
    ensureVisible(p);
  };

  const focusGrid = (): void => scroller.current?.focus({ preventScroll: true });

  const startEdit = (r: number, c: number, initial?: string): void => {
    if (!editable) return;
    if (r >= 0 && n === 0) return;
    const original = r < 0 ? (rows[0]?.[c] ?? "") : cell(r, c);
    setEdit({ r, c, value: initial ?? original, original });
  };

  const finishEdit = (move: "down" | "up" | "right" | "left" | null, cancel = false): void => {
    const e = edit;
    if (!e) return;
    setEdit(null);
    if (!cancel && e.value !== e.original) {
      if (e.r < 0) setCells([{ row: 0, c: e.c, v: e.value }]);
      else setCells([{ row: order[e.r]!, c: e.c, v: e.value }]);
    }
    if (e.r >= 0 && move) {
      const d = { down: [1, 0], up: [-1, 0], right: [0, 1], left: [0, -1] }[move];
      select({ r: e.r + d[0]!, c: e.c + d[1]! });
    }
    requestAnimationFrame(focusGrid);
  };

  const menuItems = (kind: "cell" | "row" | "col"): MenuItem[] => {
    const items: MenuItem[] = [
      {
        label: tr("Kopieren", "Copy"),
        icon: Copy,
        hint: "⌘C",
        onSelect: () => void navigator.clipboard.writeText(copy()).catch((e: unknown) => toast(e, "error")),
      },
    ];
    if (!editable) {
      if (kind === "col") {
        items.push(
          { label: tr("Aufsteigend sortieren", "Sort ascending"), icon: ArrowDownAZ, separator: true, onSelect: () => setSort({ col: sel.f.c, dir: 1 }) },
          { label: tr("Absteigend sortieren", "Sort descending"), icon: ArrowUpZA, onSelect: () => setSort({ col: sel.f.c, dir: -1 }) },
        );
      }
      return items;
    }
    items.push(
      { label: tr("Ausschneiden", "Cut"), icon: Scissors, hint: "⌘X", onSelect: () => void navigator.clipboard.writeText(copy(true)).catch((e: unknown) => toast(e, "error")) },
      {
        label: tr("Einfügen", "Paste"),
        icon: ClipboardPaste,
        hint: "⌘V",
        onSelect: () =>
          void navigator.clipboard.readText().then(
            (t) => pasteBlock(parseClipboardText(t)),
            () => toast(tr("Zwischenablage nicht lesbar – bitte ⌘V verwenden", "Clipboard not readable – use ⌘V"), "info"),
          ),
      },
      { label: tr("Inhalt löschen", "Clear contents"), icon: X, hint: "⌫", onSelect: clearRange },
    );
    if (kind !== "col") {
      items.push(
        { label: tr("Zeile darüber einfügen", "Insert row above"), icon: BetweenHorizontalStart, separator: true, onSelect: () => insertRows(false) },
        { label: tr("Zeile darunter einfügen", "Insert row below"), icon: Plus, onSelect: () => insertRows(true) },
        { label: tr("Zeile duplizieren", "Duplicate row"), icon: CopyPlus, onSelect: duplicateRows },
        { label: tr("Nach oben", "Move up"), icon: ArrowUp, hint: "⌥↑", disabled: !viewIsIdentity, onSelect: () => moveRows(-1) },
        { label: tr("Nach unten", "Move down"), icon: ArrowDown, hint: "⌥↓", disabled: !viewIsIdentity, onSelect: () => moveRows(1) },
        { label: tr("Zeile(n) löschen", "Delete row(s)"), icon: Trash, danger: true, onSelect: deleteRows },
      );
    }
    if (kind !== "row") {
      items.push(
        { label: tr("Spalte links einfügen", "Insert column left"), icon: BetweenVerticalStart, separator: true, onSelect: () => insertColumn(false) },
        { label: tr("Spalte rechts einfügen", "Insert column right"), icon: Plus, onSelect: () => insertColumn(true) },
        { label: tr("Spalte nach links", "Move column left"), icon: ArrowLeft, hint: "⌥←", onSelect: () => moveColumn(-1) },
        { label: tr("Spalte nach rechts", "Move column right"), icon: ArrowRight, hint: "⌥→", onSelect: () => moveColumn(1) },
      );
      if (header && rows.length > 0) items.push({ label: tr("Spalte umbenennen", "Rename column"), icon: Pencil, onSelect: () => startEdit(-1, sel.f.c) });
      items.push(
        { label: tr("Aufsteigend sortieren", "Sort ascending"), icon: ArrowDownAZ, onSelect: () => setSort({ col: sel.f.c, dir: 1 }) },
        { label: tr("Absteigend sortieren", "Sort descending"), icon: ArrowUpZA, onSelect: () => setSort({ col: sel.f.c, dir: -1 }) },
        { label: tr("Spalte(n) löschen", "Delete column(s)"), icon: Trash, danger: true, onSelect: deleteColumns },
      );
    }
    return items;
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (edit) return;
    const mod = e.metaKey || e.ctrlKey;
    const { f } = sel;
    const page = Math.max(1, Math.floor((viewH - HEAD_H) / ROW_H) - 1);
    const key = e.key;
    const handled = (): void => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (e.altKey && editable && (key === "ArrowUp" || key === "ArrowDown")) {
      handled();
      moveRows(key === "ArrowUp" ? -1 : 1);
      return;
    }
    if (e.altKey && editable && (key === "ArrowLeft" || key === "ArrowRight")) {
      handled();
      moveColumn(key === "ArrowLeft" ? -1 : 1);
      return;
    }
    switch (key) {
      case "ArrowUp":
        handled();
        return select({ r: mod ? 0 : f.r - 1, c: f.c }, e.shiftKey);
      case "ArrowDown":
        handled();
        return select({ r: mod ? n - 1 : f.r + 1, c: f.c }, e.shiftKey);
      case "ArrowLeft":
        handled();
        return select({ r: f.r, c: mod ? 0 : f.c - 1 }, e.shiftKey);
      case "ArrowRight":
        handled();
        return select({ r: f.r, c: mod ? colCount - 1 : f.c + 1 }, e.shiftKey);
      case "PageUp":
        handled();
        return select({ r: f.r - page, c: f.c }, e.shiftKey);
      case "PageDown":
        handled();
        return select({ r: f.r + page, c: f.c }, e.shiftKey);
      case "Home":
        handled();
        return select(mod ? { r: 0, c: 0 } : { r: f.r, c: 0 }, e.shiftKey);
      case "End":
        handled();
        return select(mod ? { r: n - 1, c: colCount - 1 } : { r: f.r, c: colCount - 1 }, e.shiftKey);
      case "Tab":
        handled();
        if (e.shiftKey) return select(f.c > 0 ? { r: f.r, c: f.c - 1 } : { r: f.r - 1, c: colCount - 1 });
        return select(f.c < colCount - 1 ? { r: f.r, c: f.c + 1 } : { r: f.r + 1, c: 0 });
      case "Enter":
      case "F2":
        if (mod) return;
        handled();
        if (editable) startEdit(f.r, f.c);
        else if (key === "Enter") select({ r: f.r + (e.shiftKey ? -1 : 1), c: f.c });
        return;
      case "Escape":
        if (sel.a.r !== f.r || sel.a.c !== f.c) {
          handled();
          setSel({ a: f, f });
        }
        return;
      case "Delete":
      case "Backspace":
        if (editable) {
          handled();
          clearRange();
        }
        return;
    }
    if (mod && !e.altKey) {
      const k = key.toLowerCase();
      if (k === "a") {
        handled();
        setSel({ a: { r: 0, c: 0 }, f: { r: Math.max(0, n - 1), c: colCount - 1 } });
      } else if (k === "z" && editable) {
        handled();
        if (e.shiftKey) redo();
        else undo();
      } else if (k === "y" && editable) {
        handled();
        redo();
      } else if (k === "f") {
        handled();
        filterRef.current?.querySelector("input")?.focus();
      }
      return;
    }
    if (editable && key.length === 1 && !e.altKey) {
      handled();
      startEdit(f.r, f.c, key);
    }
  };

  // ---- rendering --------------------------------------------------------------------------------

  const first = Math.max(0, Math.floor((scrollTop - HEAD_H) / ROW_H) - OVERSCAN);
  const last = Math.min(n, first + Math.ceil(viewH / ROW_H) + OVERSCAN * 2);
  const { r0, r1, c0, c1 } = range();
  const totalWidth = NUM_W + widths.reduce((a, b) => a + b, 0);
  const cols = Array.from({ length: colCount }, (_, c) => c);

  const startResize = (e: MouseEvent, c: number): void => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = widths[c] ?? 120;
    const move = (ev: MouseEvent): void => {
      const w = Math.max(40, Math.round(startW + ev.clientX - startX));
      setWidths((prev) => prev.map((x, i) => (i === c ? w : x)));
    };
    const up = (): void => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("mp-file-resizing");
    };
    document.body.classList.add("mp-file-resizing");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const autoSize = (c: number): void => {
    let len = 3;
    const all = docRef.current.rows;
    for (let i = 0; i < Math.min(all.length, 5000); i++) len = Math.max(len, displayValue(all[i]?.[c] ?? "").length);
    setWidths((prev) => prev.map((x, i) => (i === c ? Math.round(Math.max(56, Math.min(640, 24 + len * 7.4))) : x)));
  };

  const editor = (e: Edit) => (
    <textarea
      class="mp-file-grid__input"
      value={e.value}
      rows={1}
      spellcheck={false}
      ref={(el) => {
        if (el && document.activeElement !== el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      }}
      onMouseDown={(ev) => ev.stopPropagation()}
      onDblClick={(ev) => ev.stopPropagation()}
      onInput={(ev) => setEdit({ ...e, value: (ev.currentTarget as HTMLTextAreaElement).value })}
      onBlur={() => finishEdit(null)}
      onKeyDown={(ev) => {
        if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "s") {
          // Commit, then let the panel's ⌘S handler save.
          finishEdit(null);
          return;
        }
        ev.stopPropagation();
        if (ev.key === "Escape") {
          ev.preventDefault();
          finishEdit(null, true);
        } else if (ev.key === "Enter" && (ev.altKey || ev.shiftKey)) {
          // Newline inside the cell.
          ev.preventDefault();
          const el = ev.currentTarget as HTMLTextAreaElement;
          const { selectionStart: s, selectionEnd: t } = el;
          const value = el.value.slice(0, s) + "\n" + el.value.slice(t);
          setEdit({ ...e, value });
          requestAnimationFrame(() => el.setSelectionRange(s + 1, s + 1));
        } else if (ev.key === "Enter") {
          ev.preventDefault();
          finishEdit("down");
        } else if (ev.key === "Tab") {
          ev.preventDefault();
          finishEdit(ev.shiftKey ? "left" : "right");
        }
      }}
    />
  );

  const numericSel = useMemo(() => {
    const count = (r1 - r0 + 1) * (c1 - c0 + 1);
    if (n === 0 || count < 2 || count > 200_000) return null;
    let sum = 0;
    let nums = 0;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const v = cell(r, c);
        if (v !== "" && isNumeric(v)) {
          const x = Number(v.replace(/%$/, "").replace(/,(?=\d{3}\b)/g, "").replace(",", "."));
          if (Number.isFinite(x)) {
            sum += x;
            nums++;
          }
        }
      }
    }
    return nums > 0 ? { sum, avg: sum / nums, nums } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r0, r1, c0, c1, doc, order]);

  const headerLabel = (c: number): string => (header && rows.length > 0 ? (rows[0]?.[c] ?? "") : colLetter(c));
  const focusValue = n > 0 ? cell(sel.f.r, sel.f.c) : "";

  return (
    <div class="mp-file-grid">
      <div class="mp-file-grid__bar">
        <div ref={filterRef} class="mp-file-grid__filter">
          <Input icon={Search} value={filterInput} onValue={setFilterInput} placeholder={tr("Filtern …", "Filter …")} />
        </div>
        <Checkbox checked={header} onChange={(v) => (setHeader(v), setStructure((s) => s + 1))} label={tr("Kopfzeile", "Header row")} />
        {editable ? (
          <Select
            value={doc.delimiter}
            label={tr("Trennzeichen", "Delimiter")}
            onValue={setDelimiter}
            options={[",", ";", "\t", "|"].map((d) => ({ value: d, label: `${tr("Trenner", "Delim.")} ${delimiterLabel(d)}` }))}
          />
        ) : (
          <Pill tone="neutral" title={tr("Trennzeichen", "Delimiter")}>
            {delimiterLabel(doc.delimiter)}
          </Pill>
        )}
        {sort ? (
          <Pill tone="accent" icon={sort.dir > 0 ? ArrowDownAZ : ArrowUpZA} title={tr("Nur Ansicht – Datei bleibt unverändert", "View only – file unchanged")}>
            {headerLabel(sort.col) || colLetter(sort.col)}
          </Pill>
        ) : null}
        {sort && editable && !filter ? <IconButton size="sm" icon={Check} label={tr("Sortierung in Datei übernehmen", "Apply sort to file")} onClick={applySort} /> : null}
        {sort ? <IconButton size="sm" icon={X} label={tr("Sortierung aufheben", "Clear sort")} onClick={() => setSort(null)} /> : null}
        <span class="mp-spacer" />
        {editable ? (
          <>
            <IconButton size="sm" icon={Plus} label={tr("Zeile einfügen", "Add row")} onClick={() => insertRows(true)} />
            <IconButton size="sm" icon={BetweenVerticalStart} label={tr("Spalte einfügen", "Add column")} onClick={() => insertColumn(true)} />
            <IconButton size="sm" icon={Undo2} label={tr("Widerrufen (⌘Z)", "Undo (⌘Z)")} disabled={undoStack.current.length === 0} onClick={undo} />
            <IconButton size="sm" icon={Redo2} label={tr("Wiederholen (⌘⇧Z)", "Redo (⌘⇧Z)")} disabled={redoStack.current.length === 0} onClick={redo} />
          </>
        ) : null}
      </div>
      <div
        ref={scroller}
        class="mp-file-grid__scroll"
        tabIndex={0}
        onScroll={(e) => setScrollTop((e.currentTarget as HTMLDivElement).scrollTop)}
        onKeyDown={onKeyDown}
        onCopy={(e) => {
          if (edit) return;
          e.preventDefault();
          e.clipboardData?.setData("text/plain", copy());
        }}
        onCut={(e) => {
          if (edit) return;
          e.preventDefault();
          e.clipboardData?.setData("text/plain", copy(true));
        }}
        onPaste={(e) => {
          if (edit || !editable) return;
          e.preventDefault();
          pasteBlock(parseClipboardText(e.clipboardData?.getData("text/plain") ?? ""));
        }}
      >
        <table class="mp-file-grid__table" style={{ width: `${totalWidth}px` }}>
          <colgroup>
            <col style={{ width: `${NUM_W}px` }} />
            {cols.map((c) => (
              <col key={c} style={{ width: `${widths[c] ?? 120}px` }} />
            ))}
          </colgroup>
          <thead>
            <tr style={{ height: `${HEAD_H}px` }}>
              <th
                class="mp-file-grid__corner"
                title={tr("Alles auswählen", "Select all")}
                onMouseDown={(e) => {
                  e.preventDefault();
                  setSel({ a: { r: 0, c: 0 }, f: { r: Math.max(0, n - 1), c: colCount - 1 } });
                  focusGrid();
                }}
              />
              {cols.map((c) => {
                const active = c >= c0 && c <= c1;
                const sorted = sort?.col === c ? sort.dir : 0;
                return (
                  <th
                    key={c}
                    class={`mp-file-grid__th ${active ? "is-active" : ""}`}
                    onMouseDown={(e) => {
                      if (e.button !== 0) return;
                      e.preventDefault();
                      setSel((s) => ({ a: e.shiftKey ? s.a : { r: 0, c }, f: { r: Math.max(0, n - 1), c } }));
                      focusGrid();
                    }}
                    onDblClick={() => header && rows.length > 0 && startEdit(-1, c)}
                    onContextMenu={(e) => {
                      if (!(c >= c0 && c <= c1)) setSel({ a: { r: 0, c }, f: { r: Math.max(0, n - 1), c } });
                      openMenu(e, menuItems("col"));
                    }}
                    title={header ? `${colLetter(c)} · ${headerLabel(c)}` : colLetter(c)}
                  >
                    {edit && edit.r < 0 && edit.c === c ? (
                      editor(edit)
                    ) : (
                      <span class="mp-file-grid__thlabel">
                        {header && rows.length > 0 ? <span class="mp-file-grid__letter">{colLetter(c)}</span> : null}
                        <span class="truncate">{headerLabel(c)}</span>
                      </span>
                    )}
                    <button
                      type="button"
                      class={`mp-file-grid__sort ${sorted ? "is-on" : ""}`}
                      title={tr("Sortieren", "Sort")}
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSort(sorted === 0 ? { col: c, dir: 1 } : sorted > 0 ? { col: c, dir: -1 } : null);
                      }}
                    >
                      {sorted < 0 ? <ArrowUp size={12} /> : <ArrowDown size={12} />}
                    </button>
                    <span class="mp-file-grid__resize" onMouseDown={(e) => startResize(e, c)} onDblClick={(e) => (e.stopPropagation(), autoSize(c))} />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {first > 0 ? (
              <tr class="mp-file-grid__spacer" style={{ height: `${first * ROW_H}px` }}>
                <td colSpan={colCount + 1} />
              </tr>
            ) : null}
            {order.slice(first, last).map((docRow, k) => {
              const r = first + k;
              const row = rows[docRow] ?? [];
              const rowActive = r >= r0 && r <= r1;
              return (
                <tr key={docRow} style={{ height: `${ROW_H}px` }}>
                  <th
                    class={`mp-file-grid__num ${rowActive ? "is-active" : ""}`}
                    onMouseDown={(e) => {
                      if (e.button !== 0) return;
                      e.preventDefault();
                      setSel((s) => ({ a: e.shiftKey ? s.a : { r, c: 0 }, f: { r, c: colCount - 1 } }));
                      focusGrid();
                    }}
                    onContextMenu={(e) => {
                      if (!rowActive) setSel({ a: { r, c: 0 }, f: { r, c: colCount - 1 } });
                      openMenu(e, menuItems("row"));
                    }}
                    title={viewIsIdentity ? undefined : `${tr("Zeile", "Row")} ${docRow + 1}`}
                  >
                    {docRow + 1 - dataStart}
                  </th>
                  {cols.map((c) => {
                    const v = row[c] ?? "";
                    const inRange = rowActive && c >= c0 && c <= c1;
                    const isFocus = r === sel.f.r && c === sel.f.c;
                    const editing = edit && edit.r === r && edit.c === c;
                    return (
                      <td
                        key={c}
                        class={`${inRange ? "is-sel" : ""} ${isFocus ? "is-focus" : ""} ${v !== "" && isNumeric(v) ? "is-num" : ""} ${c >= row.length ? "is-missing" : ""}`}
                        title={v.length > 40 || v.includes("\n") ? v : undefined}
                        onMouseDown={(e) => {
                          if (e.button !== 0 || editing) return;
                          e.preventDefault();
                          if (edit) finishEdit(null);
                          dragging.current = true;
                          setSel((s) => (e.shiftKey ? { a: s.a, f: { r, c } } : { a: { r, c }, f: { r, c } }));
                          focusGrid();
                        }}
                        onMouseEnter={() => {
                          if (dragging.current) setSel((s) => ({ a: s.a, f: { r, c } }));
                        }}
                        onDblClick={() => startEdit(r, c)}
                        onContextMenu={(e) => {
                          if (!inRange) setSel({ a: { r, c }, f: { r, c } });
                          openMenu(e, menuItems("cell"));
                        }}
                      >
                        {editing ? editor(edit) : displayValue(v)}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {last < n ? (
              <tr class="mp-file-grid__spacer" style={{ height: `${(n - last) * ROW_H}px` }}>
                <td colSpan={colCount + 1} />
              </tr>
            ) : null}
          </tbody>
        </table>
        {n === 0 ? (
          <div class="mp-file-grid__empty">
            {filter ? tr("Keine Treffer", "No matches") : tr("Keine Datenzeilen", "No data rows")}
            {editable && !filter ? (
              <button type="button" class="mp-link" onClick={() => insertRows(true)}>
                {tr("Zeile hinzufügen", "Add row")}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div class="mp-file-grid__status">
        <span class="mp-file-grid__ref num">
          {colLetter(sel.f.c)}
          {n > 0 ? (order[sel.f.r] ?? 0) + 1 - dataStart : ""}
        </span>
        <span class="mp-file-grid__value truncate" title={focusValue}>
          {focusValue === "" ? <span class="faint">—</span> : displayValue(focusValue)}
        </span>
        <span class="mp-spacer" />
        {numericSel ? (
          <span class="faint num">
            Σ {fmtNumber(numericSel.sum, 2)} · Ø {fmtNumber(numericSel.avg, 2)} · {fmtNumber(numericSel.nums)} {tr("Zahlen", "numbers")}
          </span>
        ) : null}
        {r1 > r0 || c1 > c0 ? (
          <span class="faint num">
            {r1 - r0 + 1} × {c1 - c0 + 1}
          </span>
        ) : null}
        <span class="faint num">
          {filter ? `${fmtNumber(n)} / ` : ""}
          {fmtNumber(rows.length - dataStart)} {tr("Zeilen", "rows")} · {fmtNumber(colCount)} {tr("Spalten", "columns")}
        </span>
      </div>
    </div>
  );
}
