// Table cells in the Markdown WYSIWYG editor: ⇧Enter inserts a line break (stored as `<br>`, continues "• ", "1. ",
// "☐ " lists, an empty item ends the list), "/" at the start of a cell line opens a small menu (bullet, numbered and
// task list, line break), ☐/☑ toggle on click. Crepe's own slash menu inserts block nodes, which a GFM cell cannot
// hold – inside cells it stays closed (`inCell()` for its `buildMenu`).

import type { Node as PMNode, ResolvedPos } from "@milkdown/kit/prose/model";
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import type { RemarkPluginRaw } from "@milkdown/kit/transformer";
import { $prose, $remark } from "@milkdown/kit/utils";
import { defaultHandlers, type Handle } from "mdast-util-to-markdown";
import { tr as t } from "../../i18n.ts";
import {
  TASK_DONE,
  TASK_OPEN,
  cellBreaksFromHtml,
  cellListPrefix,
  cellMenuItems,
  cellSlashFilter,
  continueCellLine,
  filterCellMenu,
  itemPrefix,
  toggledTask,
  type CellMenuItem,
} from "../../lib/markdown-cells.ts";

/** Cell paragraph around the caret, split into lines at hard breaks. */
interface CellLine {
  /** Absolute position where the caret's line starts (cell start or after a hard break). */
  start: number;
  end: number;
  text: string;
  beforeCaret: string;
  /** Text of the line above in the same cell, if any. */
  previous: string | null;
}

function isCell(node: PMNode | undefined): boolean {
  const role = node?.type.spec.tableRole as string | undefined;
  return role === "cell" || role === "header_cell";
}

function cellParagraph($pos: ResolvedPos): boolean {
  return $pos.parent.type.name === "paragraph" && $pos.depth > 0 && isCell($pos.node($pos.depth - 1));
}

function cellLine(state: EditorState): CellLine | null {
  const { selection } = state;
  // Cell selections (several cells, whole cell) are left to the table plugin.
  if (!(selection instanceof TextSelection)) return null;
  const $from = selection.$from;
  if (!cellParagraph($from) || selection.$to.parent !== $from.parent) return null;
  const para = $from.parent;
  const base = $from.start();
  const caret = $from.parentOffset;
  // Line boundaries = hard breaks.
  const breaks: number[] = [];
  para.forEach((child, offset) => {
    if (child.type.name === "hardbreak") breaks.push(offset);
  });
  let lineStart = 0;
  let prevStart: number | null = null;
  for (const b of breaks) {
    if (b < caret) {
      prevStart = lineStart;
      lineStart = b + 1;
    }
  }
  const nextBreak = breaks.find((b) => b >= caret);
  const lineEnd = nextBreak ?? para.content.size;
  const text = para.textBetween(lineStart, lineEnd, undefined, "\uFFFC");
  const previous = prevStart === null ? null : para.textBetween(prevStart, lineStart - 1, undefined, "\uFFFC");
  return { start: base + lineStart, end: base + lineEnd, text, beforeCaret: para.textBetween(lineStart, caret, undefined, "\uFFFC"), previous };
}

function hardBreak(state: EditorState): PMNode | null {
  return state.schema.nodes.hardbreak?.create() ?? null;
}

// ---- ⇧Enter -------------------------------------------------------------------------------------------------------

function shiftEnter(view: EditorView): boolean {
  // The first click into a cell selects its paragraph as a node (Crepe's table view): break at its end.
  const sel = view.state.selection;
  if (sel instanceof NodeSelection && sel.node.type.name === "paragraph" && isCell(view.state.doc.resolve(sel.from).parent)) {
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, sel.to - 1)));
  }
  const { state } = view;
  const line = cellLine(state);
  const br = hardBreak(state);
  if (!line || !br) return false;
  const atEnd = state.selection.empty && state.selection.from === line.end;
  const step = atEnd ? continueCellLine(line.text) : ({ action: "break" } as const);
  let tr: Transaction;
  if (step.action === "end") {
    tr = state.tr.delete(line.start, line.start + step.remove);
  } else {
    tr = state.tr.replaceSelectionWith(br, false);
    if (step.action === "continue") tr = tr.insertText(step.prefix);
  }
  view.dispatch(tr.scrollIntoView());
  return true;
}

