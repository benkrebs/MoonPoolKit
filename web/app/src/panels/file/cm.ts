// CodeMirror 6 setup for the file panel: MoonPool theme + highlight style, language loading via language-data,
// the shared extension stack and the Markdown formatting commands/keymap.

import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { EditorSelection, EditorState, Prec, type Extension } from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
  type KeyBinding,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { lang, tr } from "../../i18n.ts";
import { basename, type FileKind } from "../../lib/filetypes.ts";

export const moonpoolTheme = EditorView.theme(
  {
    "&": { color: "var(--fg)", backgroundColor: "transparent", height: "100%", fontSize: "var(--mp-file-fs, 13px)" },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.65" },
    ".cm-content": { caretColor: "var(--glow)", padding: "12px 0 40vh" },
    ".cm-line": { padding: "0 16px 0 10px" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--glow)", borderLeftWidth: "2px" },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
      backgroundColor: "rgba(31, 232, 242, 0.2) !important",
    },
    ".cm-activeLine": { backgroundColor: "rgba(126, 253, 254, 0.035)" },
    ".cm-gutters": { backgroundColor: "rgba(1, 11, 44, 0.35)", color: "var(--faint)", border: "none", borderRight: "1px solid var(--line)" },
    ".cm-activeLineGutter": { backgroundColor: "rgba(126, 253, 254, 0.06)", color: "var(--glow-soft)" },
    ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px 0 14px", minWidth: "36px" },
    ".cm-foldGutter .cm-gutterElement": { padding: "0 4px", color: "var(--faint)" },
    ".cm-foldPlaceholder": { backgroundColor: "var(--raised)", border: "1px solid var(--line-strong)", color: "var(--muted)", borderRadius: "4px", padding: "0 6px" },
    ".cm-matchingBracket, &.cm-focused .cm-matchingBracket": { backgroundColor: "rgba(31, 232, 242, 0.16)", outline: "1px solid rgba(31, 232, 242, 0.45)" },
    ".cm-nonmatchingBracket": { backgroundColor: "rgba(255, 107, 138, 0.2)" },
    ".cm-searchMatch": { backgroundColor: "rgba(255, 216, 77, 0.2)", outline: "1px solid rgba(255, 216, 77, 0.45)", borderRadius: "2px" },
    ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "rgba(255, 216, 77, 0.45)" },
    ".cm-selectionMatch": { backgroundColor: "rgba(126, 253, 254, 0.1)" },
    ".cm-specialChar": { color: "var(--blocked)" },
    ".cm-panels": { backgroundColor: "var(--panel-2)", color: "var(--fg)" },
    ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--line)" },
    ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--line)" },
    ".cm-panel.cm-search": { padding: "8px 10px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px", fontSize: "12px" },
    ".cm-panel.cm-search br": { flexBasis: "100%", height: 0, content: "''" },
    ".cm-panel.cm-search label": { display: "inline-flex", alignItems: "center", gap: "4px", color: "var(--muted)", fontSize: "12px" },
    ".cm-panel.cm-search [name=close]": { position: "absolute", top: "6px", right: "8px", color: "var(--muted)", fontSize: "16px", cursor: "pointer" },
    ".cm-textfield": {
      backgroundColor: "rgba(1, 11, 44, 0.6)",
      border: "1px solid var(--line-strong)",
      borderRadius: "6px",
      color: "var(--fg)",
      padding: "4px 8px",
      fontSize: "12px",
      fontFamily: "var(--mono)",
      outline: "none",
      minWidth: "180px",
    },
    ".cm-textfield:focus": { borderColor: "var(--glow)", boxShadow: "0 0 0 3px rgba(31, 232, 242, 0.15)" },
    ".cm-button": {
      backgroundImage: "none",
      backgroundColor: "rgba(126, 253, 254, 0.06)",
      border: "1px solid var(--line-strong)",
      borderRadius: "6px",
      color: "var(--fg-2)",
      padding: "3px 10px",
      fontSize: "12px",
      cursor: "pointer",
    },
    ".cm-button:hover": { backgroundColor: "rgba(126, 253, 254, 0.12)", color: "var(--fg)" },
    ".cm-tooltip": { backgroundColor: "var(--panel-2)", border: "1px solid var(--line-strong)", borderRadius: "8px", boxShadow: "var(--shadow-2)", color: "var(--fg)" },
    ".cm-tooltip-autocomplete > ul > li": { padding: "2px 8px !important" },
    ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--selected)", color: "var(--fg)" },
    ".cm-gotoLine": { padding: "8px 10px" },
  },
  { dark: true },
);

