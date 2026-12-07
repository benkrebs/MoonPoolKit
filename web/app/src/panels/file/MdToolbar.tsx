// Formatting toolbar for the Markdown editor (operates on the current CodeMirror view).

import type { EditorView } from "@codemirror/view";
import { redo, undo } from "@codemirror/commands";
import { openSearchPanel } from "@codemirror/search";
import type { LucideIcon } from "lucide-preact";
import {
  Code,
  Heading1,
  Heading2,
  Heading3,
  Image,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Redo2,
  Search,
  SquareCode,
  Strikethrough,
  Table,
  TextQuote,
  Undo2,
} from "lucide-preact";
import { tr } from "../../i18n.ts";
import { applyMd, MD_SHORTCUTS, type MdAction } from "./cm.ts";

interface Item {
  action: MdAction;
  icon?: LucideIcon;
  glyph?: string;
  label: () => string;
}

const GROUPS: Item[][] = [
  [
    { action: "h1", icon: Heading1, label: () => tr("Überschrift 1", "Heading 1") },
    { action: "h2", icon: Heading2, label: () => tr("Überschrift 2", "Heading 2") },
    { action: "h3", icon: Heading3, label: () => tr("Überschrift 3", "Heading 3") },
  ],
  [
    { action: "bold", glyph: "B", label: () => tr("Fett", "Bold") },
    { action: "italic", icon: Italic, label: () => tr("Kursiv", "Italic") },
    { action: "strike", icon: Strikethrough, label: () => tr("Durchgestrichen", "Strikethrough") },
    { action: "code", icon: Code, label: () => tr("Inline-Code", "Inline code") },
    { action: "codeblock", icon: SquareCode, label: () => tr("Codeblock", "Code block") },
  ],
  [
    { action: "link", icon: Link, label: () => tr("Link", "Link") },
    { action: "image", icon: Image, label: () => tr("Bild", "Image") },
  ],
  [
    { action: "ul", icon: List, label: () => tr("Aufzählung", "Bullet list") },
    { action: "ol", icon: ListOrdered, label: () => tr("Nummerierte Liste", "Numbered list") },
    { action: "task", icon: ListChecks, label: () => tr("Checkliste", "Checklist") },
    { action: "quote", icon: TextQuote, label: () => tr("Zitat", "Quote") },
  ],
  [
    { action: "table", icon: Table, label: () => tr("Tabelle einfügen", "Insert table") },
    { action: "hr", icon: Minus, label: () => tr("Trennlinie", "Horizontal rule") },
  ],
];

export function MdToolbar({ view, disabled }: { view: EditorView | null; disabled?: boolean }) {
  const run = (fn: (v: EditorView) => unknown): void => {
    if (!view) return;
    fn(view);
    view.focus();
  };
  return (
    <div class="mp-file-mdbar" role="toolbar" aria-label={tr("Formatierung", "Formatting")}>
      {GROUPS.map((group, i) => (
        <div key={i} class="mp-file-mdbar__group">
          {group.map((item) => {
            const hint = MD_SHORTCUTS[item.action];
            const label = hint ? `${item.label()} (${hint})` : item.label();
            return (
              <button
                key={item.action}
                type="button"
                class="mp-file-mdbar__btn"
                title={label}
                aria-label={label}
                disabled={disabled || !view}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => run((v) => applyMd(v, item.action))}
              >
                {item.icon ? <item.icon size={15} strokeWidth={2} /> : <span class={`mp-file-mdbar__glyph is-${item.action}`}>{item.glyph}</span>}
              </button>
            );
          })}
        </div>
      ))}
      <div class="mp-file-mdbar__group">
        <button type="button" class="mp-file-mdbar__btn" title={tr("Widerrufen (⌘Z)", "Undo (⌘Z)")} disabled={disabled || !view} onMouseDown={(e) => e.preventDefault()} onClick={() => run(undo)}>
          <Undo2 size={15} />
        </button>
        <button type="button" class="mp-file-mdbar__btn" title={tr("Wiederholen (⌘⇧Z)", "Redo (⌘⇧Z)")} disabled={disabled || !view} onMouseDown={(e) => e.preventDefault()} onClick={() => run(redo)}>
          <Redo2 size={15} />
        </button>
        <button type="button" class="mp-file-mdbar__btn" title={tr("Suchen & Ersetzen (⌘F)", "Find & replace (⌘F)")} disabled={!view} onMouseDown={(e) => e.preventDefault()} onClick={() => run(openSearchPanel)}>
          <Search size={15} />
        </button>
      </div>
    </div>
  );
}
