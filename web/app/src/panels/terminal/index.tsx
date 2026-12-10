// Live terminal of one pane (iOS PaneView, R5): xterm.js mirror of herdr's screen frames, live/line input, special
// keys, uploads by drag & drop / paste, text mode, copy, split and close. The mouse wheel scrolls herdr's scrollback
// of the pane (`pane.scroll`); any input jumps back to the bottom.

import "@xterm/xterm/css/xterm.css";
import "./terminal.css";
import {
  ALargeSmall,
  ArrowDownToLine,
  ClipboardList,
  Copy,
  CornerDownLeft,
  Ellipsis,
  FolderOpen,
  GitBranch,
  Keyboard,
  Paperclip,
  SquareSplitHorizontal,
  SquareSplitVertical,
  SquareTerminal,
  TextCursorInput,
  TextSelect,
  Upload,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
} from "lucide-preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { ApiError, upload } from "../../api/http.ts";
import { herdrCall, readPane, sendInput, sendPrompt, socket } from "../../api/socket.ts";
import type { PaneRef } from "../../api/types.ts";
import { fmtCompact, tr } from "../../i18n.ts";
import { agentIcon, statusLabel, totalsText, totalsTitle } from "../../lib/spaces-labels.ts";
import { agentStatus, isBusy, sumTotals, tildePath } from "../../lib/spaces-model.ts";
import { touchRecent } from "../../lib/spaces-recent.ts";
import { registerPaneInput } from "../../lib/terminal-bridge.ts";
import {
  appendToComposer,
  applyCtrl,
  cleanText,
  keyEventToInput,
  mapTerminalData,
  pasteSafe,
  pastedFileName,
  scrollTarget,
  shellQuote,
  wheelLines,
  type TerminalInput,
} from "../../lib/terminal-input.ts";
import { openFolder, openGit, openPane, openPanel, PANEL, selectPane, type TerminalParams } from "../../shell/actions.ts";
import { definePanel, type PanelProps } from "../../shell/panels.ts";
import { activeDir, activePane, connection, features, findPane, home, paneDir, paneTitle, snapshots } from "../../state/store.ts";
import { Button, IconButton, Meter, Segmented, Spinner, StatusDot, Toolbar } from "../../ui/controls.tsx";
import { useStoredState } from "../../ui/hooks.ts";
import { attempt, confirmDialog, openMenu, toast } from "../../ui/overlay.tsx";
import { KeyBar } from "./KeyBar.tsx";
import { pickSnippet } from "./SnippetPicker.tsx";
import { DEFAULT_FONT, TermController, type FontPrefs } from "./term.ts";

type Params = TerminalParams & { view?: "term" | "text" };
type InputMode = "live" | "line";

interface UploadJob {
  id: string;
  name: string;
  loaded: number;
  total: number;
  abort: AbortController;
}

const TEXT_REFRESH_MS = 900;

interface PaneScroll {
  offset_from_bottom: number;
  max_offset_from_bottom: number;
}
type PaneInfoResult = { pane?: { scroll?: PaneScroll } } | null;
const HISTORY_MAX = 100;

async function copyToClipboard(text: string, success: string): Promise<void> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.append(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    toast(success, "success");
  } catch (e) {
    toast(e, "error");
  }
}

let lastInputError = 0;
function reportInputError(e: unknown): void {
  const now = Date.now();
  if (now - lastInputError < 3000) return;
  lastInputError = now;
  toast(e, "error");
}

const blockedMessage = (): string =>
  tr(
    "Der Agent wartet auf eine Antwort – beantworte zuerst seine Frage (z. B. mit 1/2/3 oder ⏎ in der Tastenleiste).",
    "The agent is waiting for an answer – answer its question first (e.g. 1/2/3 or ⏎ in the key bar).",
  );