// ---- "/" menu -------------------------------------------------------------------------------------------------------

class CellMenu {
  private readonly el: HTMLDivElement;
  private items: CellMenuItem[] = [];
  private index = 0;
  private open = false;
  /** Caret position where Escape closed the menu; it stays closed until the caret moves. */
  private dismissedAt: number | null = null;
  private range: { from: number; to: number; line: CellLine } | null = null;
  inCell = false;

  constructor(private view: EditorView) {
    this.el = document.createElement("div");
    this.el.className = "mp-cell-menu";
    this.el.setAttribute("role", "listbox");
    this.el.hidden = true;
    // Keep the editor focused while picking with the mouse.
    this.el.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const target = (e.target as HTMLElement).closest<HTMLElement>("[data-index]");
      if (target) this.apply(Number(target.dataset.index));
    });
    document.body.append(this.el);
    window.addEventListener("scroll", this.reposition, true);
  }

  private readonly reposition = (): void => {
    if (this.open && this.range) this.place(this.range.to);
  };

  update(view: EditorView): void {
    this.view = view;
    const { state } = view;
    const line = state.selection.empty ? cellLine(state) : null;
    this.inCell = cellParagraph(state.selection.$from);
    const filter = line && view.editable && view.hasFocus() ? cellSlashFilter(line.beforeCaret) : null;
    if (filter === null || state.selection.from === this.dismissedAt) {
      if (filter === null) this.dismissedAt = null;
      this.hide();
      return;
    }
    const items = filterCellMenu(cellMenuItems(t), filter);
    if (items.length === 0) {
      this.hide();
      return;
    }
    const changed = items.map((i) => i.id).join() !== this.items.map((i) => i.id).join();
    this.items = items;
    if (changed || !this.open) this.index = 0;
    this.range = { from: line!.start, to: state.selection.from, line: line! };
    this.render();
    this.place(state.selection.from);
  }

  private render(): void {
    this.el.replaceChildren(
      ...this.items.map((item, i) => {
        const row = document.createElement("div");
        row.className = `mp-cell-menu__item${i === this.index ? " is-active" : ""}`;
        row.dataset.index = String(i);
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(i === this.index));
        const hint = document.createElement("span");
        hint.className = "mp-cell-menu__hint";
        hint.textContent = item.hint;
        const label = document.createElement("span");
        label.textContent = item.label;
        row.append(hint, label);
        return row;
      }),
    );
    this.el.hidden = false;
    this.open = true;
  }

  private place(pos: number): void {
    try {
      const c = this.view.coordsAtPos(pos);
      const height = this.el.offsetHeight;
      const below = c.bottom + 6 + height <= window.innerHeight;
      this.el.style.left = `${Math.max(8, Math.min(c.left, window.innerWidth - this.el.offsetWidth - 8))}px`;
      this.el.style.top = `${below ? c.bottom + 6 : c.top - height - 6}px`;
    } catch {
      this.hide();
    }
  }

  hide(): void {
    if (!this.open) return;
    this.open = false;
    this.el.hidden = true;
  }

  /** Keys while the menu is open; true = handled. */
  key(e: KeyboardEvent): boolean {
    if (!this.open) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const n = this.items.length;
      this.index = (this.index + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
      this.render();
      return true;
    }
    if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
      this.apply(this.index);
      return true;
    }
    if (e.key === "Escape") {
      this.dismissedAt = this.view.state.selection.from;
      this.hide();
      return true;
    }
    return false;
  }

  private apply(index: number): void {
    const item = this.items[index];
    const range = this.range;
    if (!item || !range) return;
    const { state } = this.view;
    let tr = state.tr.delete(range.from, range.to);
    if (item.id === "break") {
      const br = hardBreak(state);
      if (br) tr = tr.replaceSelectionWith(br, false);
    } else {
      const previous = range.line.previous === null ? null : cellListPrefix(range.line.previous);
      tr = tr.insertText(itemPrefix(item.id, previous), range.from);
    }
    this.hide();
    this.view.dispatch(tr.scrollIntoView());
    this.view.focus();
  }

  destroy(): void {
    window.removeEventListener("scroll", this.reposition, true);
    this.el.remove();
  }
}

