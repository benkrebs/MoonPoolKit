// File panel: viewer + editor for one file (Markdown, CSV/TSV, code/text, HTML, SVG, images, PDF, video/audio,
// binaries). Modes view / edit / split are persisted in the params; saves are conflict-safe (If-Match ETag),
// unsaved drafts survive closing the panel (sessionStorage) and external changes are detected on focus/poll.

import "./file.css";
import type { EditorView } from "@codemirror/view";
import type { ComponentChildren } from "preact";
import { openSearchPanel } from "@codemirror/search";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { LucideIcon } from "lucide-preact";
import {
  AArrowDown,
  AArrowUp,
  Braces,
  CodeXml,
  Columns2,
  Copy,
  Download,
  Ellipsis,
  ExternalLink,
  Eye,
  File,
  FileCode,
  FileImage,
  FileMusic,
  FilePlay,
  FileSpreadsheet,
  FileText,
  FileType,
  Folder,
  FolderOpen,
  Globe,
  Link,
  Lock,
  Pencil,
  PenLine,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  TableOfContents,
  TextWrap,
  TriangleExclamationPoint,
  X,
} from "lucide-preact";
import { api, ApiError, fileUrl, get, request } from "../../api/http.ts";
import { fmtBytes, fmtDateTime, fmtNumber, fmtRelative, tr } from "../../i18n.ts";
import { basename, dirname, fileType, KIND_LABELS, looksBinary, MAX_SAVE_BYTES, TEXT_VIEW_LIMIT, textLineEnding, type FileKind, type FileType as FType } from "../../lib/filetypes.ts";
import { openFolder, type FileMode, type FileParams } from "../../shell/actions.ts";
import { definePanel, type PanelProps } from "../../shell/panels.ts";
import { home } from "../../state/store.ts";
import { Button, EmptyState, ErrorBox, IconButton, Pill, Segmented, Spacer, Toolbar } from "../../ui/controls.tsx";
import { useAsync, useDebounced, useInterval, useNow, useStoredState } from "../../ui/hooks.ts";
import { confirmDialog, openDialog, openMenu, toast, type MenuItem } from "../../ui/overlay.tsx";
import { CodeEditor, type CursorInfo } from "./CodeEditor.tsx";
import { languageName } from "./cm.ts";
import { ConflictDialog, downloadText, type ConflictChoice } from "./ConflictDialog.tsx";
import { CsvGrid } from "./CsvGrid.tsx";
import { textStats, toggleTask } from "./markdown.ts";
import { MarkdownView } from "./MarkdownView.tsx";
import { MdToolbar } from "./MdToolbar.tsx";
import { WysiwygEditor } from "./WysiwygEditor.tsx";
import { editorTopLine, previewTopLine, scrollEditorToLine, scrollPreviewToLine } from "./scrollsync.ts";
import { CenterSpinner, createRawLink, DownloadButton, HtmlLivePreview, HtmlView, ImageView, InfoCard, MediaView, PdfView } from "./viewers.tsx";

interface Stat {
  path: string;
  type: string;
  size: number;
  mtime: number;
  etag: string;
  mime: string;
}

interface Loaded {
  stat: Stat;
  type: FType;
  /** Saved text without BOM (null for non-text, folders and not-yet-loaded large files). */
  text: string | null;
  bom: boolean;
  etag: string;
  /** Text kind above the view limit and not opened anyway. */
  tooLarge: boolean;
  /** Opened although large → read-only. */
  forced: boolean;
  /** Not valid UTF-8 → read-only (saving would corrupt it). */
  lossy: boolean;
}

interface StoredDraft {
  text: string;
  etag: string;
  savedAt: number;
}

const KIND_ICONS: Record<FileKind, LucideIcon> = {
  markdown: FileText,
  csv: FileSpreadsheet,
  code: FileCode,
  text: FileText,
  html: Globe,
  svg: FileImage,
  image: FileImage,
  pdf: FileType,
  video: FilePlay,
  audio: FileMusic,
  binary: File,
};

const draftKey = (path: string): string => `moonpool.web.file.unsaved:${path}`;

function readDraft(path: string): StoredDraft | null {
  try {
    const raw = sessionStorage.getItem(draftKey(path));
    if (!raw) return null;
    const v = JSON.parse(raw) as StoredDraft;
    return typeof v.text === "string" ? v : null;
  } catch {
    return null;
  }
}

function writeDraft(path: string, draft: StoredDraft | null): void {
  try {
    if (draft) sessionStorage.setItem(draftKey(path), JSON.stringify(draft));
    else sessionStorage.removeItem(draftKey(path));
  } catch {
    // storage full / disabled – the draft only lives in memory then
  }
}

