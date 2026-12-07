// CodeMirror editor for config files: syntax highlighting per format (via @codemirror/language-data), line numbers,
// search, history, Mod-S to save and a marked error line.

import { useEffect, useRef } from "preact/hooks";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { LanguageDescription, bracketMatching, foldGutter, HighlightStyle, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, type DecorationSet } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { ConfigFormat } from "./types.ts";

const highlight = HighlightStyle.define([
  { tag: [t.propertyName, t.attributeName], color: "#7efdfe" },
  { tag: [t.string, t.special(t.string)], color: "#9be7a8" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "#f5c76e" },
  { tag: [t.keyword, t.operator], color: "#c6a6ff" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "#5d7499", fontStyle: "italic" },
  { tag: [t.heading, t.definition(t.variableName)], color: "#5aa9ff", fontWeight: "600" },
  { tag: [t.variableName, t.labelName], color: "#bcd0ea" },
  { tag: [t.punctuation, t.bracket, t.separator], color: "#8ea7c7" },
  { tag: t.invalid, color: "#ff6b8a" },
  { tag: t.meta, color: "#8fa6cf" },
]);

const theme = EditorView.theme(
  {
    "&": { height: "100%", background: "transparent", color: "var(--fg)", fontSize: "12.5px" },
    ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.55" },
    ".cm-content": { caretColor: "var(--glow)" },
    ".cm-gutters": { background: "transparent", color: "var(--faint)", border: "none", borderRight: "1px solid var(--line)" },
    ".cm-activeLine": { background: "rgba(126, 253, 254, 0.04)" },
    ".cm-activeLineGutter": { background: "rgba(126, 253, 254, 0.06)", color: "var(--fg-2)" },
    "&.cm-focused .cm-cursor": { borderLeftColor: "var(--glow)" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { background: "rgba(31, 232, 242, 0.22) !important" },
    ".cm-selectionMatch": { background: "rgba(31, 232, 242, 0.12)" },
    ".cm-matchingBracket": { background: "rgba(31, 232, 242, 0.18)", outline: "1px solid rgba(31, 232, 242, 0.4)" },
    ".cm-panels": { background: "var(--panel-2)", color: "var(--fg)", borderColor: "var(--line)" },
    ".cm-searchMatch": { background: "rgba(245, 199, 110, 0.25)" },
    ".cm-searchMatch.cm-searchMatch-selected": { background: "rgba(245, 199, 110, 0.5)" },
    ".mp-gateway-cm-errline": { background: "rgba(255, 107, 138, 0.16)", boxShadow: "inset 3px 0 0 #ff6b8a" },
    ".cm-foldGutter span": { color: "var(--faint)" },
  },
  { dark: true },
);

const setErrorLine = StateEffect.define<number | null>();

const errorLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setErrorLine)) continue;
      const n = e.value;
      if (n === null || n < 1 || n > tr.state.doc.lines) deco = Decoration.none;
      else deco = Decoration.set([Decoration.line({ class: "mp-gateway-cm-errline" }).range(tr.state.doc.line(n).from)]);
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const LANGUAGE_NAME: Record<ConfigFormat, string | null> = {
  json: "JSON",
  yaml: "YAML",
  toml: "TOML",
  env: "Properties files",
  text: null,
};

function describe(format: ConfigFormat, path: string): LanguageDescription | null {
  const name = LANGUAGE_NAME[format];
  if (name) return LanguageDescription.matchLanguageName(languages, name, false);
  return LanguageDescription.matchFilename(languages, path.split("/").pop() ?? path);
}

export function ConfigEditor({
  content,
  format,
  path,
  readOnly,
  errorLine,
  onChange,
  onSave,
}: {
  /** Initial document; the parent remounts (key) to load another document. */
  content: string;
  format: ConfigFormat;
  path: string;
  readOnly?: boolean;
  errorLine: number | null;
  onChange: (doc: string) => void;
  onSave: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const language = useRef(new Compartment());
  const editable = useRef(new Compartment());
  const handlers = useRef({ onChange, onSave });
  handlers.current = { onChange, onSave };

  useEffect(() => {
    if (!host.current) return;
    const extensions: Extension[] = [
      lineNumbers(),
      highlightActiveLineGutter(),
      foldGutter(),
      history(),
      drawSelection(),
      indentOnInput(),
      bracketMatching(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      syntaxHighlighting(highlight),
      keymap.of([
        {
          key: "Mod-s",
          preventDefault: true,
          run: () => {
            handlers.current.onSave();
            return true;
          },
        },
        indentWithTab,
        ...defaultKeymap,
        ...historyKeymap,
        ...searchKeymap,
      ]),
      language.current.of([]),
      editable.current.of(EditorState.readOnly.of(!!readOnly)),
      errorLineField,
      theme,
      EditorView.updateListener.of((u) => {
        if (u.docChanged) handlers.current.onChange(u.state.doc.toString());
      }),
    ];
    const v = new EditorView({ state: EditorState.create({ doc: content, extensions }), parent: host.current });
    view.current = v;
    let cancelled = false;
    const desc = describe(format, path);
    if (desc) {
      void desc.load().then(
        (support) => {
          if (!cancelled) v.dispatch({ effects: language.current.reconfigure(support) });
        },
        () => {},
      );
    }
    return () => {
      cancelled = true;
      v.destroy();
      view.current = null;
    };
    // Remounted by the parent for a new document.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    view.current?.dispatch({ effects: editable.current.reconfigure(EditorState.readOnly.of(!!readOnly)) });
  }, [readOnly]);

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    v.dispatch({ effects: setErrorLine.of(errorLine) });
    if (errorLine !== null && errorLine >= 1 && errorLine <= v.state.doc.lines) {
      v.dispatch({ effects: EditorView.scrollIntoView(v.state.doc.line(errorLine).from, { y: "center" }) });
    }
  }, [errorLine]);

  return <div class="mp-gateway-cm" ref={host} />;
}
