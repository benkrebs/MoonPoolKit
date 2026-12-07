// Editor ↔ preview scroll sync via the `data-line` markers of the rendered Markdown blocks (fractional lines,
// linear interpolation between neighbouring blocks).

import type { EditorView } from "@codemirror/view";

interface Block {
  line: number;
  top: number;
}

function previewBlocks(container: HTMLElement): Block[] {
  const base = container.getBoundingClientRect().top - container.scrollTop;
  const out: Block[] = [];
  for (const el of container.querySelectorAll<HTMLElement>("[data-line]")) {
    const line = Number(el.dataset.line);
    if (Number.isFinite(line)) out.push({ line, top: el.getBoundingClientRect().top - base });
  }
  return out;
}

/** Fractional source line at the top of the preview viewport. */
export function previewTopLine(container: HTMLElement): number {
  const blocks = previewBlocks(container);
  const y = container.scrollTop;
  if (blocks.length === 0) return 1;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    const next = blocks[i + 1];
    if (!next || next.top > y) {
      if (!next || y < b.top) return b.line;
      const span = Math.max(1, next.top - b.top);
      return b.line + ((y - b.top) / span) * (next.line - b.line);
    }
  }
  return blocks[blocks.length - 1]!.line;
}

/** Scrolls the preview so the given fractional source line is at the top. */
export function scrollPreviewToLine(container: HTMLElement, line: number, smooth = false): void {
  const blocks = previewBlocks(container);
  if (blocks.length === 0) return;
  let top = 0;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    const next = blocks[i + 1];
    if (!next || next.line > line) {
      if (!next || line <= b.line) top = b.top;
      else top = b.top + ((line - b.line) / Math.max(1, next.line - b.line)) * (next.top - b.top);
      break;
    }
  }
  container.scrollTo({ top: Math.max(0, top - 4), behavior: smooth ? "smooth" : "auto" });
}

/** Fractional line at the top of the editor viewport. */
export function editorTopLine(view: EditorView): number {
  const y = view.scrollDOM.scrollTop;
  const block = view.lineBlockAtHeight(y);
  const line = view.state.doc.lineAt(block.from).number;
  return line + Math.max(0, Math.min(1, (y - block.top) / Math.max(1, block.height)));
}

export function scrollEditorToLine(view: EditorView, line: number): void {
  const doc = view.state.doc;
  const n = Math.max(1, Math.min(doc.lines, Math.floor(line)));
  const block = view.lineBlockAt(doc.line(n).from);
  view.scrollDOM.scrollTop = block.top + (line - n) * block.height;
}
