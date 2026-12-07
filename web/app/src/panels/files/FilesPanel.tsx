// File browser: breadcrumb path bar (editable), history, list with columns or lazily expanding tree, Git markers,
// filter, sort, context menu, keyboard navigation, drag & drop upload. Follows `activeDir` when `follow` is set.

import { Fragment, type JSX } from "preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Copy,
  Download,
  Ellipsis,
  Eye,
  EyeOff,
  ExternalLink,
  File as FileIcon,
  FileArchive,
  FileCode,
  FileImage,
  FileMusic,
  FilePlay,
  FilePlus,
  FileSpreadsheet,
  FileTerminal,
  FileText,
  Folder,
  FolderOpen,
  FolderSymlink,
  FolderTree,
  GitBranch,
  Globe,
  House,
  Link,
  List,
  ListTree,
  LocateFixed,
  Pencil,
  RefreshCw,
  Search,
  Upload,
  X,
} from "lucide-preact";
import type { LucideIcon } from "lucide-preact";
import { api, ApiError, fileUrl, get, post } from "../../api/http.ts";
import type { FsList, FsStat } from "../../api/types.ts";
import { fmtBytes, fmtDateTime, fmtNumber, fmtRelative, tr } from "../../i18n.ts";
import {
  abbreviateHome,
  baseName,
  crumbs,
  expandHome,
  extension,
  isDirEntry,
  joinPath,
  matchesFilter,
  normalizePath,
  parentPath,
  sortEntries,
  typeaheadIndex,
  validFileName,
  type PathEntry,
  type SortDir,
  type SortKey,
} from "../../lib/filesPath.ts";
import { openFile, openGit, openPanel, openWebView, PANEL, selectDir, type FileMode, type FilesParams } from "../../shell/actions.ts";
import type { PanelProps } from "../../shell/panels.ts";
import { activeDir, home } from "../../state/store.ts";
import { Button, EmptyState, ErrorBox, IconButton, Input, Spinner } from "../../ui/controls.tsx";
import { useAsync, useStoredState } from "../../ui/hooks.ts";
import { attempt, openMenu, promptDialog, toast, type MenuItem } from "../../ui/overlay.tsx";
import { useUploads, type UploadItem } from "./uploads.ts";

type Entry = PathEntry;
type ViewMode = "list" | "tree";

interface Listing extends Omit<FsList, "entries"> {
  entries: Entry[];
}

interface ChildState {
  entries?: Entry[];
  loading?: boolean;
  error?: string;
}

interface Row {
  entry: Entry;
  depth: number;
  expanded: boolean;
  child?: ChildState;
}

/** Rows rendered at once; larger folders ask to filter. */
const MAX_ROWS = 2000;

const GIT_LABEL: Record<NonNullable<Entry["git"]>, () => string> = {
  M: () => tr("Geändert", "Modified"),
  A: () => tr("Hinzugefügt", "Added"),
  D: () => tr("Gelöscht", "Deleted"),
  R: () => tr("Umbenannt", "Renamed"),
  "?": () => tr("Nicht versioniert", "Untracked"),
  U: () => tr("Konflikt", "Conflict"),
};

const GIT_CLASS: Record<NonNullable<Entry["git"]>, string> = { M: "m", A: "a", D: "d", R: "r", "?": "u", U: "c" };

