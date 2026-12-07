// Preact wrapper around a CodeMirror 6 EditorView. The view is created once; value, read-only state, wrapping,
// language and line separator are applied incrementally. Changes are reported coalesced per animation frame;
// `flushRef` lets the panel read the latest text synchronously (e.g. on ⌘S).

import { Compartment, EditorSelection, EditorState, Transaction, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import type { MutableRef } from "preact/hooks";
import type { FileKind } from "../../lib/filetypes.ts";
import { baseExtensions, loadLanguage, markdownKeymap } from "./cm.ts";

export interface CursorInfo {
  line: number;
  col: number;
  selected: number;
  lines: number;
}

export interface CodeEditorProps {
  value: string;
  onChange?: (text: string) => void;
  readOnly: boolean;
  path: string;
  kind: FileKind;
  wrap: boolean;
  /** Line separator to keep when serialising (CRLF files stay CRLF). */
  eol: "\n" | "\r\n";
  /** 1-based line to reveal (selects it and centres it). */
  line?: number;
  onLineRevealed?: () => void;
  onView?: (view: EditorView | null) => void;
  onCursor?: (info: CursorInfo) => void;
  onScroll?: () => void;
  onSave?: () => void;
  flushRef?: MutableRef<(() => void) | null>;
  /** Syntax highlighting off (very large files). */
  plain?: boolean;
  class?: string;
}

export function CodeEditor(props: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const lastValue = useRef(props.value);
  /** Values emitted since the parent last caught up (stale echoes must not overwrite newer edits). */
  const emitted = useRef<string[]>([]);
  const pending = useRef<number | null>(null);
  const compartments = useRef({ readOnly: new Compartment(), wrap: new Compartment(), lang: new Compartment(), eol: new Compartment() });

  const flush = (): void => {
    if (pending.current !== null) {
      cancelAnimationFrame(pending.current);
      pending.current = null;
    }
    const view = viewRef.current;
    if (!view) return;
    const text = view.state.doc.toString();
    if (text !== lastValue.current) {
      lastValue.current = text;
      emitted.current.push(text);
      if (emitted.current.length > 8) emitted.current.shift();
      propsRef.current.onChange?.(text);
    }
  };

  useLayoutEffect(() => {
    const c = compartments.current;
    const p = propsRef.current;
    const extensions: Extension[] = [
      baseExtensions({ gutter: true, fold: p.kind !== "markdown" && p.kind !== "text" && p.kind !== "csv" }),
      c.readOnly.of([EditorState.readOnly.of(p.readOnly), EditorView.editable.of(!p.readOnly)]),
      c.wrap.of(p.wrap ? EditorView.lineWrapping : []),
      c.lang.of([]),
      c.eol.of(p.eol === "\r\n" ? EditorState.lineSeparator.of("\r\n") : []),
      p.kind === "markdown" ? markdownKeymap() : [],
      keymap.of([
        {
          key: "Mod-s",
          preventDefault: true,
          run: () => {
            flush();
            propsRef.current.onSave?.();
            return true;
          },
        },
      ]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged && !u.transactions.every((tr) => tr.annotation(Transaction.remote))) {
          if (pending.current === null) pending.current = requestAnimationFrame(() => {
            pending.current = null;
            flush();
          });
        }
        if (u.selectionSet || u.docChanged) {
          const s = u.state;
          const head = s.selection.main.head;
          const line = s.doc.lineAt(head);
          propsRef.current.onCursor?.({ line: line.number, col: head - line.from + 1, selected: s.selection.ranges.reduce((n, r) => n + r.to - r.from, 0), lines: s.doc.lines });
        }
      }),
    ];
    const view = new EditorView({ state: EditorState.create({ doc: p.value, extensions }), parent: host.current! });
    viewRef.current = view;
    lastValue.current = p.value;
    const onScroll = (): void => propsRef.current.onScroll?.();
    view.scrollDOM.addEventListener("scroll", onScroll, { passive: true });
    if (p.flushRef) p.flushRef.current = flush;
    p.onView?.(view);
    p.onCursor?.({ line: 1, col: 1, selected: 0, lines: view.state.doc.lines });
    return () => {
      if (pending.current !== null) {
        cancelAnimationFrame(pending.current);
        flush();
      }
      if (propsRef.current.flushRef?.current === flush) propsRef.current.flushRef.current = null;
      propsRef.current.onView?.(null);
      view.scrollDOM.removeEventListener("scroll", onScroll);
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Language (async, per path/kind).
  useEffect(() => {
    let cancelled = false;
    if (props.plain) {
      viewRef.current?.dispatch({ effects: compartments.current.lang.reconfigure([]) });
      return;
    }
    void loadLanguage(props.path, props.kind).then((ext) => {
      if (cancelled || !viewRef.current) return;
      viewRef.current.dispatch({ effects: compartments.current.lang.reconfigure(ext ?? []) });
    });
    return () => {
      cancelled = true;
    };
  }, [props.path, props.kind, props.plain]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: compartments.current.readOnly.reconfigure([EditorState.readOnly.of(props.readOnly), EditorView.editable.of(!props.readOnly)]),
    });
  }, [props.readOnly]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.current.wrap.reconfigure(props.wrap ? EditorView.lineWrapping : []) });
  }, [props.wrap]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.current.eol.reconfigure(props.eol === "\r\n" ? EditorState.lineSeparator.of("\r\n") : []) });
  }, [props.eol]);

  // External value changes (reload, CSV grid edits in split mode, task toggles in the preview).
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (props.value === lastValue.current) {
      emitted.current = [];
      return;
    }
    if (emitted.current.includes(props.value)) return;
    if (pending.current !== null) {
      cancelAnimationFrame(pending.current);
      pending.current = null;
    }
    const current = view.state.doc.toString();
    lastValue.current = props.value;
    if (current === props.value) return;
    // Replace only the differing middle so the selection and scroll position survive.
    let start = 0;
    const max = Math.min(current.length, props.value.length);
    while (start < max && current.charCodeAt(start) === props.value.charCodeAt(start)) start++;
    let endA = current.length;
    let endB = props.value.length;
    while (endA > start && endB > start && current.charCodeAt(endA - 1) === props.value.charCodeAt(endB - 1)) {
      endA--;
      endB--;
    }
    view.dispatch({
      changes: { from: start, to: endA, insert: props.value.slice(start, endB) },
      annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
    });
  }, [props.value]);

  // Reveal a line.
  useEffect(() => {
    const view = viewRef.current;
    const n = props.line;
    if (!view || !n) return;
    const line = view.state.doc.line(Math.max(1, Math.min(n, view.state.doc.lines)));
    view.dispatch({
      selection: EditorSelection.range(line.from, line.to),
      effects: EditorView.scrollIntoView(line.from, { y: "center" }),
    });
    props.onLineRevealed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.line]);

  return <div ref={host} class={`mp-file-cm ${props.class ?? ""}`} />;
}