export const moonpoolHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier, t.definitionKeyword, t.moduleKeyword], color: "#5aa9ff" },
  { tag: [t.controlKeyword], color: "#b79cff" },
  { tag: [t.string, t.special(t.string), t.character, t.inserted], color: "#3be0a0" },
  { tag: [t.regexp, t.escape], color: "#ffd84d" },
  { tag: [t.number, t.bool, t.null, t.atom, t.unit], color: "#f5c76e" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "#5d7499", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], color: "#7efdfe" },
  { tag: [t.definition(t.variableName), t.definition(t.propertyName)], color: "#e6f4ff" },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName)], color: "#1fe8f2" },
  { tag: [t.propertyName, t.attributeValue], color: "#bcd0ea" },
  { tag: [t.variableName, t.labelName], color: "#e6f4ff" },
  { tag: [t.tagName, t.angleBracket], color: "#ff8fab" },
  { tag: [t.attributeName], color: "#f5c76e" },
  { tag: [t.self, t.special(t.variableName)], color: "#b79cff" },
  { tag: [t.operator, t.punctuation, t.separator, t.bracket], color: "#8fa6cf" },
  { tag: [t.meta, t.processingInstruction, t.annotation], color: "#8ea7c7" },
  { tag: [t.deleted, t.invalid], color: "#ff6b8a" },
  { tag: t.changed, color: "#f5c76e" },
  // Markdown
  { tag: t.heading1, color: "#1fe8f2", fontWeight: "700", fontSize: "1.3em" },
  { tag: t.heading2, color: "#1fe8f2", fontWeight: "700", fontSize: "1.18em" },
  { tag: t.heading3, color: "#1fe8f2", fontWeight: "700", fontSize: "1.08em" },
  { tag: [t.heading4, t.heading5, t.heading6, t.heading], color: "#1fe8f2", fontWeight: "700" },
  { tag: t.strong, fontWeight: "700", color: "#ffffff" },
  { tag: t.emphasis, fontStyle: "italic", color: "#e6f4ff" },
  { tag: t.strikethrough, textDecoration: "line-through", color: "#8ea7c7" },
  { tag: t.link, color: "#7efdfe" },
  { tag: t.url, color: "#8ea7c7", textDecoration: "underline" },
  { tag: t.monospace, color: "#befbfe", backgroundColor: "rgba(126, 253, 254, 0.06)", borderRadius: "3px" },
  { tag: t.quote, color: "#8ea7c7", fontStyle: "italic" },
  { tag: t.list, color: "#e6f4ff" },
  { tag: t.contentSeparator, color: "#5d7499" },
]);

/** Language support for a file (Markdown with nested fenced-code languages; others by file name). */
export async function loadLanguage(path: string, kind: FileKind): Promise<Extension | null> {
  if (kind === "markdown") return markdown({ base: markdownLanguage, codeLanguages: languages });
  if (kind === "csv" || kind === "binary") return null;
  const name = basename(path);
  let desc = LanguageDescription.matchFilename(languages, name);
  if (!desc && (kind === "html" || kind === "svg")) desc = LanguageDescription.matchLanguageName(languages, kind === "svg" ? "xml" : "html");
  if (!desc && name.startsWith(".env")) desc = LanguageDescription.matchLanguageName(languages, "shell");
  if (!desc) return null;
  try {
    return await desc.load();
  } catch {
    return null;
  }
}

/** Language label for the footer. */
export function languageName(path: string, kind: FileKind): string | null {
  if (kind === "markdown") return "Markdown";
  if (kind === "csv") return null;
  return LanguageDescription.matchFilename(languages, basename(path))?.name ?? null;
}

function searchPhrases(): Extension {
  if (lang.value !== "de") return [];
  return EditorState.phrases.of({
    Find: "Suchen",
    Replace: "Ersetzen",
    next: "weiter",
    previous: "zurück",
    all: "alle",
    "match case": "Groß/klein",
    "by word": "ganzes Wort",
    regexp: "RegExp",
    replace: "ersetzen",
    "replace all": "alle ersetzen",
    close: "schließen",
    "Go to line": "Gehe zu Zeile",
    go: "los",
    "current match": "aktueller Treffer",
    "on line": "in Zeile",
    "replaced match on line $": "Treffer in Zeile $ ersetzt",
    "replaced $ matches": "$ Treffer ersetzt",
    "Folded lines": "Eingeklappte Zeilen",
    "Unfolded lines": "Ausgeklappte Zeilen",
    "Fold line": "Zeile einklappen",
    "Unfold line": "Zeile ausklappen",
  });
}

