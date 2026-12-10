// Line breaks, lists and task lists inside Markdown table cells (WYSIWYG editor). GFM cells hold one line of inline
// content, so a break is stored as `<br>` and list items are plain line prefixes ("• ", "1. ", "☐ "/"☑ ") that every
// Markdown renderer shows as is. Pure; unit-tested.

export const BULLET = "• ";
export const TASK_OPEN = "☐";
export const TASK_DONE = "☑";

export type CellListKind = "bullet" | "ordered" | "task";

export interface CellListPrefix {
  kind: CellListKind;
  /** Prefix text including the trailing space, e.g. "12. ". */
  text: string;
  /** For ordered items: the number. */
  number?: number;
}

const ORDERED = /^(\d{1,4})\. /;
const TASK = /^[☐☑] /;

/** The list prefix a cell line starts with, or null. */
export function cellListPrefix(line: string): CellListPrefix | null {
  if (line.startsWith(BULLET)) return { kind: "bullet", text: BULLET };
  if (TASK.test(line)) return { kind: "task", text: line.slice(0, 2) };
  const m = ORDERED.exec(line);
  if (m?.[1]) return { kind: "ordered", text: m[0], number: Number(m[1]) };
  return null;
}

/** Prefix of a new item of `kind`, continuing after `previous` (ordered lists count up, tasks start open). */
export function itemPrefix(kind: CellListKind, previous?: CellListPrefix | null): string {
  if (kind === "bullet") return BULLET;
  if (kind === "task") return `${TASK_OPEN} `;
  return `${previous?.kind === "ordered" && previous.number ? previous.number + 1 : 1}. `;
}

/**
 * What ⇧Enter does at the end of a cell line: continue a list (break + next prefix), end it when the line is only
 * a prefix (remove the prefix, no break), or insert a plain break.
 */
export function continueCellLine(line: string): { action: "continue"; prefix: string } | { action: "end"; remove: number } | { action: "break" } {
  const prefix = cellListPrefix(line);
  if (!prefix) return { action: "break" };
  if (line.trim() === prefix.text.trim()) return { action: "end", remove: prefix.text.length };
  return { action: "continue", prefix: itemPrefix(prefix.kind, prefix) };
}

/** ☐ ↔ ☑; null for any other character. */
export function toggledTask(char: string): string | null {
  if (char === TASK_OPEN) return TASK_DONE;
  if (char === TASK_DONE) return TASK_OPEN;
  return null;
}

export interface CellMenuItem {
  id: "bullet" | "ordered" | "task" | "break";
  label: string;
  hint: string;
  /** Extra search words (both languages). */
  keywords: string;
}

export function cellMenuItems(t: (de: string, en: string) => string): CellMenuItem[] {
  return [
    { id: "bullet", label: t("Aufzählung", "Bullet list"), hint: "•", keywords: "liste list bullet aufzählung punkt" },
    { id: "ordered", label: t("Nummerierte Liste", "Numbered list"), hint: "1.", keywords: "liste list nummer number ordered" },
    { id: "task", label: t("Aufgabenliste", "Task list"), hint: TASK_OPEN, keywords: "todo task aufgabe checkbox liste list" },
    { id: "break", label: t("Zeilenumbruch", "Line break"), hint: "⇧⏎", keywords: "umbruch break zeile line newline" },
  ];
}

/** Items matching the text typed after "/" (label or keywords, case-insensitive). */
export function filterCellMenu(items: CellMenuItem[], filter: string): CellMenuItem[] {
  const q = filter.trim().toLowerCase();
  if (!q) return items;
  return items.filter((i) => i.label.toLowerCase().includes(q) || i.keywords.includes(q));
}

/** "/filter" at the start of a cell line (cell start or after a break) → the filter, else null. */
export function cellSlashFilter(lineBeforeCaret: string): string | null {
  const m = /^\/([\p{L}\p{N} ]{0,24})$/u.exec(lineBeforeCaret);
  return m ? (m[1] ?? "") : null;
}

// ---- mdast ----------------------------------------------------------------------------------------------------

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
}

const BR = /^<br\s*\/?>$/i;

/** `<br>` (raw HTML) inside table cells → `break` nodes, so they show as line breaks in the editor. */
export function cellBreaksFromHtml(tree: MdNode): void {
  const walk = (node: MdNode, inCell: boolean): void => {
    const children = node.children;
    if (!children) return;
    const cell = inCell || node.type === "tableCell";
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (!child) continue;
      if (cell && child.type === "html" && BR.test((child.value ?? "").trim())) children[i] = { type: "break" };
      else walk(child, cell);
    }
  };
  walk(tree, false);
}