const EXT_ICONS: [LucideIcon, string[]][] = [
  [FileText, ["md", "markdown", "txt", "rtf", "log", "pdf", "doc", "docx"]],
  [FileImage, ["png", "jpg", "jpeg", "gif", "webp", "svg", "heic", "bmp", "ico", "avif", "tiff"]],
  [FilePlay, ["mp4", "mov", "m4v", "webm", "mkv", "avi"]],
  [FileMusic, ["mp3", "wav", "m4a", "aac", "flac", "ogg"]],
  [FileArchive, ["zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "dmg", "ipa"]],
  [FileSpreadsheet, ["csv", "tsv", "xls", "xlsx", "numbers"]],
  [FileTerminal, ["sh", "bash", "zsh", "fish", "command"]],
  [
    FileCode,
    ["ts", "tsx", "js", "jsx", "mjs", "cjs", "json", "jsonl", "yml", "yaml", "toml", "xml", "html", "htm", "css", "scss", "swift", "py", "rb", "go", "rs", "java", "kt", "c", "h", "cpp", "hpp", "m", "mm", "php", "sql", "lua", "vue", "svelte", "plist", "env", "ini", "conf"],
  ],
];

function entryIcon(e: Entry, expanded: boolean): LucideIcon {
  if (e.type === "symlink" && e.link_type === "dir") return FolderSymlink;
  if (isDirEntry(e)) return expanded ? FolderOpen : Folder;
  const ext = extension(e.name);
  return EXT_ICONS.find(([, exts]) => exts.includes(ext))?.[0] ?? FileIcon;
}

async function copyText(text: string, what: string): Promise<void> {
  await attempt(() => navigator.clipboard.writeText(text), tr(`${what} kopiert`, `${what} copied`));
}

function download(path: string): void {
  const a = document.createElement("a");
  a.href = fileUrl(path, true);
  a.download = baseName(path);
  document.body.append(a);
  a.click();
  a.remove();
}

async function rawLink(path: string): Promise<string> {
  const res = await post<{ url: string; expires_at: number }>("/api/fs/link", { path });
  return res.url;
}

export function FilesPanel({ ctx }: PanelProps<FilesParams>) {
  const homeDir = home.value;
  const follow = ctx.params.follow === true;
  const requested = follow ? (activeDir.value ?? "~") : (ctx.params.path ?? activeDir.value ?? "~");
  const cwd = expandHome(requested, homeDir) || "/";

  const [hidden, setHidden] = useStoredState("files.hidden", false);
  const [mode, setMode] = useStoredState<ViewMode>("files.view", "list");
  const [sort, setSort] = useStoredState<{ key: SortKey; dir: SortDir }>("files.sort", { key: "name", dir: "asc" });
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [children, setChildren] = useState<Record<string, ChildState>>({});
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [dropDir, setDropDir] = useState<string | null>(null);
  const history = useRef<{ back: string[]; forward: string[] }>({ back: [], forward: [] });
  const [, setHistoryTick] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadDir = useRef<string>(cwd);
  const typeahead = useRef<{ text: string; at: number }>({ text: "", at: 0 });

  // Tag results with the requested folder so stale data of the previous folder is never shown as the current one.
  const list = useAsync(async (signal) => ({ dir: cwd, data: await get<Listing>("/api/fs/list", { path: cwd, hidden }, signal) }), [cwd, hidden]);
  const listing = list.data?.dir === cwd ? list.data.data : undefined;
  const pendingSelect = useRef<string | null>(null);

  // Title = name of the folder actually shown. Re-applied after every render (setTitle is a no-op when unchanged):
  // a restored layout may overwrite the title after mount, and `follow` changes `cwd` via `activeDir`.
  const shownDir = listing ? normalizePath(listing.path) || cwd : cwd;
  const tabTitle = shownDir === "/" ? "/" : baseName(shownDir);
  const tabTitleRef = useRef(tabTitle);
  tabTitleRef.current = tabTitle;
  useEffect(() => {
    ctx.setTitle(tabTitle);
  });
  useEffect(() => {
    // Layout restore (fromJSON) applies stored titles after the panel mounted: correct it on the next tick.
    const id = window.setTimeout(() => ctx.setTitle(tabTitleRef.current), 0);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // New folder or hidden toggle → drop tree state and filter.
  useEffect(() => {
    setExpanded(new Set());
    setChildren({});
    setFilter("");
    setSelected(pendingSelect.current);
    pendingSelect.current = null;
  }, [cwd, hidden]);

  const loadChildren = useCallback(
    async (dir: string) => {
      setChildren((c) => ({ ...c, [dir]: { ...c[dir], loading: true, error: undefined } }));
      try {
        const res = await get<Listing>("/api/fs/list", { path: dir, hidden });
        setChildren((c) => ({ ...c, [dir]: { entries: res.entries } }));
      } catch (e) {
        setChildren((c) => ({ ...c, [dir]: { error: e instanceof Error ? e.message : String(e) } }));
      }
    },
    [hidden],
  );

  const refresh = useCallback(() => {
    list.reload();
    for (const dir of expanded) void loadChildren(dir);
  }, [list.reload, expanded, loadChildren]);

  // Refresh when the window regains focus and when the tab becomes visible again.
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const visibleRef = useRef(ctx.visible);
  visibleRef.current = ctx.visible;
  useEffect(() => {
    const onFocus = (): void => {
      if (visibleRef.current) refreshRef.current();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
  const wasVisible = useRef(ctx.visible);
  useEffect(() => {
    if (ctx.visible && !wasVisible.current) refreshRef.current();
    wasVisible.current = ctx.visible;
  }, [ctx.visible]);

  const uploads = useUploads(homeDir, (dir) => {
    if (dir === cwd) list.reload();
    else if (children[dir]) void loadChildren(dir);
  });

  // ---- navigation ------------------------------------------------------------------------------

  const navigate = useCallback(
    (to: string, opts: { record?: boolean } = {}) => {
      const target = expandHome(to, homeDir);
      if (!target || target === cwd) {
        if (follow) ctx.updateParams({ path: target, follow: false });
        return;
      }
      if (opts.record !== false) {
        history.current.back.push(cwd);
        history.current.forward = [];
      }
      setHistoryTick((t) => t + 1);
      ctx.updateParams({ path: target, follow: false });
    },
    [cwd, follow, homeDir, ctx],
  );

  const goBack = (): void => {
    const to = history.current.back.pop();
    if (!to) return;
    history.current.forward.push(cwd);
    navigate(to, { record: false });
  };
  const goForward = (): void => {
    const to = history.current.forward.pop();
    if (!to) return;
    history.current.back.push(cwd);
    navigate(to, { record: false });
  };
  const up = parentPath(cwd);
  const goUp = (): void => {
    if (!up) return;
    // Select the folder we came from.
    pendingSelect.current = cwd;
    navigate(up);
  };

  const setFollow = (on: boolean): void => {
    if (on) ctx.updateParams({ follow: true });
    else ctx.updateParams({ follow: false, path: cwd });
  };

  const submitPath = async (): Promise<void> => {
    const raw = draft.trim();
    setEditing(false);
    if (!raw) return;
    const target = raw.startsWith("/") || raw === "~" || raw.startsWith("~/") ? expandHome(raw, homeDir) : joinPath(cwd, raw);
    try {
      const stat = await get<FsStat>("/api/fs/stat", { path: target });
      if (stat.type === "dir") navigate(target);
      else {
        const parent = parentPath(target);
        if (parent && parent !== cwd) {
          pendingSelect.current = target;
          navigate(parent);
        } else setSelected(target);
        openFile(target);
      }
    } catch (e) {
      toast(e, "error");
    }
  };

  // ---- rows ------------------------------------------------------------------------------------

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    const build = (entries: Entry[], depth: number): Row[] => {
      const acc: Row[] = [];
      for (const entry of sortEntries(entries, sort.key, sort.dir)) {
        const isOpen = mode === "tree" && isDirEntry(entry) && expanded.has(entry.path);
        const child = isOpen ? children[entry.path] : undefined;
        const sub = isOpen ? build(child?.entries ?? [], depth + 1) : [];
        if (!matchesFilter(entry.name, filter) && sub.length === 0) continue;
        acc.push({ entry, depth, expanded: isOpen, child }, ...sub);
      }
      return acc;
    };
    if (listing) out.push(...build(listing.entries, 0));
    return out;
  }, [listing, sort.key, sort.dir, mode, expanded, children, filter]);

  const shown = rows.length > MAX_ROWS ? rows.slice(0, MAX_ROWS) : rows;
  const selectedIndex = selected ? shown.findIndex((r) => r.entry.path === selected) : -1;

  useEffect(() => {
    if (!selected || !listRef.current) return;
    listRef.current.querySelector<HTMLElement>(`[data-path="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const toggleExpand = (entry: Entry, open?: boolean): void => {
    const isOpen = expanded.has(entry.path);
    const next = open ?? !isOpen;
    if (next === isOpen) return;
    const set = new Set(expanded);
    if (next) {
      set.add(entry.path);
      if (!children[entry.path]?.entries) void loadChildren(entry.path);
    } else set.delete(entry.path);
    setExpanded(set);
  };

  const openEntry = (entry: Entry, fileMode: FileMode = "view"): void => {
    if (isDirEntry(entry)) navigate(entry.path);
    else openFile(entry.path, fileMode === "view" ? {} : { mode: fileMode });
  };

  const modeFromEvent = (e: { altKey: boolean; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }): FileMode =>
    e.altKey || e.metaKey || e.ctrlKey ? "edit" : e.shiftKey ? "split" : "view";

  // ---- actions ---------------------------------------------------------------------------------

  const newFile = async (dir: string): Promise<void> => {
    const name = await promptDialog({
      title: tr("Neue Datei", "New file"),
      message: tr(`In ${abbreviateHome(dir, homeDir)}`, `In ${abbreviateHome(dir, homeDir)}`),
      placeholder: "notes.md",
      confirm: tr("Anlegen", "Create"),
    });
    if (name === undefined) return;
    if (!validFileName(name)) {
      toast(tr("Ungültiger Dateiname", "Invalid file name"), "error");
      return;
    }
    const target = joinPath(dir, name.trim());
    // The gateway has no If-None-Match: check first so an existing file is never truncated.
    try {
      await get<FsStat>("/api/fs/stat", { path: target });
      toast(tr(`„${name.trim()}“ existiert bereits`, `"${name.trim()}" already exists`), "error");
      return;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) {
        toast(e, "error");
        return;
      }
    }
    const done = await attempt(() => api("/api/fs/file", { method: "PUT", query: { path: target }, body: new Blob([]) }).then(() => true));
    if (!done) return;
    if (dir === cwd) list.reload();
    else void loadChildren(dir);
    setSelected(target);
    openFile(target, { mode: "edit" });
  };

  const pickUpload = (dir: string): void => {
    uploadDir.current = dir;
    fileInput.current?.click();
  };

  const openHtml = async (entry: Entry): Promise<void> => {
    const url = await attempt(() => rawLink(entry.path));
    if (url) openWebView(url, entry.name);
  };

  const entryMenu = (entry: Entry): MenuItem[] => {
    const dir = isDirEntry(entry);
    const folder = dir ? entry.path : (parentPath(entry.path) ?? cwd);
    const items: MenuItem[] = [];
    if (dir) {
      items.push(
        { label: tr("Öffnen", "Open"), icon: FolderOpen, hint: "↵", onSelect: () => navigate(entry.path) },
        { label: tr("In neuem Datei-Browser", "In new file browser"), icon: ExternalLink, onSelect: () => openPanel<FilesParams>(PANEL.files, { path: entry.path, follow: false }, { newInstance: true }) },
      );
      if (mode === "tree") items.push({ label: expanded.has(entry.path) ? tr("Einklappen", "Collapse") : tr("Aufklappen", "Expand"), icon: ListTree, hint: expanded.has(entry.path) ? "←" : "→", onSelect: () => toggleExpand(entry) });
    } else {
      items.push(
        { label: tr("Öffnen", "Open"), icon: FileText, hint: "↵", onSelect: () => openFile(entry.path) },
        { label: tr("Im Editor öffnen", "Open in editor"), icon: Pencil, hint: "⌥↵", onSelect: () => openFile(entry.path, { mode: "edit" }) },
        { label: tr("Geteilt öffnen (Editor + Vorschau)", "Open as split (editor + preview)"), icon: Columns2, hint: "⇧↵", onSelect: () => openFile(entry.path, { mode: "split" }) },
      );
      if (["html", "htm"].includes(extension(entry.name))) items.push({ label: tr("Als Webseite öffnen", "Open as web page"), icon: Globe, onSelect: () => void openHtml(entry) });
      items.push({ label: tr("Herunterladen", "Download"), icon: Download, onSelect: () => download(entry.path) });
    }
    items.push(
      { separator: true, label: tr("Pfad kopieren", "Copy path"), icon: Copy, onSelect: () => void copyText(entry.path, tr("Pfad", "Path")) },
      {
        label: tr("Raw-Link kopieren (1 h gültig)", "Copy raw link (valid 1 h)"),
        icon: Link,
        onSelect: () =>
          void (async () => {
            const url = await attempt(() => rawLink(entry.path));
            if (url) await copyText(new URL(url, location.origin).href, tr("Link", "Link"));
          })(),
      },
      { separator: true, label: tr("In Git zeigen", "Reveal in Git"), icon: GitBranch, onSelect: () => openGit(entry.path) },
      { label: tr("Als aktiven Ordner setzen", "Set as active folder"), icon: LocateFixed, onSelect: () => selectDir(folder) },
      { separator: true, label: tr("Neue Datei …", "New file …"), icon: FilePlus, onSelect: () => void newFile(folder) },
      { label: tr("Hierher hochladen …", "Upload here …"), icon: Upload, onSelect: () => pickUpload(folder) },
    );
    return items;
  };

  const sortItems = (): MenuItem[] => {
    const keys: [SortKey, string][] = [
      ["name", tr("Name", "Name")],
      ["size", tr("Größe", "Size")],
      ["mtime", tr("Geändert", "Modified")],
    ];
    return [
      ...keys.map(([key, label]) => ({ label: tr(`Nach ${label}`, `By ${label.toLowerCase()}`), checked: sort.key === key, onSelect: () => setSort({ key, dir: sort.dir }) })),
      { separator: true, label: tr("Aufsteigend", "Ascending"), checked: sort.dir === "asc", onSelect: () => setSort({ key: sort.key, dir: "asc" }) },
      { label: tr("Absteigend", "Descending"), checked: sort.dir === "desc", onSelect: () => setSort({ key: sort.key, dir: "desc" }) },
    ];
  };

  const folderMenu = (): MenuItem[] => [
    { label: tr("Neue Datei …", "New file …"), icon: FilePlus, onSelect: () => void newFile(cwd) },
    { label: tr("Dateien hochladen …", "Upload files …"), icon: Upload, onSelect: () => pickUpload(cwd) },
    { separator: true, label: tr("Versteckte Dateien", "Hidden files"), checked: hidden, onSelect: () => setHidden(!hidden) },
    { label: tr("Baumansicht", "Tree view"), checked: mode === "tree", onSelect: () => setMode(mode === "tree" ? "list" : "tree") },
    { label: tr("Folgen (aktiver Ordner)", "Follow (active folder)"), checked: follow, onSelect: () => setFollow(!follow) },
    ...sortItems().map((item, i) => (i === 0 ? { ...item, separator: true } : item)),
    { separator: true, label: tr("Pfad kopieren", "Copy path"), icon: Copy, onSelect: () => void copyText(cwd, tr("Pfad", "Path")) },
    { label: tr("Als aktiven Ordner setzen", "Set as active folder"), icon: LocateFixed, onSelect: () => selectDir(cwd) },
    { label: tr("Git öffnen", "Open Git"), icon: GitBranch, onSelect: () => openGit(cwd) },
    { label: tr("Aktualisieren", "Refresh"), icon: RefreshCw, onSelect: refresh },
  ];

  // ---- keyboard --------------------------------------------------------------------------------

  const onListKey = (e: JSX.TargetedKeyboardEvent<HTMLDivElement>): void => {
    if ((e.target as HTMLElement).closest("input, textarea, button")) return;
    const row = selectedIndex >= 0 ? shown[selectedIndex] : undefined;
    const move = (i: number): void => {
      const target = shown[Math.max(0, Math.min(shown.length - 1, i))];
      if (target) setSelected(target.entry.path);
    };
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (e.altKey && row) openEntry(row.entry);
        else move(selectedIndex + 1);
        return;
      case "ArrowUp":
        e.preventDefault();
        if (e.altKey || e.metaKey) goUp();
        else move(selectedIndex < 0 ? shown.length - 1 : selectedIndex - 1);
        return;
      case "Home":
        e.preventDefault();
        move(0);
        return;
      case "End":
        e.preventDefault();
        move(shown.length - 1);
        return;
      case "PageDown":
        e.preventDefault();
        move(selectedIndex + 15);
        return;
      case "PageUp":
        e.preventDefault();
        move(selectedIndex - 15);
        return;
      case "Enter":
        e.preventDefault();
        if (row) openEntry(row.entry, modeFromEvent(e));
        return;
      case "Backspace":
        e.preventDefault();
        goUp();
        return;
      case "ArrowRight":
        if (e.altKey || e.metaKey) {
          e.preventDefault();
          goForward();
          return;
        }
        if (mode === "tree" && row && isDirEntry(row.entry)) {
          e.preventDefault();
          if (!row.expanded) toggleExpand(row.entry, true);
          else move(selectedIndex + 1);
        }
        return;
      case "ArrowLeft":
        if (e.altKey || e.metaKey) {
          e.preventDefault();
          goBack();
          return;
        }
        if (mode === "tree" && row) {
          e.preventDefault();
          if (row.expanded) toggleExpand(row.entry, false);
          else if (row.depth > 0) {
            for (let i = selectedIndex - 1; i >= 0; i--) {
              if ((shown[i]?.depth ?? 0) < row.depth) {
                move(i);
                break;
              }
            }
          }
        }
        return;
      case "Escape":
        if (filter) {
          e.preventDefault();
          setFilter("");
        }
        return;
      case "/":
        e.preventDefault();
        filterRef.current?.querySelector("input")?.focus();
        return;
    }
    // Type-to-select.
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && e.key !== " ") {
      const now = Date.now();
      const t = typeahead.current;
      const text = now - t.at < 800 ? t.text + e.key : e.key;
      typeahead.current = { text, at: now };
      const names = shown.map((r) => r.entry.name);
      // A repeated single letter cycles through matches; otherwise refine from the current row.
      const from = text.length === 1 ? selectedIndex + 1 : Math.max(0, selectedIndex);
      const i = typeaheadIndex(names, text, from);
      if (i >= 0) move(i);
    }
  };

  // ---- drag & drop -----------------------------------------------------------------------------

  const dropTargetOf = (e: DragEvent): string => {
    const el = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-drop-dir]");
    return el?.dataset.dropDir ?? cwd;
  };
  const onDragOver = (e: DragEvent): void => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    const dir = dropTargetOf(e);
    if (dir !== dropDir) setDropDir(dir);
  };
  const onDragLeave = (e: DragEvent): void => {
    const next = e.relatedTarget as Node | null;
    if (next && rootRef.current?.contains(next)) return;
    // Some browsers report no relatedTarget: only clear once the pointer really left the panel.
    const r = rootRef.current?.getBoundingClientRect();
    if (next || !r || e.clientX <= r.left || e.clientX >= r.right || e.clientY <= r.top || e.clientY >= r.bottom) setDropDir(null);
  };
  const onDrop = (e: DragEvent): void => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    const dir = dropTargetOf(e);
    setDropDir(null);
    const items = [...e.dataTransfer.items];
    const folders = items.filter((it) => it.kind === "file" && it.webkitGetAsEntry?.()?.isDirectory).length;
    const files = items
      .filter((it) => it.kind === "file" && !it.webkitGetAsEntry?.()?.isDirectory)
      .map((it) => it.getAsFile())
      .filter((f): f is File => f !== null);
    if (folders > 0) toast(tr("Ordner können nicht hochgeladen werden – nur Dateien.", "Folders cannot be uploaded – files only."), "error");
    if (files.length > 0) uploads.start(files, dir);
  };

  // ---- render ----------------------------------------------------------------------------------

  const git = listing?.git ?? null;
  const dirCount = listing?.entries.filter(isDirEntry).length ?? 0;
  const fileCount = (listing?.entries.length ?? 0) - dirCount;
  const changed = listing?.entries.filter((e) => e.git !== null).length ?? 0;

  const headerCell = (key: SortKey, label: string, cls: string): JSX.Element => (
    <button
      type="button"
      class={`mp-files-th ${cls} ${sort.key === key ? "is-sorted" : ""}`}
      onClick={() => setSort({ key, dir: sort.key === key && sort.dir === "asc" ? "desc" : "asc" })}
      title={tr("Sortieren", "Sort")}
    >
      <span class="truncate">{label}</span>
      {sort.key === key ? <span class="mp-files-sortdir">{sort.dir === "asc" ? "↑" : "↓"}</span> : null}
    </button>
  );

  const body = (): JSX.Element => {
    if (list.error && !listing) {
      return (
        <div class="mp-files-state">
          <ErrorBox error={list.error} onRetry={list.reload} />
          <div class="row mp-files-state-actions">
            {up ? (
              <Button size="sm" icon={ArrowUp} onClick={goUp}>
                {tr("Nach oben", "Up")}
              </Button>
            ) : null}
            <Button size="sm" icon={House} onClick={() => navigate(homeDir)}>
              {tr("Home", "Home")}
            </Button>
          </div>
        </div>
      );
    }
    if (!listing) {
      return (
        <div class="mp-files-state">
          <Spinner />
        </div>
      );
    }
    if (listing.entries.length === 0) {
      return (
        <EmptyState
          icon={FolderOpen}
          title={tr("Leerer Ordner", "Empty folder")}
          action={
            <div class="row">
              <Button size="sm" icon={FilePlus} onClick={() => void newFile(cwd)}>
                {tr("Neue Datei", "New file")}
              </Button>
              <Button size="sm" icon={Upload} onClick={() => pickUpload(cwd)}>
                {tr("Hochladen", "Upload")}
              </Button>
            </div>
          }
        >
          {hidden ? tr("Dateien hierher ziehen zum Hochladen.", "Drop files here to upload.") : tr("Versteckte Dateien sind ausgeblendet. Dateien hierher ziehen zum Hochladen.", "Hidden files are not shown. Drop files here to upload.")}
        </EmptyState>
      );
    }
    if (rows.length === 0) {
      return (
        <EmptyState icon={Search} title={tr("Keine Treffer", "No matches")} action={<Button size="sm" onClick={() => setFilter("")}>{tr("Filter löschen", "Clear filter")}</Button>}>
          {tr(`Nichts passt zu „${filter}“.`, `Nothing matches "${filter}".`)}
        </EmptyState>
      );
    }
    return (
      <>
        {shown.map((row) => (
          <FileRow
            key={row.entry.path}
            row={row}
            tree={mode === "tree"}
            selected={row.entry.path === selected}
            dropping={dropDir === row.entry.path}
            onSelect={() => setSelected(row.entry.path)}
            onToggle={() => toggleExpand(row.entry)}
            onOpen={(m) => openEntry(row.entry, m)}
            onFileClick={(m) => openFile(row.entry.path, m === "view" ? {} : { mode: m })}
            onMenu={(ev) => {
              setSelected(row.entry.path);
              openMenu(ev, entryMenu(row.entry));
            }}
            onRetry={() => void loadChildren(row.entry.path)}
            modeFromEvent={modeFromEvent}
          />
        ))}
        {rows.length > MAX_ROWS ? (
          <div class="mp-files-more muted">{tr(`… ${fmtNumber(rows.length - MAX_ROWS)} weitere – Filter benutzen`, `… ${fmtNumber(rows.length - MAX_ROWS)} more – use the filter`)}</div>
        ) : null}
      </>
    );
  };

  return (
    <div
      ref={rootRef}
      class={`mp-files ${dropDir === cwd ? "is-dropping" : ""}`}
      onDragOver={onDragOver}
      onDragEnter={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div class="mp-files-bar">
        <IconButton icon={ArrowLeft} size="sm" label={tr("Zurück (⌥←)", "Back (⌥←)")} disabled={history.current.back.length === 0} onClick={goBack} />
        <IconButton icon={ArrowRight} size="sm" label={tr("Vorwärts (⌥→)", "Forward (⌥→)")} disabled={history.current.forward.length === 0} onClick={goForward} />
        <IconButton icon={ArrowUp} size="sm" label={tr("Übergeordneter Ordner (⌫)", "Parent folder (⌫)")} disabled={!up} onClick={goUp} />
        {editing ? (
          <form
            class="mp-files-pathform"
            onSubmit={(e) => {
              e.preventDefault();
              void submitPath();
            }}
          >
            <input
              class="mp-files-pathinput"
              value={draft}
              spellcheck={false}
              autocomplete="off"
              ref={(el) => el?.focus()}
              onInput={(e) => setDraft(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setEditing(false);
                }
              }}
              onBlur={() => setEditing(false)}
              aria-label={tr("Pfad", "Path")}
              placeholder="~/dev"
            />
          </form>
        ) : (
          <div
            class="mp-files-crumbs"
            title={tr("Klicken zum Eingeben eines Pfads", "Click to type a path")}
            onClick={(e) => {
              if ((e.target as HTMLElement).closest(".mp-files-crumb")) return;
              setDraft(abbreviateHome(cwd, homeDir));
              setEditing(true);
            }}
          >
            {crumbs(cwd, homeDir).map((c, i, all) => (
              <Fragment key={c.path}>
                {i > 0 && all[i - 1]?.label !== "/" ? <span class="mp-files-crumbsep">/</span> : null}
                <button
                  type="button"
                  class={`mp-files-crumb ${i === all.length - 1 ? "is-current" : ""} ${dropDir === c.path ? "is-dropping" : ""}`}
                  data-drop-dir={c.path}
                  onClick={() => navigate(c.path)}
                  onContextMenu={(e) =>
                    openMenu(e, [
                      { label: tr("Öffnen", "Open"), icon: FolderOpen, onSelect: () => navigate(c.path) },
                      { label: tr("Pfad kopieren", "Copy path"), icon: Copy, onSelect: () => void copyText(c.path, tr("Pfad", "Path")) },
                      { label: tr("Als aktiven Ordner setzen", "Set as active folder"), icon: LocateFixed, onSelect: () => selectDir(c.path) },
                      { label: tr("In Git zeigen", "Reveal in Git"), icon: GitBranch, onSelect: () => openGit(c.path) },
                    ])
                  }
                >
                  {c.label === "~" ? <House size={12} /> : c.label}
                </button>
              </Fragment>
            ))}
            <Pencil size={11} class="mp-files-crumbedit" />
          </div>
        )}
        {git ? (
          <button type="button" class="mp-files-branch" title={tr(`Git: ${git.root} – Git öffnen`, `Git: ${git.root} – open Git`)} onClick={() => openGit(cwd)}>
            <GitBranch size={12} />
            <span class="truncate">{git.branch ?? tr("losgelöst", "detached")}</span>
            {changed > 0 ? <span class="mp-files-branchcount">{changed}</span> : null}
          </button>
        ) : null}
        <IconButton icon={RefreshCw} size="sm" label={tr("Aktualisieren", "Refresh")} busy={list.loading && !!listing} onClick={refresh} />
      </div>
      <div class="mp-files-tools">
        <div ref={filterRef} class="mp-files-filter">
          <Input
            icon={Search}
            value={filter}
            onValue={setFilter}
            placeholder={tr("In diesem Ordner filtern  /", "Filter this folder  /")}
            aria-label={tr("Filter", "Filter")}
            onKeyDown={(e: JSX.TargetedKeyboardEvent<HTMLInputElement>) => {
              if (e.key === "Escape") {
                setFilter("");
                listRef.current?.focus();
              } else if (e.key === "ArrowDown" || e.key === "Enter") {
                e.preventDefault();
                if (!selected && shown[0]) setSelected(shown[0].entry.path);
                listRef.current?.focus();
              }
            }}
          />
          {filter ? <IconButton icon={X} size="sm" label={tr("Filter löschen", "Clear filter")} onClick={() => setFilter("")} class="mp-files-filterclear" /> : null}
        </div>
        <button type="button" class={`mp-files-follow ${follow ? "is-on" : ""}`} aria-pressed={follow} title={tr("Folgt dem aktiven Ordner (ausgewähltes Pane)", "Follows the active folder (selected pane)")} onClick={() => setFollow(!follow)}>
          <LocateFixed size={13} />
          <span class="mp-files-follow-label">{tr("Folgen", "Follow")}</span>
        </button>
        <IconButton icon={mode === "tree" ? ListTree : List} size="sm" label={mode === "tree" ? tr("Baumansicht (zu Liste wechseln)", "Tree view (switch to list)") : tr("Listenansicht (zu Baum wechseln)", "List view (switch to tree)")} active={mode === "tree"} onClick={() => setMode(mode === "tree" ? "list" : "tree")} />
        <IconButton icon={hidden ? Eye : EyeOff} size="sm" label={hidden ? tr("Versteckte Dateien ausblenden", "Hide hidden files") : tr("Versteckte Dateien zeigen", "Show hidden files")} active={hidden} onClick={() => setHidden(!hidden)} />
        <IconButton icon={ArrowDownWideNarrow} size="sm" label={tr("Sortierung", "Sort")} class="mp-files-sortbtn" onClick={(e) => openMenu(e.currentTarget as HTMLElement, sortItems(), { alignRight: true })} />
        <IconButton icon={Upload} size="sm" label={tr("Dateien hochladen", "Upload files")} busy={uploads.active} onClick={() => pickUpload(cwd)} />
        <IconButton icon={Ellipsis} size="sm" label={tr("Mehr", "More")} onClick={(e) => openMenu(e.currentTarget as HTMLElement, folderMenu(), { alignRight: true })} />
      </div>
      <div class="mp-files-head" role="row">
        {headerCell("name", tr("Name", "Name"), "mp-files-col-name")}
        <span class="mp-files-th mp-files-col-git" title="Git">
          {git ? <GitBranch size={11} /> : null}
        </span>
        {headerCell("size", tr("Größe", "Size"), "mp-files-col-size")}
        {headerCell("mtime", tr("Geändert", "Modified"), "mp-files-col-mtime")}
      </div>
      <div
        ref={listRef}
        class="mp-files-list"
        role="grid"
        tabIndex={0}
        aria-label={tr("Dateien", "Files")}
        onKeyDown={onListKey}
        onContextMenu={(e) => {
          if ((e.target as HTMLElement).closest(".mp-files-row")) return;
          openMenu(e, folderMenu());
        }}
      >
        {body()}
      </div>
      {uploads.items.length > 0 ? <UploadList items={uploads.items} home={homeDir} onCancel={uploads.cancel} onClear={uploads.clearFinished} /> : null}
      <div class="mp-files-foot">
        <span class="truncate">
          {listing
            ? [
                dirCount ? tr(`${fmtNumber(dirCount)} Ordner`, `${fmtNumber(dirCount)} folders`) : "",
                fileCount ? tr(`${fmtNumber(fileCount)} Dateien`, `${fmtNumber(fileCount)} files`) : "",
                changed ? tr(`${fmtNumber(changed)} geändert`, `${fmtNumber(changed)} changed`) : "",
                filter ? tr(`${fmtNumber(rows.length)} Treffer`, `${fmtNumber(rows.length)} matches`) : "",
              ]
                .filter(Boolean)
                .join(" · ") || tr("leer", "empty")
            : ""}
        </span>
        {follow ? (
          <span class="mp-files-foot-follow" title={tr("Folgt dem aktiven Ordner", "Following the active folder")}>
            <LocateFixed size={11} /> {tr("folgt", "following")}
          </span>
        ) : null}
        {list.loading ? <Spinner size={11} /> : null}
      </div>
      {dropDir ? (
        <div class="mp-files-drophint">
          <Upload size={14} /> {tr(`Ablegen zum Hochladen nach ${abbreviateHome(dropDir, homeDir)}`, `Drop to upload into ${abbreviateHome(dropDir, homeDir)}`)}
        </div>
      ) : null}
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const input = e.currentTarget;
          const files = [...(input.files ?? [])];
          input.value = "";
          if (files.length > 0) uploads.start(files, uploadDir.current);
        }}
      />
    </div>
  );
}

interface RowProps {
  row: Row;
  tree: boolean;
  selected: boolean;
  dropping: boolean;
  onSelect: () => void;
  onToggle: () => void;
  onOpen: (mode: FileMode) => void;
  onFileClick: (mode: FileMode) => void;
  onMenu: (e: MouseEvent) => void;
  onRetry: () => void;
  modeFromEvent: (e: MouseEvent) => FileMode;
}

function FileRow({ row, tree, selected, dropping, onSelect, onToggle, onOpen, onFileClick, onMenu, onRetry, modeFromEvent }: RowProps) {
  const { entry, depth, expanded, child } = row;
  const dir = isDirEntry(entry);
  const Icon = entryIcon(entry, expanded);
  const indent = tree ? depth * 14 : 0;
  return (
    <>
      <div
        class={`mp-files-row ${selected ? "is-selected" : ""} ${dropping ? "is-dropping" : ""} ${dir ? "is-dir" : ""} ${entry.name.startsWith(".") ? "is-hidden" : ""}`}
        role="row"
        aria-selected={selected}
        aria-expanded={tree && dir ? expanded : undefined}
        data-path={entry.path}
        data-drop-dir={dir ? entry.path : undefined}
        draggable
        onDragStart={(e) => {
          e.dataTransfer?.setData("text/plain", entry.path);
        }}
        onClick={(e) => {
          onSelect();
          if (!dir) onFileClick(modeFromEvent(e));
        }}
        onDblClick={() => {
          if (dir) onOpen("view");
        }}
        onContextMenu={(e) => {
          e.stopPropagation();
          onMenu(e);
        }}
        title={entry.type === "symlink" ? `${entry.path} → ${entry.link_type ?? tr("ungültiger Link", "broken link")}` : entry.path}
      >
        <span class="mp-files-col-name mp-files-name" style={{ paddingLeft: `${indent}px` }}>
          {tree ? (
            dir ? (
              <button
                type="button"
                class="mp-files-twisty"
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                aria-label={expanded ? tr("Einklappen", "Collapse") : tr("Aufklappen", "Expand")}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggle();
                }}
                onDblClick={(e) => e.stopPropagation()}
              >
                {child?.loading ? <Spinner size={10} /> : expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </button>
            ) : (
              <span class="mp-files-twisty" />
            )
          ) : null}
          <Icon size={15} class={`mp-files-icon ${dir ? "is-dir" : ""}`} />
          <span class="truncate mp-files-label">{entry.name}</span>
          {entry.type === "symlink" ? <span class="mp-files-link faint">↗</span> : null}
        </span>
        <span class="mp-files-col-git">
          {entry.git ? (
            <span class={`mp-files-git is-${GIT_CLASS[entry.git]}`} title={GIT_LABEL[entry.git]()}>
              {entry.git}
            </span>
          ) : null}
        </span>
        <span class="mp-files-col-size num muted">{dir ? "" : fmtBytes(entry.size)}</span>
        <span class="mp-files-col-mtime muted" title={fmtDateTime(entry.mtime, { dateStyle: "full", timeStyle: "medium" })}>
          {Date.now() - entry.mtime < 7 * 86_400_000 ? fmtRelative(entry.mtime) : fmtDateTime(entry.mtime, { dateStyle: "medium" })}
        </span>
      </div>
      {tree && expanded && child?.error ? (
        <div class="mp-files-row is-note" style={{ paddingLeft: `${indent + 34}px` }}>
          <span class="mp-files-error truncate">{child.error}</span>
          <button type="button" class="mp-link" onClick={onRetry}>
            ↻
          </button>
        </div>
      ) : null}
      {tree && expanded && child?.entries && child.entries.length === 0 ? (
        <div class="mp-files-row is-note faint" style={{ paddingLeft: `${indent + 34}px` }}>
          {tr("leer", "empty")}
        </div>
      ) : null}
    </>
  );
}

function UploadList({ items, home, onCancel, onClear }: { items: UploadItem[]; home: string; onCancel: (id: string) => void; onClear: () => void }) {
  const finished = items.some((it) => it.state !== "queued" && it.state !== "running");
  return (
    <div class="mp-files-uploads">
      <div class="mp-files-uploads-head">
        <Upload size={12} />
        <span class="grow">{tr("Uploads", "Uploads")}</span>
        {finished ? (
          <button type="button" class="mp-link" onClick={onClear}>
            {tr("Erledigte entfernen", "Clear finished")}
          </button>
        ) : null}
      </div>
      {items.map((it) => {
        const fraction = it.total > 0 ? Math.min(1, it.loaded / it.total) : it.state === "done" ? 1 : 0;
        const label: Record<UploadItem["state"], string> = {
          queued: tr("wartet", "queued"),
          running: `${Math.round(fraction * 100)} %`,
          done: tr("fertig", "done"),
          error: tr("Fehler", "error"),
          cancelled: tr("abgebrochen", "cancelled"),
          skipped: tr("übersprungen", "skipped"),
        };
        return (
          <div key={it.id} class={`mp-files-upload is-${it.state}`} title={it.error ?? abbreviateHome(it.target, home)}>
            <span class="mp-files-upload-icon">{it.state === "done" ? <Check size={12} /> : it.state === "running" ? <Spinner size={11} /> : <FolderTree size={12} />}</span>
            <span class="truncate grow">
              {it.name}
              <span class="faint"> → {abbreviateHome(it.dir, home)}</span>
            </span>
            <span class="mp-files-upload-state num">{it.state === "error" ? (it.error ?? label.error) : label[it.state]}</span>
            {it.state === "queued" || it.state === "running" ? <IconButton icon={X} size="sm" label={tr("Abbrechen", "Cancel")} onClick={() => onCancel(it.id)} /> : null}
            <span class="mp-files-upload-bar" style={{ width: `${fraction * 100}%` }} />
          </div>
        );
      })}
    </div>
  );
}