function Panel({ ctx }: PanelProps<Params>) {
  const { session, paneId } = ctx.params;
  const key = `${session}|${paneId}`;
  const ref = useMemo<PaneRef>(() => ({ session, paneId }), [session, paneId]);
  const entry = findPane(ref);
  const pane = entry?.pane;
  const dir = paneDir(pane);
  const status = pane ? agentStatus(pane) : null;
  const snapLoaded = snapshots.value[session] !== undefined;
  const connected = connection.value === "open";
  const [goneEvent, setGoneEvent] = useState(false);
  const gone = goneEvent || (snapLoaded && connected && !entry);
  const view = ctx.params.view ?? "term";

  const [mode, setMode] = useStoredState<InputMode>("terminal.inputMode", "live");
  const [font, setFont] = useStoredState<FontPrefs>("terminal.font", DEFAULT_FONT);
  const [showKeys, setShowKeys] = useStoredState<boolean>("terminal.keys", true);
  const [history, setHistory] = useStoredState<string[]>("terminal.history", []);
  const [ctrl, setCtrl] = useState(false);
  const [focused, setFocused] = useState(false);
  const [composer, setComposer] = useState("");
  const [sending, setSending] = useState(false);
  const [uploads, setUploads] = useState<UploadJob[]>([]);
  const [dragging, setDragging] = useState(false);
  const [hasFrame, setHasFrame] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [fontSize, setFontSize] = useState(DEFAULT_FONT.size);

  const wrapRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLPreElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const termRef = useRef<TermController | null>(null);
  const textTimer = useRef(0);
  const histPos = useRef(-1);
  const histDraft = useRef("");

  // Latest values for long-lived callbacks (xterm onData, bridge, socket watchers).
  const latest = useRef({ mode, ctrl, dir, view, history });
  latest.current = { mode, ctrl, dir, view, history };

  // ---- scrollback (herdr pane.scroll) -----------------------------------------------------------
  // offset = lines above the bottom as herdr reports it, target = where the wheel wants to be; one call in flight.
  const scroll = useRef({ offset: 0, max: Number.POSITIVE_INFINITY, target: 0, inflight: false, carry: 0 });
  const [scrollOffset, setScrollOffset] = useState(0);

  const applyScrollInfo = (info: PaneScroll | undefined, fallback: number): void => {
    const s = scroll.current;
    s.offset = info?.offset_from_bottom ?? fallback;
    if (info) s.max = info.max_offset_from_bottom;
    s.target = Math.min(s.target, s.max);
    setScrollOffset(s.offset);
  };

  const pushScroll = (): void => {
    const s = scroll.current;
    if (s.inflight || s.target === s.offset) return;
    s.inflight = true;
    const want = s.target;
    herdrCall<PaneInfoResult>(session, "pane.scroll", { pane_id: paneId, offset_from_bottom: want })
      .then((res) => applyScrollInfo(res?.pane?.scroll, want))
      .catch((e: unknown) => {
        s.target = s.offset;
        reportInputError(e);
      })
      .finally(() => {
        s.inflight = false;
        if (s.target !== s.offset) pushScroll();
      });
  };

  const scrollLines = (lines: number): void => {
    const s = scroll.current;
    const next = scrollTarget(s.target, lines, s.max);
    if (next === s.target) return;
    s.target = next;
    pushScroll();
  };

  const scrollToBottom = (): void => {
    const s = scroll.current;
    if (s.target === 0 && s.offset === 0) return;
    s.target = 0;
    s.carry = 0;
    pushScroll();
  };

  /** Every input goes to the live screen: leave the scrollback first (herdr itself stays scrolled on input). */
  const fire = (input: TerminalInput): void => {
    scrollToBottom();
    sendInput(session, paneId, input).catch(reportInputError);
  };

  const scrollRefs = useRef({ lines: scrollLines, toBottom: scrollToBottom });
  scrollRefs.current = { lines: scrollLines, toBottom: scrollToBottom };

  // Current offset when the pane opens (it may have been scrolled in herdr or another viewer); back to the bottom
  // when the panel goes away, so herdr is not left scrolled up by the browser.
  useEffect(() => {
    const s = scroll.current;
    s.offset = s.target = s.carry = 0;
    s.max = Number.POSITIVE_INFINITY;
    setScrollOffset(0);
    herdrCall<PaneInfoResult>(session, "pane.get", { pane_id: paneId })
      .then((res) => {
        const info = res?.pane?.scroll;
        if (!info) return;
        s.target = info.offset_from_bottom;
        applyScrollInfo(info, 0);
      })
      .catch(() => {});
    return () => {
      if (s.offset > 0 || s.target > 0) herdrCall(session, "pane.scroll", { pane_id: paneId, offset_from_bottom: 0 }).catch(() => {});
    };
  }, [session, paneId]);

  // Wheel over the terminal. xterm must never see it: without scrollback it turns the wheel into ↑/↓ keys, which
  // land in the agent's prompt history. An overflowing view (small minimum font) scrolls first, then herdr's
  // scrollback; horizontal scrolling stays native.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || view !== "term") return;
    const onWheel = (e: WheelEvent): void => {
      e.stopPropagation();
      if (e.ctrlKey) return;
      if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      e.preventDefault();
      const s = scroll.current;
      const px = e.deltaMode === 1 ? e.deltaY * (termRef.current?.cellHeight ?? 14) : e.deltaY;
      const room = wrap.scrollHeight - wrap.clientHeight - wrap.scrollTop;
      if ((e.deltaY < 0 && wrap.scrollTop > 0) || (e.deltaY > 0 && s.target === 0 && room > 0)) {
        wrap.scrollTop += px;
        return;
      }
      if (e.deltaY > 0 && s.target === 0) return;
      const c = termRef.current;
      const { lines, carry } = wheelLines(e.deltaY, e.deltaMode, c?.cellHeight ?? 14, c?.size.rows ?? 24, s.carry);
      s.carry = carry;
      if (lines !== 0) scrollRefs.current.lines(lines);
    };
    wrap.addEventListener("wheel", onWheel, { passive: false, capture: true });
    return () => wrap.removeEventListener("wheel", onWheel, { capture: true });
  }, [view, key]);

  // ---- xterm ----------------------------------------------------------------------------------
  useEffect(() => {
    const wrap = wrapRef.current;
    const host = hostRef.current;
    if (!wrap || !host) return;
    const c = new TermController(
      wrap,
      host,
      (data) => {
        const s = latest.current;
        if (s.mode !== "live") return;
        const input = mapTerminalData(data, s.ctrl);
        if (!input) return;
        if (s.ctrl) setCtrl(false);
        scrollRefs.current.toBottom();
        sendInput(session, paneId, input).catch(reportInputError);
      },
      setFocused,
    );
    c.onFrameApplied = () => setFontSize(c.fontSize);
    // ⇧PageUp / ⇧PageDown / ⇧End page through the scrollback like in a desktop terminal.
    c.onKey = (e) => {
      if (!e.shiftKey || e.ctrlKey || e.altKey) return false;
      const page = Math.max(1, c.size.rows - 2);
      if (e.key === "PageUp") scrollRefs.current.lines(-page);
      else if (e.key === "PageDown") scrollRefs.current.lines(page);
      else if (e.key === "End") scrollRefs.current.toBottom();
      else return false;
      return true;
    };
    termRef.current = c;
    setHasFrame(false);
    return () => {
      termRef.current = null;
      c.dispose();
    };
  }, [session, paneId]);

  useEffect(() => termRef.current?.setFont(font), [font, key]);
  useEffect(() => termRef.current?.setInputEnabled(mode === "live"), [mode, key]);

  // ---- text view ------------------------------------------------------------------------------
  const loadText = async (): Promise<void> => {
    try {
      const res = await readPane(session, paneId, { source: "recent_unwrapped", lines: 2000 });
      const el = textRef.current;
      const atBottom = !el || el.scrollTop + el.clientHeight >= el.scrollHeight - 40;
      setText(res.text.replace(/\s+$/, ""));
      if (atBottom) requestAnimationFrame(() => textRef.current && (textRef.current.scrollTop = textRef.current.scrollHeight));
    } catch (e) {
      reportInputError(e);
    }
  };
  const loadTextRef = useRef(loadText);
  loadTextRef.current = loadText;

  const scheduleText = (delay = TEXT_REFRESH_MS): void => {
    if (textTimer.current) return;
    textTimer.current = window.setTimeout(() => {
      textTimer.current = 0;
      if (latest.current.view === "text") void loadTextRef.current();
    }, delay);
  };

  useEffect(() => {
    if (view === "text" && ctx.visible) scheduleText(0);
    return () => {
      clearTimeout(textTimer.current);
      textTimer.current = 0;
    };
  }, [view, ctx.visible, key]);

  // ---- watch (only while the tab is shown) ----------------------------------------------------
  useEffect(() => {
    if (!ctx.visible) return;
    setGoneEvent(false);
    return socket.watch(session, paneId, {
      onFrame: (frame) => {
        termRef.current?.applyFrame(frame);
        setHasFrame(true);
        if (latest.current.view === "text") scheduleText();
      },
      onGone: () => setGoneEvent(true),
    });
  }, [session, paneId, ctx.visible]);

  // ---- active pane / folder -------------------------------------------------------------------
  useEffect(() => {
    if (!ctx.active || gone) return;
    const cur = activePane.value;
    if (cur?.session !== session || cur.paneId !== paneId || (dir && activeDir.value !== dir)) selectPane(ref);
    touchRecent(key);
  }, [ctx.active, key, dir, gone]);

  const focusInput = (): void => {
    if (latest.current.mode === "line") composerRef.current?.focus();
    else if (latest.current.view === "text") textRef.current?.focus();
    else termRef.current?.focus();
  };

  /** Live input while the text view is shown (xterm is hidden there and cannot take the focus). */
  const onTextKey = (e: KeyboardEvent): void => {
    if (latest.current.mode !== "live") return;
    const input = keyEventToInput(e, latest.current.ctrl);
    if (!input) return;
    e.preventDefault();
    if (latest.current.ctrl) setCtrl(false);
    fire(input);
  };

  const onTextPaste = (e: ClipboardEvent): void => {
    if (latest.current.mode !== "live" || (e.clipboardData?.files.length ?? 0) > 0) return;
    const pasted = e.clipboardData?.getData("text/plain") ?? "";
    if (!pasted) return;
    e.preventDefault();
    fire({ text: pasteSafe(pasted.replace(/\r\n/g, "\r").replace(/\n/g, "\r")) });
  };

  useEffect(() => {
    if (ctx.active && !gone) requestAnimationFrame(focusInput);
  }, [ctx.active, mode, view]);

  // ---- title ----------------------------------------------------------------------------------
  const title = entry ? paneTitle(entry) : paneId;
  const fullTitle = gone ? `${title} · ${tr("geschlossen", "closed")}` : status ? `${title} · ${statusLabel(status)}` : title;
  useEffect(() => ctx.setTitle(fullTitle), [fullTitle]);

  // ---- line input -----------------------------------------------------------------------------
  const pushHistory = (value: string): void => {
    const trimmed = value.trim();
    if (!trimmed) return;
    const list = latest.current.history.filter((h) => h !== value);
    setHistory([...list, value].slice(-HISTORY_MAX));
  };

  const submit = async (value: string, appendEnter: boolean, fromComposer: boolean): Promise<void> => {
    setSending(true);
    scrollToBottom();
    try {
      const current = findPane(ref)?.pane;
      const st = current ? agentStatus(current) : null;
      if (value === "") await sendInput(session, paneId, { keys: ["enter"] });
      else if (appendEnter && st !== null && st !== "blocked") await sendPrompt(session, paneId, value);
      else await sendInput(session, paneId, { text: appendEnter ? `${value}\r` : value });
      if (fromComposer) {
        setComposer((c) => (c === value ? "" : c));
        pushHistory(value);
        histPos.current = -1;
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === "agent_blocked") toast(blockedMessage(), "error");
      else toast(e, "error");
    } finally {
      setSending(false);
    }
  };

  const insert = (value: string): void => {
    if (!value) return;
    if (latest.current.mode === "line") {
      setComposer((c) => appendToComposer(c, value));
      ctx.focus();
      requestAnimationFrame(() => {
        const el = composerRef.current;
        if (!el) return;
        el.focus();
        el.selectionStart = el.selectionEnd = el.value.length;
      });
    } else {
      fire({ text: pasteSafe(value) });
    }
  };

  const bridge = useRef({ insert, submit });
  bridge.current = { insert, submit };
  useEffect(
    () =>
      registerPaneInput(key, {
        insert: (t) => bridge.current.insert(t),
        send: (t) => bridge.current.submit(t, true, false),
      }),
    [key],
  );

  const onKeyBar = (input: TerminalInput): void => {
    fire(applyCtrl(input, ctrl));
    if (ctrl) setCtrl(false);
  };

  const onComposerKey = (e: KeyboardEvent): void => {
    if (e.isComposing) return;
    const el = e.currentTarget as HTMLTextAreaElement;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!sending) void submit(composer, !e.altKey, true);
      return;
    }
    if (e.key === "ArrowUp" && el.value.lastIndexOf("\n", el.selectionStart - 1) === -1) {
      const list = latest.current.history;
      if (list.length === 0) return;
      e.preventDefault();
      if (histPos.current === -1) {
        histDraft.current = composer;
        histPos.current = list.length - 1;
      } else histPos.current = Math.max(0, histPos.current - 1);
      setComposer(list[histPos.current] ?? "");
      return;
    }
    if (e.key === "ArrowDown" && histPos.current !== -1 && el.value.indexOf("\n", el.selectionEnd) === -1) {
      e.preventDefault();
      const list = latest.current.history;
      histPos.current += 1;
      if (histPos.current >= list.length) {
        histPos.current = -1;
        setComposer(histDraft.current);
      } else setComposer(list[histPos.current] ?? "");
      return;
    }
    if (composer === "" && e.ctrlKey && !e.metaKey && e.key.length === 1) {
      // Empty composer: ⌃<key> goes to the terminal (⌃C, ⌃D, …), not to app shortcuts.
      e.preventDefault();
      e.stopPropagation();
      fire({ keys: [`ctrl+${e.key.toLowerCase()}`] });
      return;
    }
    if (composer === "" && e.key === "Escape") {
      e.preventDefault();
      fire({ keys: ["esc"] });
    }
  };

  // ---- uploads --------------------------------------------------------------------------------
  const deliverUpload = (path: string): void => {
    const quoted = shellQuote(path);
    if (latest.current.mode === "line") insert(quoted);
    else fire({ text: `${quoted} ` });
  };

  const startUploads = (files: File[]): void => {
    if (files.length === 0) return;
    if (!features.value.has("uploads")) {
      toast(tr("Das Gateway unterstützt keine Uploads.", "The gateway does not support uploads."), "error");
      return;
    }
    for (const file of files) {
      const id = crypto.randomUUID();
      const abort = new AbortController();
      const name = pastedFileName(file.type, file.name);
      setUploads((u) => [...u, { id, name, loaded: 0, total: file.size, abort }]);
      upload<{ path: string; name: string; size: number }>(
        "/api/uploads",
        file,
        { name, cwd: latest.current.dir ?? undefined },
        (p) => setUploads((u) => u.map((j) => (j.id === id ? { ...j, loaded: p.loaded, total: p.total } : j))),
        abort.signal,
      )
        .then((res) => deliverUpload(res.path))
        .catch((e: unknown) => {
          if (e instanceof ApiError && e.code === "aborted") return;
          toast(tr(`Upload „${name}“ fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`, `Upload “${name}” failed: ${e instanceof Error ? e.message : String(e)}`), "error");
        })
        .finally(() => setUploads((u) => u.filter((j) => j.id !== id)));
    }
  };

  const onPaste = (e: ClipboardEvent): void => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    startUploads(files);
  };

  const hasFiles = (e: DragEvent): boolean => [...(e.dataTransfer?.types ?? [])].includes("Files");

  // ---- actions --------------------------------------------------------------------------------
  const copy = async (what: "selection" | "screen" | "history"): Promise<void> => {
    if (what === "selection") {
      const sel = termRef.current?.selection() || String(window.getSelection() ?? "");
      if (!sel) {
        toast(tr("Nichts ausgewählt.", "Nothing selected."), "info");
        return;
      }
      await copyToClipboard(sel, tr("Auswahl kopiert.", "Selection copied."));
      return;
    }
    if (what === "screen") {
      const t = view === "text" ? (text ?? "") : (termRef.current?.screenText() ?? "");
      await copyToClipboard(cleanText(t), tr("Bildschirm kopiert.", "Screen copied."));
      return;
    }
    const res = await attempt(() => readPane(session, paneId, { source: "recent_unwrapped", lines: 2000 }));
    if (res) await copyToClipboard(cleanText(res.text), tr("Verlauf kopiert (2000 Zeilen).", "History copied (2000 lines)."));
  };

  const split = async (direction: "right" | "down"): Promise<void> => {
    const res = await attempt(() =>
      herdrCall<{ pane?: { pane_id?: string } }>(session, "pane.split", { target_pane_id: paneId, direction, focus: false, ...(dir ? { cwd: dir } : {}) }),
    );
    const id = res?.pane?.pane_id;
    if (id) openPane({ session, paneId: id });
  };

  const closePane = async (): Promise<void> => {
    if (gone) {
      ctx.close();
      return;
    }
    const busy = pane ? isBusy(pane) : false;
    const ok = await confirmDialog({
      title: tr("Pane schließen?", "Close pane?"),
      message: busy
        ? tr("In diesem Pane arbeitet ein Agent oder wartet auf dich. Der Prozess wird beendet.", "An agent is working or waiting in this pane. The process will be terminated.")
        : tr("Der Prozess im Pane wird beendet.", "The process in the pane will be terminated."),
      confirm: tr("Pane schließen", "Close pane"),
      danger: true,
    });
    if (!ok) return;
    const res = await attempt(() => herdrCall(session, "pane.close", { pane_id: paneId }).then(() => true));
    if (res) ctx.close();
  };

  const setView = (next: "term" | "text"): void => {
    ctx.updateParams({ view: next });
    if (next === "text") setText(null);
  };

  const fontMenu = (anchor: HTMLElement): void => {
    const current = font.fit ? fontSize : font.size;
    openMenu(anchor, [
      { label: tr("An Panel anpassen", "Fit to panel"), checked: font.fit, icon: ALargeSmall, onSelect: () => setFont({ ...font, fit: !font.fit, size: Math.round(current) }) },
      { label: tr("Größer", "Larger"), icon: ZoomIn, hint: `${current} px`, separator: true, onSelect: () => setFont({ ...font, fit: false, size: Math.min(28, Math.round(current) + 1) }) },
      { label: tr("Kleiner", "Smaller"), icon: ZoomOut, onSelect: () => setFont({ ...font, fit: false, size: Math.max(6, Math.round(current) - 1) }) },
      ...[7, 8, 9, 10, 11, 12].map((min, i) => ({
        label: tr(`Mindestgröße ${min} px (Höhe)`, `Minimum size ${min} px (height)`),
        checked: font.min === min,
        separator: i === 0,
        onSelect: () => setFont({ ...font, fit: true, min }),
      })),
    ]);
  };

  const moreMenu = (anchor: HTMLElement): void => {
    openMenu(
      anchor,
      [
        { label: tr("Rechts teilen", "Split right"), icon: SquareSplitHorizontal, disabled: gone, onSelect: () => void split("right") },
        { label: tr("Unten teilen", "Split down"), icon: SquareSplitVertical, disabled: gone, onSelect: () => void split("down") },
        { label: tr("Sondertasten", "Special keys"), icon: Keyboard, checked: showKeys, separator: true, onSelect: () => setShowKeys(!showKeys) },
        { label: tr("Schriftgröße …", "Font size …"), icon: ALargeSmall, onSelect: () => fontMenu(anchor) },
        { label: tr("Datei anhängen …", "Attach file …"), icon: Paperclip, disabled: gone, onSelect: () => fileRef.current?.click() },
        { label: tr("Pane schließen", "Close pane"), icon: X, danger: true, separator: true, onSelect: () => void closePane() },
      ],
      { alignRight: true },
    );
  };

  const copyMenu = (anchor: HTMLElement): void => {
    openMenu(anchor, [
      { label: tr("Auswahl kopieren", "Copy selection"), icon: TextSelect, onSelect: () => void copy("selection") },
      { label: tr("Bildschirm kopieren", "Copy screen"), icon: Copy, onSelect: () => void copy("screen") },
      { label: tr("Verlauf kopieren (2000 Zeilen)", "Copy history (2000 lines)"), icon: ClipboardList, onSelect: () => void copy("history") },
    ]);
  };

  // ---- render ---------------------------------------------------------------------------------
  const usage = entry?.stats?.usage ?? null;
  const totals = sumTotals(entry ? [entry] : []);
  const AgentIcon = agentIcon(pane?.agent);
  const homeDir = home.value;

  const toolbar = (
    <Toolbar class="mp-terminal-toolbar">
      <span class={`mp-terminal-agent is-${status ?? "shell"}`} title={pane?.agent ? `${pane.agent} · ${statusLabel(status)}` : tr("Shell", "Shell")}>
        <AgentIcon size={14} />
        {status ? <StatusDot status={status} /> : null}
        <span class="mp-terminal-agent__name">{pane?.agent ?? tr("Shell", "Shell")}</span>
        {status ? <span class="mp-terminal-agent__status">{statusLabel(status)}</span> : null}
      </span>
      {dir ? (
        <button type="button" class="mp-terminal-folder mp-link truncate" title={`${dir}\n${tr("Im Datei-Browser öffnen", "Open in file browser")}`} onClick={() => openFolder(dir)}>
          {tildePath(dir, homeDir)}
        </button>
      ) : null}
      <span class="mp-spacer" />
      {usage ? (
        <span class="mp-terminal-usage num" title={`${usage.model ?? usage.agent}\n${totalsTitle(totals)}`}>
          <Zap size={12} />
          {totalsText(totals)}
          {usage.context ? <span class="faint">· {tr("Kontext", "ctx")} {fmtCompact(usage.context)}</span> : null}
        </span>
      ) : null}
      <IconButton icon={GitBranch} label={tr("Git", "Git")} disabled={!dir} onClick={() => openGit(dir ?? undefined)} />
      <IconButton icon={FolderOpen} label={tr("Dateien", "Files")} disabled={!dir} onClick={() => dir && openFolder(dir)} />
      <IconButton icon={Copy} label={tr("Kopieren", "Copy")} onClick={(e: MouseEvent) => copyMenu(e.currentTarget as HTMLElement)} />
      <IconButton icon={TextSelect} label={tr("Textmodus (markierbar)", "Text mode (selectable)")} active={view === "text"} onClick={() => setView(view === "text" ? "term" : "text")} />
      <IconButton
        icon={ClipboardList}
        label={tr("Snippets", "Snippets")}
        onClick={() => {
          selectPane(ref);
          openPanel(PANEL.snippets, {});
        }}
      />
      <IconButton icon={ALargeSmall} label={tr("Schriftgröße", "Font size")} onClick={(e: MouseEvent) => fontMenu(e.currentTarget as HTMLElement)} />
      <IconButton icon={Ellipsis} label={tr("Mehr", "More")} onClick={(e: MouseEvent) => moreMenu(e.currentTarget as HTMLElement)} />
      <IconButton icon={X} label={tr("Pane schließen", "Close pane")} variant="ghost" onClick={() => void closePane()} />
    </Toolbar>
  );

  return (
    <div
      class={`mp-terminal ${dragging ? "is-dragging" : ""}`}
      onPasteCapture={onPaste}
      onDragEnter={(e) => {
        if (!hasFiles(e) || gone) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (!hasFiles(e) || gone) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(e) => {
        const to = e.relatedTarget as Node | null;
        if (!to || !(e.currentTarget as HTMLElement).contains(to)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setDragging(false);
        startUploads([...(e.dataTransfer?.files ?? [])]);
      }}
    >
      {toolbar}
      <div class="mp-terminal-body">
        <div ref={wrapRef} class={`mp-terminal-wrap ${view === "text" ? "is-hidden" : ""} ${mode === "live" && focused ? "is-focused" : ""}`} onMouseDown={(e) => {
            if (mode !== "live") return;
            // A click next to the (smaller) screen would move the focus to the page right after.
            if (!(e.target as Element).closest(".xterm")) e.preventDefault();
            termRef.current?.focus();
          }}
        >
          <div ref={hostRef} class="mp-terminal-host" />
        </div>
        {view === "text" ? (
          <pre
            ref={textRef}
            class={`mp-terminal-text ${mode === "live" && focused ? "is-focused" : ""}`}
            tabIndex={0}
            onKeyDown={onTextKey}
            onPaste={onTextPaste}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
          >
            {text ?? tr("Lade Text …", "Loading text …")}
          </pre>
        ) : null}
        {!hasFrame && !gone && view === "term" ? (
          <div class="mp-terminal-wait">
            <Spinner size={18} />
            <span>{ctx.visible ? (connected ? tr("Warte auf Bildschirm …", "Waiting for screen …") : tr("Verbinde …", "Connecting …")) : ""}</span>
          </div>
        ) : null}
        {scrollOffset > 0 && view === "term" && !gone ? (
          <button type="button" class="mp-terminal-scrolled" title={tr("Zurück zum Ende (⇧End)", "Back to the bottom (⇧End)")} onClick={() => scrollToBottom()}>
            <span class="num">{tr(`${scrollOffset} Zeilen zurück`, `${scrollOffset} lines up`)}</span>
            <ArrowDownToLine size={13} />
          </button>
        ) : null}
        {dragging ? (
          <div class="mp-terminal-drop">
            <Upload size={28} />
            <div>{tr("Dateien ablegen – Pfad wird eingefügt", "Drop files – the path gets inserted")}</div>
            <div class="faint">{dir ? `${tildePath(dir, homeDir)}/.moonpool/uploads/` : "~/.moonpool/uploads/"}</div>
          </div>
        ) : null}
        {gone ? (
          <div class="mp-terminal-gone">
            <SquareTerminal size={28} />
            <div class="mp-terminal-gone__title">{tr("Pane geschlossen", "Pane closed")}</div>
            <div class="faint">{tr("Dieses Pane existiert nicht mehr.", "This pane no longer exists.")}</div>
            <Button variant="primary" icon={X} onClick={() => ctx.close()}>
              {tr("Panel schließen", "Close panel")}
            </Button>
          </div>
        ) : null}
      </div>
      {uploads.length > 0 ? (
        <div class="mp-terminal-uploads">
          {uploads.map((u) => (
            <div key={u.id} class="mp-terminal-upload">
              <Upload size={12} />
              <span class="truncate">{u.name}</span>
              <Meter value={u.total > 0 ? u.loaded / u.total : 0} />
              <span class="faint num">{u.total > 0 ? `${Math.round((u.loaded / u.total) * 100)} %` : ""}</span>
              <IconButton size="sm" icon={X} label={tr("Abbrechen", "Cancel")} onClick={() => u.abort.abort()} />
            </div>
          ))}
        </div>
      ) : null}
      {!gone ? (
        <div class="mp-terminal-input">
          {showKeys ? <KeyBar ctrl={ctrl} onToggleCtrl={() => setCtrl(!ctrl)} onKey={onKeyBar} /> : null}
          <div class="mp-terminal-inputrow">
            <Segmented<InputMode>
              size="sm"
              value={mode}
              onValue={(m) => {
                setMode(m);
                setCtrl(false);
              }}
              options={[
                { value: "live", label: <Zap size={13} />, title: tr("Live-Eingabe: jede Taste geht sofort ans Terminal", "Live input: every key goes straight to the terminal") },
                { value: "line", label: <TextCursorInput size={13} />, title: tr("Zeilen-Eingabe: Text erst mit Enter senden", "Line input: send text with Enter") },
              ]}
            />
            <IconButton
              icon={ClipboardList}
              label={tr("Snippet einfügen oder senden", "Insert or send a snippet")}
              onClick={async () => {
                const picked = await pickSnippet();
                if (!picked) return;
                if (picked.action === "send") await submit(picked.text, true, false);
                else insert(picked.text);
              }}
            />
            {mode === "live" ? (
              <button type="button" class={`mp-terminal-live ${focused ? "is-focused" : ""}`} onClick={focusInput}>
                <span class="mp-terminal-live__badge">LIVE</span>
                <span class="truncate">
                  {focused ? tr("Tasten gehen direkt ans Terminal", "Keys go straight to the terminal") : tr("Klicken, um ins Terminal zu tippen", "Click to type into the terminal")}
                </span>
                {ctrl ? <span class="mp-terminal-live__ctrl">⌃</span> : null}
              </button>
            ) : (
              <div class="mp-terminal-composer">
                <textarea
                  ref={composerRef}
                  class="mp-textarea"
                  rows={Math.min(8, Math.max(1, composer.split("\n").length))}
                  value={composer}
                  placeholder={
                    status !== null && status !== "blocked"
                      ? tr(`Prompt an ${pane?.agent ?? "Agent"} – Enter sendet, ⇧Enter neue Zeile, ↑ Verlauf`, `Prompt to ${pane?.agent ?? "agent"} – Enter sends, ⇧Enter new line, ↑ history`)
                      : tr("Befehl – Enter sendet, ⌥Enter ohne Enter, ⇧Enter neue Zeile, ↑ Verlauf", "Command – Enter sends, ⌥Enter without Enter, ⇧Enter new line, ↑ history")
                  }
                  onInput={(e) => {
                    setComposer(e.currentTarget.value);
                    histPos.current = -1;
                  }}
                  onKeyDown={onComposerKey}
                />
                {ctrl ? <span class="mp-terminal-live__ctrl">⌃</span> : null}
              </div>
            )}
            <IconButton icon={Paperclip} label={tr("Datei anhängen", "Attach file")} onClick={() => fileRef.current?.click()} />
            {mode === "line" ? (
              <Button variant="primary" size="sm" icon={CornerDownLeft} busy={sending} onClick={() => void submit(composer, true, true)}>
                {tr("Senden", "Send")}
              </Button>
            ) : null}
            <input
              ref={fileRef}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                const input = e.currentTarget;
                startUploads([...(input.files ?? [])]);
                input.value = "";
              }}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

definePanel<Params>({
  kind: "terminal",
  title: (p) => {
    const entry = findPane({ session: p.session, paneId: p.paneId });
    return entry ? paneTitle(entry) : tr("Terminal", "Terminal");
  },
  icon: SquareTerminal,
  component: Panel,
  placement: "center",
  instanceId: (p) => `${p.session}|${p.paneId}`,
  minimumWidth: 320,
  minimumHeight: 200,
});