/** The editor stack shared by all text kinds (language, read-only and wrapping live in compartments). */
export function baseExtensions(opts: { gutter: boolean; fold: boolean }): Extension[] {
  return [
    opts.gutter ? [lineNumbers(), highlightActiveLineGutter()] : [],
    opts.fold ? foldGutter({ openText: "▾", closedText: "▸" }) : [],
    highlightSpecialChars(),
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    syntaxHighlighting(moonpoolHighlight, { fallback: true }),
    bracketMatching(),
    closeBrackets(),
    autocompletion({ activateOnTyping: false }),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true }),
    searchPhrases(),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, indentWithTab]),
    moonpoolTheme,
  ];
}

// ---- Markdown formatting ------------------------------------------------------------------------

export type MdAction =
  | "h1"
  | "h2"
  | "h3"
  | "bold"
  | "italic"
  | "strike"
  | "code"
  | "codeblock"
  | "link"
  | "image"
  | "ul"
  | "ol"
  | "task"
  | "quote"
  | "table"
  | "hr";

/** Wraps (or unwraps) every selection in inline markers. */
function toggleInline(view: EditorView, mark: string, placeholder: string): boolean {
  const { state } = view;
  view.dispatch(
    state.changeByRange((range) => {
      const { from, to } = range;
      const before = state.sliceDoc(Math.max(0, from - mark.length), from);
      const after = state.sliceDoc(to, to + mark.length);
      if (before === mark && after === mark) {
        return {
          changes: [
            { from: from - mark.length, to: from },
            { from: to, to: to + mark.length },
          ],
          range: EditorSelection.range(from - mark.length, to - mark.length),
        };
      }
      const selected = state.sliceDoc(from, to);
      if (selected.length >= mark.length * 2 && selected.startsWith(mark) && selected.endsWith(mark)) {
        const inner = selected.slice(mark.length, selected.length - mark.length);
        return { changes: { from, to, insert: inner }, range: EditorSelection.range(from, from + inner.length) };
      }
      const text = selected || placeholder;
      return {
        changes: { from, to, insert: mark + text + mark },
        range: EditorSelection.range(from + mark.length, from + mark.length + text.length),
      };
    }),
    { userEvent: "input.format", scrollIntoView: true },
  );
  return true;
}