/** Loads a file as UTF-8 text (BOM kept separately); `lossy` when the bytes are not valid UTF-8. */
async function fetchText(path: string, signal?: AbortSignal): Promise<{ text: string; bom: boolean; etag: string; lossy: boolean }> {
  const res = await request(fileUrl(path), { signal, headers: { "cache-control": "no-cache" } });
  const etag = res.headers.get("etag") ?? "";
  const buf = await res.arrayBuffer();
  let text: string;
  let lossy = false;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf);
  } catch {
    text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(buf);
    lossy = true;
  }
  const bom = text.startsWith("\uFEFF");
  return { text: bom ? text.slice(1) : text, bom, etag, lossy };
}

async function loadFile(path: string, signal: AbortSignal, opts: { forceText: boolean; forceLarge: boolean }): Promise<Loaded> {
  const stat = await get<Stat>("/api/fs/stat", { path }, signal);
  let type = fileType(path, stat.mime);
  const base: Loaded = { stat, type, text: null, bom: false, etag: stat.etag, tooLarge: false, forced: false, lossy: false };
  if (stat.type === "directory") return base;
  if (type.kind === "binary" && (opts.forceText || stat.size === 0)) {
    type = { ...fileType(`${path}.txt`), ext: type.ext };
  } else if (type.kind === "binary" && stat.size <= TEXT_VIEW_LIMIT) {
    // Unknown extension: sniff the first bytes.
    const head = await request(fileUrl(path), { signal, headers: { range: "bytes=0-8191" } });
    if (!looksBinary(new Uint8Array(await head.arrayBuffer()))) type = { ...fileType(`${path}.txt`), ext: type.ext };
  }
  if (!type.text) return { ...base, type };
  if (stat.size > TEXT_VIEW_LIMIT && !opts.forceLarge) return { ...base, type, tooLarge: true };
  const t = await fetchText(path, signal);
  return { ...base, type, text: t.text, bom: t.bom, etag: t.etag || stat.etag, forced: stat.size > TEXT_VIEW_LIMIT, lossy: t.lossy };
}

type ReloadIntent = "initial" | "auto" | "discard";