// ---- ☐/☑ ----------------------------------------------------------------------------------------------------------

function taskDecorations(doc: PMNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.spec.tableRole === "table") return true;
    if (!isCell(node)) return node.isBlock && !node.isTextblock;
    node.descendants((child, childPos) => {
      if (!child.isText || !child.text) return true;
      const text = child.text;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch !== TASK_OPEN && ch !== TASK_DONE) continue;
        const from = pos + 1 + childPos + i;
        decorations.push(Decoration.inline(from, from + 1, { class: `mp-cell-task${ch === TASK_DONE ? " is-done" : ""}`, "data-task": "1" }));
      }
      return false;
    });
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

function toggleTaskAt(view: EditorView, target: HTMLElement): boolean {
  if (!view.editable) return false;
  const pos = view.posAtDOM(target, 0);
  const char = view.state.doc.textBetween(pos, pos + 1);
  const next = toggledTask(char);
  if (!next) return false;
  view.dispatch(view.state.tr.insertText(next, pos, pos + 1));
  return true;
}

// ---- plugins ------------------------------------------------------------------------------------------------------

const cellKey = new PluginKey<DecorationSet>("mp-table-cells");

/** `<br>` in cells ↔ hard breaks: parse turns the HTML into breaks, stringify writes breaks inside cells as `<br>`. */
function remarkCellBreaks(this: unknown) {
  const data = (this as { data: () => Record<string, unknown> }).data();
  const extensions = (data.toMarkdownExtensions ??= []) as unknown[];
  const breakInCell: Handle = (node, parent, state, info) =>
    (state.stack as string[]).includes("tableCell") ? "<br>" : defaultHandlers.break(node, parent, state, info);
  extensions.push({ handlers: { break: breakInCell } });
  return (tree: unknown) => cellBreaksFromHtml(tree as Parameters<typeof cellBreaksFromHtml>[0]);
}

const cellBreaksRemark = $remark("mpCellBreaks", () => remarkCellBreaks as unknown as RemarkPluginRaw<unknown>);

export function createCellFeatures() {
  let menu: CellMenu | null = null;
  const prose = $prose(
    () =>
      new Plugin<DecorationSet>({
        key: cellKey,
        state: {
          init: (_config, state) => taskDecorations(state.doc),
          apply: (tr, old) => (tr.docChanged ? taskDecorations(tr.doc) : old),
        },
        view: (view) => {
          menu = new CellMenu(view);
          // Native capture listener: the table node view of Crepe stops mouse events before ProseMirror's
          // handleDOMEvents would see them.
          const onMouseDown = (e: MouseEvent): void => {
            const target = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-task]");
            if (!target || e.button !== 0 || !toggleTaskAt(view, target)) return;
            e.preventDefault();
            e.stopPropagation();
          };
          view.dom.addEventListener("mousedown", onMouseDown, true);
          return {
            update: (v) => menu?.update(v),
            destroy: () => {
              view.dom.removeEventListener("mousedown", onMouseDown, true);
              menu?.destroy();
            },
          };
        },
        props: {
          decorations: (state) => cellKey.getState(state),
          // DOM handlers run before every keymap (hard break, table navigation, Crepe's menu).
          handleDOMEvents: {
            keydown: (view, e) => {
              if (menu?.key(e)) {
                e.preventDefault();
                return true;
              }
              if (e.key === "Enter" && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing && view.editable && shiftEnter(view)) {
                e.preventDefault();
                return true;
              }
              return false;
            },
            blur: () => {
              menu?.hide();
              return false;
            },
          },
        },
      }),
  );
  return {
    plugins: [cellBreaksRemark, prose].flat(),
    /** Caret in a table cell: Crepe's slash menu (block nodes) stays closed there. */
    inCell: (): boolean => menu?.inCell ?? false,
  };
}