const PREFIXES: Record<"h1" | "h2" | "h3" | "ul" | "ol" | "task" | "quote", RegExp> = {
  h1: /^#\s+/,
  h2: /^##\s+/,
  h3: /^###\s+/,
  ul: /^(\s*)[-*+]\s+(?!\[[ xX]\]\s)/,
  ol: /^(\s*)\d+[.)]\s+/,
  task: /^(\s*)[-*+]\s+\[[ xX]\]\s+/,
  quote: /^>\s?/,
};
const ANY_BLOCK_PREFIX = /^(\s*)(?:#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+|>\s?)/;

/** Toggles a line prefix (heading level, list, checklist, quote) on all selected lines. */
function toggleLinePrefix(view: EditorView, kind: keyof typeof PREFIXES): boolean {
  const { state } = view;
  const lines: number[] = [];
  for (const r of state.selection.ranges) {
    const first = state.doc.lineAt(r.from).number;
    const last = state.doc.lineAt(r.to).number;
    for (let n = first; n <= last; n++) if (!lines.includes(n)) lines.push(n);
  }
  lines.sort((a, b) => a - b);
  const re = PREFIXES[kind];
  const all = lines.every((n) => re.test(state.doc.line(n).text));
  const changes = lines.map((n, i) => {
    const line = state.doc.line(n);
    const existing = ANY_BLOCK_PREFIX.exec(line.text);
    const indent = existing?.[1] ?? /^\s*/.exec(line.text)?.[0] ?? "";
    const prefixLength = existing ? existing[0].length : indent.length;
    if (all) {
      const m = re.exec(line.text);
      return { from: line.from, to: line.from + (m?.[0].length ?? 0), insert: kind === "ul" || kind === "ol" || kind === "task" ? (m?.[1] ?? "") : "" };
    }
    const marker = { h1: "# ", h2: "## ", h3: "### ", ul: "- ", ol: `${i + 1}. `, task: "- [ ] ", quote: "> " }[kind];
    const keepIndent = kind === "ul" || kind === "ol" || kind === "task" ? indent : "";
    return { from: line.from, to: line.from + prefixLength, insert: keepIndent + marker };
  });
  view.dispatch({ changes, userEvent: "input.format", scrollIntoView: true });
  return true;
}

/** Inserts a block on its own lines (blank line before/after when needed); selects `select` inside it. */
function insertBlock(view: EditorView, block: string, select?: [number, number]): boolean {
  const { state } = view;
  const range = state.selection.main;
  const lineFrom = state.doc.lineAt(range.from);
  const lineTo = state.doc.lineAt(range.to);
  const from = range.empty ? lineTo.to : range.from;
  const to = range.empty ? lineTo.to : range.to;
  const needsBefore = range.empty ? lineTo.text.trim() !== "" : from > lineFrom.from;
  const lead = needsBefore ? (range.empty ? "\n\n" : "\n") : "";
  const afterText = state.sliceDoc(to, to + 2);
  const trail = afterText.startsWith("\n\n") || to === state.doc.length ? "\n" : afterText.startsWith("\n") ? "\n" : "\n\n";
  const insert = lead + block + trail;
  const base = from + lead.length;
  view.dispatch({
    changes: { from, to, insert },
    selection: select ? EditorSelection.range(base + select[0], base + select[1]) : EditorSelection.cursor(base + block.length),
    userEvent: "input.format",
    scrollIntoView: true,
  });
  return true;
}

/** Applies a formatting action to the editor and refocuses it. */
export function applyMd(view: EditorView, action: MdAction): boolean {
  const { state } = view;
  const sel = state.selection.main;
  const selected = state.sliceDoc(sel.from, sel.to);
  let done: boolean;
  switch (action) {
    case "bold":
      done = toggleInline(view, "**", tr("fett", "bold"));
      break;
    case "italic":
      done = toggleInline(view, "*", tr("kursiv", "italic"));
      break;
    case "strike":
      done = toggleInline(view, "~~", tr("durchgestrichen", "strikethrough"));
      break;
    case "code":
      done = toggleInline(view, "`", "code");
      break;
    case "h1":
    case "h2":
    case "h3":
    case "ul":
    case "ol":
    case "task":
    case "quote":
      done = toggleLinePrefix(view, action);
      break;
    case "codeblock": {
      const body = selected || "";
      const block = "```\n" + body + "\n```";
      done = insertBlock(view, block, body ? [4 + body.length, 4 + body.length] : [3, 3]);
      break;
    }
    case "link":
    case "image": {
      const bang = action === "image" ? "!" : "";
      const isUrl = /^(https?:\/\/|\.{0,2}\/)\S+$/.test(selected);
      const text = isUrl ? "" : selected || (action === "image" ? tr("Bild", "image") : tr("Linktext", "link text"));
      const url = isUrl ? selected : "url";
      const insert = `${bang}[${text}](${url})`;
      const start = sel.from + bang.length + 1;
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert },
        selection: isUrl ? EditorSelection.range(start, start + text.length) : EditorSelection.range(start + text.length + 2, start + text.length + 2 + url.length),
        userEvent: "input.format",
        scrollIntoView: true,
      });
      done = true;
      break;
    }
    case "table": {
      const h = [tr("Spalte 1", "Column 1"), tr("Spalte 2", "Column 2"), tr("Spalte 3", "Column 3")];
      const block = `| ${h.join(" | ")} |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |`;
      done = insertBlock(view, block, [2, 2 + h[0]!.length]);
      break;
    }
    case "hr":
      done = insertBlock(view, "---");
      break;
  }
  view.focus();
  return done;
}

/** Markdown shortcuts (high precedence so ⌘I beats "select parent syntax"). */
export function markdownKeymap(): Extension {
  const bind = (key: string, action: MdAction): KeyBinding => ({ key, run: (v) => applyMd(v, action), preventDefault: true });
  return Prec.high(
    keymap.of([
      bind("Mod-b", "bold"),
      bind("Mod-i", "italic"),
      bind("Mod-Shift-x", "strike"),
      bind("Mod-e", "code"),
      bind("Mod-Shift-e", "codeblock"),
      bind("Mod-k", "link"),
      bind("Mod-Shift-k", "image"),
      bind("Mod-Alt-1", "h1"),
      bind("Mod-Alt-2", "h2"),
      bind("Mod-Alt-3", "h3"),
      bind("Mod-Shift-8", "ul"),
      bind("Mod-Shift-7", "ol"),
      bind("Mod-Shift-9", "task"),
      bind("Mod-Shift-.", "quote"),
    ]),
  );
}

export const MD_SHORTCUTS: Partial<Record<MdAction, string>> = {
  bold: "⌘B",
  italic: "⌘I",
  strike: "⌘⇧X",
  code: "⌘E",
  codeblock: "⌘⇧E",
  link: "⌘K",
  image: "⌘⇧K",
  h1: "⌘⌥1",
  h2: "⌘⌥2",
  h3: "⌘⌥3",
  ul: "⌘⇧8",
  ol: "⌘⇧7",
  task: "⌘⇧9",
  quote: "⌘⇧.",
};