function FilePanel({ ctx }: PanelProps<FileParams>) {
  const path = ctx.params.path;
  const name = basename(path);
  const dir = dirname(path);
  const [forceText, setForceText] = useState(false);
  const [forceLarge, setForceLarge] = useState(false);
  const file = useAsync((signal) => loadFile(path, signal, { forceText, forceLarge }), [path, forceText, forceLarge], { enabled: !!path });
  const loaded = file.data;
  const type = loaded?.type ?? fileType(path);

  const [content, setContentState] = useState("");
  const [draft, setDraftState] = useState("");
  const contentRef = useRef("");
  const draftRef = useRef("");
  const etagRef = useRef("");
  const [etag, setEtag] = useState("");
  const intent = useRef<ReloadIntent>("initial");
  /** The loaded text has been applied to content/draft (editors mount only then, so `line` reveals work). */
  const [appliedText, setAppliedText] = useState(false);
  const restoredOnce = useRef(false);
  const [restored, setRestored] = useState<{ savedAt: number; changedSince: boolean } | null>(null);
  const [external, setExternal] = useState<{ etag: string; deleted?: boolean } | null>(null);
  const dismissedEtag = useRef<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [statPatch, setStatPatch] = useState<{ size: number; mtime: number } | null>(null);
  const [cursor, setCursor] = useState<CursorInfo | null>(null);
  const [view, setView] = useState<EditorView | null>(null);
  const flushRef = useRef<(() => void) | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const [csvRaw, setCsvRaw] = useState(false);
  const [htmlSource, setHtmlSource] = useState(false);
  const [fontSize, setFontSize] = useStoredState("file.fontSize", 13);
  const [wrapCode, setWrapCode] = useStoredState("file.wrap.code", false);
  const [wrapText, setWrapText] = useStoredState("file.wrap.text", true);
  const [showToc, setShowToc] = useStoredState("file.toc", true);
  const [splitRatio, setSplitRatio] = useStoredState("file.split", 0.5);
  useNow(30_000);

  const setContent = (t: string): void => {
    contentRef.current = t;
    setContentState(t);
  };
  const setDraft = (t: string): void => {
    draftRef.current = t;
    setDraftState(t);
  };

  // Apply loaded data (initial load, reloads).
  useEffect(() => {
    const d = file.data;
    if (!d) return;
    const how = intent.current;
    intent.current = "auto";
    const dirtyNow = draftRef.current !== contentRef.current;
    if (how === "auto" && dirtyNow && d.text !== null) {
      // Typed while an automatic reload was in flight: keep the draft and the old ETag (saving shows a conflict).
      if (d.etag !== etagRef.current) setExternal({ etag: d.etag });
      return;
    }
    etagRef.current = d.etag;
    setEtag(d.etag);
    setStatPatch(null);
    setExternal(null);
    const text = d.text ?? "";
    setContent(text);
    let next = text;
    if (!restoredOnce.current && d.text !== null) {
      restoredOnce.current = true;
      const stored = readDraft(path);
      if (stored && stored.text !== text && !d.lossy && !d.forced) {
        next = stored.text;
        const changedSince = stored.etag !== d.etag;
        setRestored({ savedAt: stored.savedAt, changedSince });
        if (changedSince) {
          etagRef.current = stored.etag;
          dismissedEtag.current = d.etag;
        }
      } else if (stored) {
        writeDraft(path, null);
      }
    } else if (how === "discard") {
      writeDraft(path, null);
      setRestored(null);
    }
    setDraft(next);
    setAppliedText(d.text !== null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.data]);

  const dirty = loaded?.text !== null && loaded !== undefined && draft !== content;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  // Title with dirty marker.
  useEffect(() => {
    ctx.setTitle(dirty ? `${name} ●` : name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, dirty]);

  // Keep unsaved drafts in sessionStorage (restored with a banner when the panel is reopened).
  useEffect(() => {
    if (!loaded || loaded.text === null) return;
    const id = window.setTimeout(() => writeDraft(path, dirty ? { text: draft, etag: etagRef.current, savedAt: Date.now() } : null), 400);
    return () => window.clearTimeout(id);
  }, [draft, dirty, loaded, path]);
  useEffect(
    () => () => {
      if (dirtyRef.current) writeDraft(path, { text: draftRef.current, etag: etagRef.current, savedAt: Date.now() });
    },
    [path],
  );

  // ---- capabilities -----------------------------------------------------------------------------

  const stat = loaded ? { ...loaded.stat, ...(statPatch ?? {}) } : null;
  const isText = !!loaded && loaded.text !== null;
  const readOnlyReason = !isText
    ? null
    : loaded.forced
      ? tr("Große Datei – nur lesen", "Large file – read-only")
      : loaded.lossy
        ? tr("Keine gültige UTF-8-Datei – nur lesen", "Not valid UTF-8 – read-only")
        : forbidden
          ? tr("Keine Schreibrechte", "No write permission")
          : (stat?.size ?? 0) > MAX_SAVE_BYTES
            ? tr("Größer als 20 MiB – Sichern nicht möglich", "Larger than 20 MiB – cannot save")
            : null;
  const canEdit = isText && type.editable && readOnlyReason === null;
  const effectiveKind: FileKind = loaded?.forced ? (type.kind === "code" ? "code" : "text") : type.kind;
  const rendered = isText && type.rendered && !loaded?.forced;
  // Markdown additionally gets the WYSIWYG editor when the file is writable.
  const modes: FileMode[] = !isText ? [] : rendered ? (effectiveKind === "markdown" && canEdit ? ["view", "wysiwyg", "edit", "split"] : ["view", "edit", "split"]) : canEdit ? ["view", "edit"] : [];
  const requested = ctx.params.mode ?? "view";
  const mode: FileMode = modes.includes(requested) ? requested : requested === "split" && modes.includes("edit") ? "edit" : "view";
  const setMode = (m: FileMode): void => ctx.updateParams({ mode: m });
  const eol = useMemo(() => textLineEnding(content), [content]);
  const wrap = effectiveKind === "code" ? wrapCode : wrapText;
  const setWrap = (v: boolean): void => (effectiveKind === "code" ? setWrapCode(v) : setWrapText(v));
  const revealLine = ctx.params.line;
  const lineRevealed = (): void => ctx.updateParams({ line: undefined });

  // ---- save / reload ----------------------------------------------------------------------------

  const reload = (how: ReloadIntent): void => {
    intent.current = how;
    file.reload();
  };

  const resolveConflict = async (reason: "save" | "external"): Promise<void> => {
    let theirs: { text: string; etag: string } | null = null;
    try {
      theirs = await fetchText(path);
    } catch {
      theirs = null;
    }
    const choice = await openDialog<ConflictChoice>((close) => <ConflictDialog name={name} mine={draftRef.current} theirs={theirs?.text ?? null} reason={reason} close={close} />, { wide: true });
    if (choice === "reload") reload("discard");
    else if (choice === "overwrite") await save(theirs ? theirs.etag : "");
    else if (choice === "keep" && theirs) {
      dismissedEtag.current = theirs.etag;
      setExternal(null);
    }
  };

  async function save(ifMatch?: string): Promise<void> {
    flushRef.current?.();
    if (!canEdit || savingRef.current) return;
    const text = draftRef.current;
    if (text === contentRef.current && !ifMatch) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const match = ifMatch ?? etagRef.current;
      const res = await api<{ etag: string; size: number; mtime: number }>("/api/fs/file", {
        method: "PUT",
        query: { path },
        body: (loaded?.bom ? "\uFEFF" : "") + text,
        headers: { "content-type": "text/plain; charset=utf-8", ...(match ? { "if-match": match } : {}) },
      });
      etagRef.current = res.etag;
      setEtag(res.etag);
      setContent(text);
      setStatPatch({ size: res.size, mtime: res.mtime });
      setSavedAt(Date.now());
      setExternal(null);
      setRestored(null);
      dismissedEtag.current = null;
      writeDraft(path, null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 412) {
        void resolveConflict("save");
      } else if (e instanceof ApiError && e.status === 403) {
        setForbidden(true);
        toast(e, "error");
      } else {
        toast(e, "error");
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }
  const saveRef = useRef(save);
  saveRef.current = save;

  const askReload = async (): Promise<void> => {
    if (dirtyRef.current) {
      const ok = await confirmDialog({
        title: tr("Neu laden?", "Reload?"),
        message: tr("Ungesicherte Änderungen gehen verloren.", "Unsaved changes will be lost."),
        confirm: tr("Verwerfen & neu laden", "Discard & reload"),
        danger: true,
      });
      if (!ok) return;
    }
    reload("discard");
  };

  // External change detection (focus, tab shown, every 10 s while visible).
  const checkExternal = async (): Promise<void> => {
    if (!loaded || savingRef.current || document.hidden || stat?.type === "directory") return;
    try {
      const s = await get<Stat>("/api/fs/stat", { path });
      if (s.etag === etagRef.current || s.etag === dismissedEtag.current) return;
      if (!dirtyRef.current) {
        reload("auto");
        return;
      }
      setExternal({ etag: s.etag });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404 && dismissedEtag.current !== "deleted") setExternal({ etag: "deleted", deleted: true });
    }
  };
  const checkRef = useRef(checkExternal);
  checkRef.current = checkExternal;
  useInterval(() => void checkRef.current(), ctx.visible ? 10_000 : 0);
  useEffect(() => {
    if (ctx.visible) void checkRef.current();
  }, [ctx.visible]);
  useEffect(() => {
    const onFocus = (): void => void checkRef.current();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  // ⌘S while this panel is active (CodeMirror handles it itself when focused and prevents the default).
  useEffect(() => {
    if (!ctx.active) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "s" || e.altKey) return;
      const active = document.activeElement;
      if (active && active !== document.body && !rootRef.current?.contains(active)) return;
      e.preventDefault();
      void saveRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ctx.active]);

  // ---- split scroll sync ------------------------------------------------------------------------

  const syncLock = useRef<{ src: "editor" | "preview"; until: number } | null>(null);
  const syncFrame = useRef<number | null>(null);
  const sync = (src: "editor" | "preview"): void => {
    if (mode !== "split" || effectiveKind !== "markdown") return;
    const lock = syncLock.current;
    if (lock && lock.src !== src && performance.now() < lock.until) return;
    syncLock.current = { src, until: performance.now() + 120 };
    if (syncFrame.current !== null) cancelAnimationFrame(syncFrame.current);
    syncFrame.current = requestAnimationFrame(() => {
      syncFrame.current = null;
      const preview = previewRef.current;
      if (!view || !preview) return;
      if (src === "editor") scrollPreviewToLine(preview, editorTopLine(view));
      else scrollEditorToLine(view, previewTopLine(preview));
    });
  };

  // ---- derived ----------------------------------------------------------------------------------

  const previewSource = useDebounced(draft, draft.length > 200_000 ? 600 : 150);
  const stats = useMemo(() => (isText && (effectiveKind === "markdown" || effectiveKind === "text") && previewSource.length < 3_000_000 ? textStats(previewSource) : null), [previewSource, isText, effectiveKind]);
  const lang = isText ? languageName(path, effectiveKind) : null;
  const assetVersion = etag || (stat ? String(stat.mtime) : "");
  const svgSrc = useMemo(
    () => (type.kind === "svg" && dirty ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(previewSource)}` : `${fileUrl(path)}&v=${encodeURIComponent(assetVersion)}`),
    [type.kind, dirty, previewSource, path, assetVersion],
  );

  const toggleTaskAt = (index: number): void => {
    const next = toggleTask(draftRef.current, index);
    if (next !== null) setDraft(next);
  };

  // ---- actions ----------------------------------------------------------------------------------

  const copyText = (text: string, msg: string): void => {
    void navigator.clipboard.writeText(text).then(
      () => toast(msg, "success", 1800),
      (e: unknown) => toast(e, "error"),
    );
  };

  const copyRawLink = async (): Promise<void> => {
    try {
      const link = await createRawLink(path);
      copyText(new URL(link.url, location.origin).href, tr("Link kopiert (1 Std. gültig)", "Link copied (valid 1 h)"));
    } catch (e) {
      toast(e, "error");
    }
  };

  const download = (): void => {
    const a = document.createElement("a");
    a.href = fileUrl(path, true);
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
  };

  const moreMenu = (anchor: HTMLElement): void => {
    const items: MenuItem[] = [
      { label: tr("Herunterladen", "Download"), icon: Download, onSelect: download },
      ...(dirty ? [{ label: tr("Entwurf herunterladen", "Download draft"), icon: Download, onSelect: () => downloadText(name, draftRef.current) }] : []),
      { label: tr("Pfad kopieren", "Copy path"), icon: Copy, separator: true, onSelect: () => copyText(path, tr("Pfad kopiert", "Path copied")) },
      { label: tr("Raw-Link kopieren", "Copy raw link"), icon: Link, onSelect: () => void copyRawLink() },
      { label: tr("Im Ordner zeigen", "Show in folder"), icon: FolderOpen, onSelect: () => openFolder(dir) },
      { label: tr("In neuem Tab öffnen", "Open in new tab"), icon: ExternalLink, onSelect: () => window.open(fileUrl(path), "_blank", "noopener") },
    ];
    if (isText) {
      items.push(
        { label: tr("Schrift größer", "Larger font"), icon: AArrowUp, separator: true, hint: `${fontSize}px`, onSelect: () => setFontSize(Math.min(24, fontSize + 1)) },
        { label: tr("Schrift kleiner", "Smaller font"), icon: AArrowDown, onSelect: () => setFontSize(Math.max(9, fontSize - 1)) },
        { label: tr("Schriftgröße zurücksetzen", "Reset font size"), icon: RotateCcw, disabled: fontSize === 13, onSelect: () => setFontSize(13) },
      );
    }
    if (dirty) {
      items.push({
        label: tr("Änderungen verwerfen", "Discard changes"),
        icon: X,
        danger: true,
        separator: true,
        onSelect: () => {
          setDraft(contentRef.current);
          writeDraft(path, null);
          setRestored(null);
        },
      });
    }
    openMenu(anchor, items, { alignRight: true });
  };

  const onRootKey = (e: KeyboardEvent): void => {
    const mod = e.metaKey || e.ctrlKey;
    if (!mod || e.key !== "Enter" || modes.length < 2) return;
    if (e.shiftKey) {
      e.preventDefault();
      setMode(mode === "view" ? "edit" : "view");
    } else if (e.altKey && modes.includes("split")) {
      e.preventDefault();
      setMode(mode === "split" ? "edit" : "split");
    }
  };

  // ---- rendering --------------------------------------------------------------------------------

  if (!path) return <EmptyState icon={FileText} title={tr("Keine Datei", "No file")} />;

  const editor = (opts: { readOnly: boolean; kind?: FileKind; className?: string; withLine?: boolean }) => (
    <CodeEditor
      value={draft}
      onChange={setDraft}
      readOnly={opts.readOnly}
      path={path}
      kind={opts.kind ?? effectiveKind}
      wrap={wrap}
      eol={eol}
      line={opts.withLine === false ? undefined : revealLine}
      onLineRevealed={lineRevealed}
      onView={setView}
      onCursor={setCursor}
      onScroll={() => sync("editor")}
      onSave={() => void saveRef.current()}
      flushRef={flushRef}
      plain={(stat?.size ?? 0) > 8 * 1024 * 1024}
      class={opts.className}
    />
  );

  const split = (left: ComponentChildren, right: ComponentChildren) => (
    <div class="mp-file-split" style={{ "--mp-file-split": `${Math.round(splitRatio * 1000) / 10}%` }}>
      <div class="mp-file-split__pane">{left}</div>
      <div
        class="mp-file-split__divider"
        role="separator"
        aria-orientation="vertical"
        onDblClick={() => setSplitRatio(0.5)}
        onMouseDown={(e) => {
          e.preventDefault();
          const box = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect();
          const move = (ev: MouseEvent): void => setSplitRatio(Math.max(0.2, Math.min(0.8, (ev.clientX - box.left) / box.width)));
          const up = (): void => {
            window.removeEventListener("mousemove", move);
            window.removeEventListener("mouseup", up);
            document.body.classList.remove("mp-file-resizing");
          };
          document.body.classList.add("mp-file-resizing");
          window.addEventListener("mousemove", move);
          window.addEventListener("mouseup", up);
        }}
      />
      <div class="mp-file-split__pane">{right}</div>
    </div>
  );

  const body = (): ComponentChildren => {
    if (!loaded) {
      if (file.error) {
        const missing = file.error instanceof ApiError && file.error.status === 404;
        return (
          <div class="mp-file-center">
            <div class="mp-file-errorcard">
              <ErrorBox error={file.error} onRetry={() => reload("discard")} />
              {missing ? (
                <div class="row">
                  <Button size="sm" icon={FolderOpen} onClick={() => openFolder(dir)}>
                    {tr("Ordner öffnen", "Open folder")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => ctx.close()}>
                    {tr("Schließen", "Close")}
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
        );
      }
      return <CenterSpinner />;
    }
    const s = loaded.stat;
    if (s.type === "directory") {
      return (
        <EmptyState
          icon={Folder}
          title={tr("Das ist ein Ordner", "This is a folder")}
          action={
            <Button icon={FolderOpen} onClick={() => openFolder(path)}>
              {tr("Im Datei-Browser öffnen", "Open in file browser")}
            </Button>
          }
        />
      );
    }
    if (loaded.tooLarge) {
      return (
        <InfoCard
          icon={KIND_ICONS[type.kind]}
          tone="warning"
          title={tr("Große Datei", "Large file")}
          rows={[
            [tr("Größe", "Size"), fmtBytes(s.size)],
            [tr("Typ", "Type"), s.mime],
            [tr("Hinweis", "Note"), tr("Textdateien über 5 MB werden nicht automatisch geladen.", "Text files over 5 MB are not loaded automatically.")],
          ]}
        >
          <DownloadButton path={path} primary />
          <Button icon={Eye} onClick={() => setForceLarge(true)}>
            {tr("Trotzdem öffnen (nur lesen)", "Open anyway (read-only)")}
          </Button>
        </InfoCard>
      );
    }
    switch (type.kind) {
      case "image":
        return <ImageView src={`${fileUrl(path)}&v=${encodeURIComponent(assetVersion)}`} name={name} />;
      case "pdf":
        return <PdfView path={path} version={assetVersion} />;
      case "video":
      case "audio":
        return <MediaView src={`${fileUrl(path)}&v=${encodeURIComponent(assetVersion)}`} kind={type.kind} name={name} />;
      case "binary":
        return (
          <InfoCard
            icon={File}
            title={name}
            rows={[
              [tr("Größe", "Size"), fmtBytes(s.size)],
              [tr("Typ", "Type"), s.mime],
              [tr("Geändert", "Modified"), fmtDateTime(s.mtime)],
            ]}
          >
            <DownloadButton path={path} primary />
            <Button icon={FileText} onClick={() => setForceText(true)}>
              {tr("Als Text öffnen", "Open as text")}
            </Button>
            <Button variant="ghost" icon={FolderOpen} onClick={() => openFolder(dir)}>
              {tr("Im Ordner zeigen", "Show in folder")}
            </Button>
          </InfoCard>
        );
    }
    // Text kinds.
    if (!appliedText) return <CenterSpinner />;
    const ro = !canEdit;
    if (loaded.forced) return editor({ readOnly: true });
    switch (effectiveKind) {
      case "markdown": {
        const preview = (
          <MarkdownView
            source={previewSource}
            path={path}
            editable={canEdit}
            onToggleTask={toggleTaskAt}
            showToc={showToc && mode === "view"}
            scrollRef={previewRef}
            onScroll={() => sync("preview")}
            line={mode === "view" ? revealLine : undefined}
            onLineRevealed={lineRevealed}
          />
        );
        if (mode === "view") return preview;
        if (mode === "wysiwyg") return <WysiwygEditor key={path} value={draft} onChange={setDraft} readOnly={ro} dir={dir} eol={eol === "\r\n" ? "\r\n" : "\n"} onSave={() => void saveRef.current()} />;
        const ed = (
          <div class="mp-file-editcol">
            {canEdit ? <MdToolbar view={view} /> : null}
            {editor({ readOnly: ro })}
          </div>
        );
        return mode === "split" ? split(ed, preview) : ed;
      }
      case "csv": {
        const grid = <CsvGrid key={path} text={draft} onText={canEdit && mode !== "view" ? setDraft : undefined} delimiter={type.delimiter} path={path} />;
        if (mode === "view") return grid;
        if (mode === "split") return split(grid, editor({ readOnly: ro, kind: "csv" }));
        return csvRaw ? editor({ readOnly: ro, kind: "csv" }) : grid;
      }
      case "html": {
        if (mode === "view") return htmlSource ? editor({ readOnly: true }) : <HtmlView path={path} version={assetVersion} />;
        if (mode === "split") return split(editor({ readOnly: ro }), <HtmlLivePreview path={path} html={previewSource} />);
        return editor({ readOnly: ro });
      }
      case "svg": {
        const img = <ImageView src={svgSrc} name={name} />;
        if (mode === "view") return img;
        if (mode === "split") return split(editor({ readOnly: ro }), img);
        return editor({ readOnly: ro });
      }
      default:
        return editor({ readOnly: ro || mode === "view" });
    }
  };

  const KindIcon = KIND_ICONS[type.kind];
  const homeDir = home.value;
  const hasEditor =
    isText &&
    (loaded?.forced ||
      effectiveKind === "code" ||
      effectiveKind === "text" ||
      (effectiveKind === "markdown" && mode !== "view" && mode !== "wysiwyg") ||
      (effectiveKind === "csv" && (mode === "split" || (mode === "edit" && csvRaw))) ||
      ((effectiveKind === "html" || effectiveKind === "svg") && (mode !== "view" || (effectiveKind === "html" && htmlSource))));
  const modeOptions = modes.map((m) => ({
    value: m,
    title: m === "view" ? tr("Ansicht (⌘⇧↩)", "View (⌘⇧↩)") : m === "wysiwyg" ? tr("WYSIWYG – „/“ für Befehle", "WYSIWYG – “/” for commands") : m === "edit" ? (canEdit ? tr("Bearbeiten (⌘⇧↩)", "Edit (⌘⇧↩)") : tr("Quelltext", "Source")) : tr("Geteilt (⌘⌥↩)", "Split (⌘⌥↩)"),
    label: (
      <span class="mp-file-seg">
        {m === "view" ? <Eye size={13} /> : m === "wysiwyg" ? <PenLine size={13} /> : m === "edit" ? canEdit ? <Pencil size={13} /> : <CodeXml size={13} /> : <Columns2 size={13} />}
        <span class="mp-file-seg__label">{m === "view" ? tr("Ansicht", "View") : m === "wysiwyg" ? "WYSIWYG" : m === "edit" ? (canEdit ? tr("Bearbeiten", "Edit") : tr("Quelltext", "Source")) : tr("Geteilt", "Split")}</span>
      </span>
    ),
  }));

  return (
    <div class="mp-file" ref={rootRef} style={{ "--mp-file-fs": `${fontSize}px` }} onKeyDown={onRootKey}>
      <Toolbar class="mp-file-toolbar">
        <KindIcon size={15} class="mp-file-kindicon" />
        <div class="mp-file-title" title={path}>
          <button type="button" class="mp-file-crumb truncate" onClick={() => openFolder(dir)} title={tr(`Ordner öffnen: ${dir}`, `Open folder: ${dir}`)}>
            {"\u200E"}
            {homeDir && (dir === homeDir || dir.startsWith(`${homeDir}/`)) ? `~${dir.slice(homeDir.length)}` : dir}/{"\u200E"}
          </button>
          <span class="mp-file-name">{name}</span>
          {dirty ? <span class="mp-file-dirty" title={tr("Ungesicherte Änderungen", "Unsaved changes")} /> : null}
        </div>
        {readOnlyReason ? (
          <Pill tone="warning" icon={Lock} title={readOnlyReason}>
            {tr("Nur lesen", "Read-only")}
          </Pill>
        ) : null}
        <Spacer />
        {effectiveKind === "markdown" && mode === "view" && isText ? <IconButton size="sm" icon={TableOfContents} label={tr("Gliederung", "Outline")} active={showToc} onClick={() => setShowToc(!showToc)} /> : null}
        {effectiveKind === "csv" && mode === "edit" ? <IconButton size="sm" icon={Braces} label={tr("Rohtext bearbeiten", "Edit raw text")} active={csvRaw} onClick={() => setCsvRaw(!csvRaw)} /> : null}
        {effectiveKind === "html" && mode === "view" && isText ? <IconButton size="sm" icon={CodeXml} label={tr("Quelltext", "Source")} active={htmlSource} onClick={() => setHtmlSource(!htmlSource)} /> : null}
        {hasEditor ? (
          <>
            <IconButton size="sm" icon={TextWrap} label={tr("Zeilen umbrechen", "Wrap lines")} active={wrap} onClick={() => setWrap(!wrap)} />
            <IconButton size="sm" icon={Search} label={tr("Suchen (⌘F)", "Find (⌘F)")} disabled={!view} onClick={() => view && openSearchPanel(view)} />
          </>
        ) : null}
        {modeOptions.length > 1 ? <Segmented size="sm" value={mode} options={modeOptions} onValue={setMode} /> : null}
        {isText && type.editable ? (
          <Button size="sm" variant={dirty ? "primary" : "ghost"} icon={Save} busy={saving} disabled={!dirty || !canEdit} onClick={() => void save()} title={tr("Sichern (⌘S)", "Save (⌘S)")}>
            <span class="mp-file-savelabel">{tr("Sichern", "Save")}</span>
          </Button>
        ) : null}
        <IconButton size="sm" icon={RefreshCw} label={tr("Neu laden", "Reload")} busy={file.loading && !!loaded} onClick={() => void askReload()} />
        <IconButton size="sm" icon={Ellipsis} label={tr("Mehr", "More")} onClick={(e) => moreMenu(e.currentTarget as HTMLElement)} />
      </Toolbar>
      {restored ? (
        <div class="mp-file-banner is-info">
          <RotateCcw size={14} />
          <span>
            {tr("Ungesicherte Änderungen wiederhergestellt", "Unsaved changes restored")} ({fmtRelative(restored.savedAt)}).
            {restored.changedSince ? ` ${tr("Die Datei wurde seitdem geändert – beim Sichern erscheint ein Konflikt-Dialog.", "The file changed since – saving will show a conflict dialog.")}` : ""}
          </span>
          <span class="mp-spacer" />
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setDraft(contentRef.current);
              writeDraft(path, null);
              setRestored(null);
              if (loaded) etagRef.current = loaded.etag;
            }}
          >
            {tr("Verwerfen", "Discard")}
          </Button>
          <IconButton size="sm" icon={X} label={tr("Ausblenden", "Dismiss")} onClick={() => setRestored(null)} />
        </div>
      ) : null}
      {external ? (
        <div class="mp-file-banner is-warning">
          <TriangleExclamationPoint size={14} />
          <span>{external.deleted ? tr("Die Datei wurde gelöscht oder verschoben.", "The file was deleted or moved.") : tr("Die Datei wurde außerhalb geändert.", "The file was changed outside.")}</span>
          <span class="mp-spacer" />
          {!external.deleted ? (
            <>
              <Button size="sm" variant="ghost" onClick={() => void resolveConflict("external")}>
                {tr("Vergleichen", "Compare")}
              </Button>
              <Button size="sm" onClick={() => reload("discard")}>
                {tr("Neu laden", "Reload")}
              </Button>
            </>
          ) : null}
          <IconButton
            size="sm"
            icon={X}
            label={tr("Ignorieren", "Ignore")}
            onClick={() => {
              dismissedEtag.current = external.etag;
              setExternal(null);
            }}
          />
        </div>
      ) : null}
      <div class="mp-file-body">{body()}</div>
      <div class="mp-file-status">
        <span>{tr(...KIND_LABELS[effectiveKind])}</span>
        {lang && lang !== "Markdown" ? <span>{lang}</span> : null}
        {stat ? <span class="num">{fmtBytes(stat.size)}</span> : null}
        {stat ? <span title={fmtDateTime(stat.mtime)}>{fmtRelative(stat.mtime)}</span> : null}
        {isText ? <span>{eol === "\r\n" ? "CRLF" : "LF"}</span> : null}
        {isText ? <span>{loaded?.bom ? "UTF-8 BOM" : loaded?.lossy ? tr("kein UTF-8", "not UTF-8") : "UTF-8"}</span> : null}
        <span class="mp-spacer" />
        {stats ? (
          <span class="num">
            {fmtNumber(stats.words)} {tr("Wörter", "words")} · {fmtNumber(stats.chars)} {tr("Zeichen", "chars")}
          </span>
        ) : null}
        {hasEditor && cursor ? (
          <span class="num">
            {tr("Z", "Ln")} {cursor.line}, {tr("Sp", "Col")} {cursor.col}
            {cursor.selected > 0 ? ` (${fmtNumber(cursor.selected)} ${tr("ausgewählt", "selected")})` : ""} · {fmtNumber(cursor.lines)} {tr("Zeilen", "lines")}
          </span>
        ) : null}
        {savedAt ? <span class="mp-file-saved">{tr("Gesichert", "Saved")} {fmtRelative(savedAt)}</span> : null}
      </div>
    </div>
  );
}

definePanel<FileParams>({
  kind: "file",
  title: (p) => basename(p.path ?? "") || tr("Datei", "File"),
  icon: FileText,
  component: FilePanel,
  placement: "center",
  instanceId: (p) => String(p.path),
  minimumWidth: 260,
});
