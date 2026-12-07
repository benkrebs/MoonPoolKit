// GitHub UI pieces shared by the Issues and Board panels: pills, avatars, problem states, sanitized Markdown,
// the Markdown editor with image uploads, label/assignee pickers and the issue editor dialog.

import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";
import { marked } from "marked";
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  AlertTriangle,
  Bold,
  Check,
  CircleCheck,
  CircleDashed,
  CircleDot,
  Code,
  Eye,
  FolderX,
  GitPullRequest,
  ImagePlus,
  Italic,
  KeyRound,
  Link as LinkIcon,
  List,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Terminal,
  TextQuote,
  Users,
  X,
} from "lucide-preact";
import { tr } from "../../i18n.ts";
import {
  avatarUrl,
  imageSrc,
  issueNumberFromUrl,
  LABEL_PALETTE,
  labelPillStyle,
  parseHex,
  prefersDarkText,
  statusHex,
  type GHLabel,
  type GHStatusOption,
  type GHUser,
} from "../../lib/github-model.ts";
import { Button, EmptyState, IconButton, Input, Spinner } from "../../ui/controls.tsx";
import { DialogFrame, openDialog, toast } from "../../ui/overlay.tsx";
import { addLabelToMeta, ghCreateLabel, ghErrorMessage, ghUpload, problemKind, repoMeta } from "./api.ts";
import { baseName } from "./common.tsx";
import "./shared.css";

hljs.configure({ ignoreUnescapedHTML: true });

// ---- small pieces ---------------------------------------------------------------------------

export function LabelPill({ label, onRemove, onClick, solid }: { label: GHLabel; onRemove?: () => void; onClick?: () => void; solid?: boolean }) {
  const style: JSX.CSSProperties = solid
    ? { background: `#${parseHex(label.color) ? label.color : "8b949e"}`, borderColor: "transparent", color: prefersDarkText(label.color) ? "#0b1020" : "#fff" }
    : labelPillStyle(label.color);
  const El = onClick ? "button" : "span";
  return (
    <El type={onClick ? "button" : undefined} class={`mp-issues-label ${onClick ? "is-clickable" : ""}`} style={style} title={label.description ?? label.name} onClick={onClick}>
      <span class="mp-issues-label__name">{label.name}</span>
      {onRemove ? (
        <span
          role="button"
          tabIndex={0}
          class="mp-issues-label__x"
          aria-label={tr("Entfernen", "Remove")}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        >
          <X size={10} />
        </span>
      ) : null}
    </El>
  );
}

export function StatusPill({ option }: { option: GHStatusOption }) {
  const color = `#${statusHex(option.color)}`;
  return (
    <span class="mp-issues-status" style={{ color, background: `color-mix(in srgb, ${color} 15%, transparent)` }} title={tr(`Status: ${option.name}`, `Status: ${option.name}`)}>
      <span class="mp-issues-status__dot" style={{ background: color }} />
      {option.name}
    </span>
  );
}

export function Avatar({ login, size = 18, users }: { login: string; size?: number; users?: GHUser[] }) {
  const [failed, setFailed] = useState(false);
  const src = users?.find((u) => u.login === login)?.avatar_url || avatarUrl(login, size * 2);
  return (
    <span class="mp-issues-avatar" style={{ width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.48)}px` }} title={login}>
      {failed ? login.slice(0, 1).toUpperCase() : <img src={src} alt="" loading="lazy" referrerpolicy="no-referrer" onError={() => setFailed(true)} />}
    </span>
  );
}

export function AvatarStack({ logins, users, size = 18, max = 3 }: { logins: string[]; users?: GHUser[]; size?: number; max?: number }) {
  if (logins.length === 0) return null;
  return (
    <span class="mp-issues-avatars" title={logins.join(", ")}>
      {logins.slice(0, max).map((l) => (
        <Avatar key={l} login={l} users={users} size={size} />
      ))}
      {logins.length > max ? <span class="mp-issues-avatars__more">+{logins.length - max}</span> : null}
    </span>
  );
}

export const OPEN_COLOR = "#3fb950";
export const CLOSED_COLOR = "#ab7df8";

export function IssueStateIcon({ state, type = "Issue", size = 15 }: { state?: string; type?: string; size?: number }) {
  if (type === "PullRequest") return <GitPullRequest size={size} style={{ color: state === "open" ? OPEN_COLOR : state === "merged" || state === "closed" ? CLOSED_COLOR : "var(--muted)" }} />;
  if (type === "DraftIssue") return <CircleDashed size={size} style={{ color: "var(--muted)" }} />;
  return state === "closed" ? <CircleCheck size={size} style={{ color: CLOSED_COLOR }} /> : <CircleDot size={size} style={{ color: OPEN_COLOR }} />;
}

export function NewBadge() {
  return <span class="mp-issues-new">{tr("NEU", "NEW")}</span>;
}

export async function copyText(text: string, what = tr("Link kopiert", "Link copied")): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(what, "success");
  } catch {
    toast(tr("Kopieren nicht möglich", "Copy failed"), "error");
  }
}

// ---- problem states -------------------------------------------------------------------------

/** Full-panel state for errors of `/api/gh/repo` (no GitHub remote, gh missing, not signed in, …). */
export function GHProblem({ error, dir, onRetry }: { error: unknown; dir: string | null; onRetry: () => void }) {
  const kind = problemKind(error);
  const detail = error instanceof Error ? error.message : String(error);
  const retry = (
    <Button icon={RefreshCw} onClick={onRetry}>
      {tr("Erneut versuchen", "Try again")}
    </Button>
  );
  switch (kind) {
    case "no_repo":
      return (
        <EmptyState icon={FolderX} title={tr("Kein GitHub-Repo", "No GitHub repository")} action={retry}>
          {tr(
            `„${dir ? baseName(dir) : "?"}“ hat keinen GitHub-Remote (origin oder ein anderer github.com-Remote). Wähle oben einen Ordner in einem GitHub-Repository.`,
            `"${dir ? baseName(dir) : "?"}" has no GitHub remote (origin or another github.com remote). Pick a folder inside a GitHub repository above.`,
          )}
        </EmptyState>
      );
    case "gh_missing":
      return (
        <EmptyState icon={Terminal} title={tr("GitHub-CLI fehlt", "GitHub CLI missing")} action={retry}>
          {tr("Auf dem Rechner ist „gh“ nicht installiert. Installiere es (z. B. „brew install gh“) und melde dich mit „gh auth login“ an.", "\"gh\" is not installed on the host. Install it (e.g. \"brew install gh\") and sign in with \"gh auth login\".")}
        </EmptyState>
      );
    case "auth":
      return (
        <EmptyState icon={KeyRound} title={tr("Nicht bei GitHub angemeldet", "Not signed in to GitHub")} action={retry}>
          <p>{tr("Melde dich auf dem Rechner mit „gh auth login“ an (Scopes repo und project).", "Sign in on the host with \"gh auth login\" (scopes repo and project).")}</p>
          <p class="mp-issues-problem__detail">{detail}</p>
        </EmptyState>
      );
    case "outdated":
      return (
        <EmptyState icon={AlertTriangle} title={tr("Gateway zu alt", "Gateway too old")} action={retry}>
          {tr("Dieser Gateway kennt die GitHub-Funktionen noch nicht. Aktualisiere MoonPool auf dem Rechner.", "This gateway does not know the GitHub features yet. Update MoonPool on the host.")}
        </EmptyState>
      );
    default:
      return (
        <EmptyState icon={AlertTriangle} title={tr("GitHub nicht erreichbar", "GitHub unavailable")} action={retry}>
          {detail}
        </EmptyState>
      );
  }
}

// ---- markdown -------------------------------------------------------------------------------

const MENTION_RE = /(^|[^\w/&#])(#(\d+)|@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38})))\b/g;

/** Links `#123` (issues of the repo) and `@login` in text nodes outside code and links. */
function linkReferences(root: DocumentFragment, repoUrl: string | undefined): void {
  if (!repoUrl) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const parent = n.parentElement;
    if (parent?.closest("a, code, pre")) continue;
    if (MENTION_RE.test(n.nodeValue ?? "")) nodes.push(n as Text);
    MENTION_RE.lastIndex = 0;
  }
  for (const node of nodes) {
    const text = node.nodeValue ?? "";
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const m of text.matchAll(MENTION_RE)) {
      const start = (m.index ?? 0) + (m[1]?.length ?? 0);
      frag.append(text.slice(last, start));
      const a = document.createElement("a");
      a.textContent = m[2] ?? "";
      a.href = m[3] ? `${repoUrl}/issues/${m[3]}` : `https://github.com/${m[4]}`;
      a.className = m[3] ? "mp-issues-md__ref" : "mp-issues-md__mention";
      frag.append(a);
      last = start + (m[2]?.length ?? 0);
    }
    frag.append(text.slice(last));
    node.replaceWith(frag);
  }
}

function renderMarkdown(text: string, repoUrl: string | undefined): DocumentFragment {
  let html: string;
  try {
    html = marked.parse(text, { gfm: true, breaks: true, async: false });
  } catch {
    html = `<pre>${text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</pre>`;
  }
  const frag = DOMPurify.sanitize(html, { RETURN_DOM_FRAGMENT: true }) ?? document.createDocumentFragment();
  for (const img of frag.querySelectorAll("img")) {
    const src = img.getAttribute("src");
    if (src) {
      img.setAttribute("data-orig", src);
      img.setAttribute("src", imageSrc(src));
    }
    img.setAttribute("loading", "lazy");
  }
  for (const a of frag.querySelectorAll("a[href]")) {
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noopener noreferrer");
  }
  linkReferences(frag, repoUrl);
  for (const a of frag.querySelectorAll("a.mp-issues-md__ref, a.mp-issues-md__mention")) {
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noopener noreferrer");
  }
  for (const code of frag.querySelectorAll<HTMLElement>("pre code")) {
    try {
      hljs.highlightElement(code);
    } catch {
      // unknown language: leave plain
    }
  }
  return frag;
}

export function openImage(src: string, alt = ""): void {
  void openDialog<void>(
    (close) => (
      <DialogFrame title={alt || tr("Bild", "Image")} onClose={() => close(undefined)}>
        <div class="mp-issues-lightbox">
          <img src={src} alt={alt} />
        </div>
        <div class="mp-issues-lightbox__links">
          <a class="mp-link" href={src} target="_blank" rel="noopener noreferrer">
            {tr("In neuem Tab öffnen", "Open in new tab")}
          </a>
        </div>
      </DialogFrame>
    ),
    { wide: true },
  );
}

/**
 * GitHub-flavored Markdown, sanitized with DOMPurify; repo images through the gateway proxy, `#123`/`@login`
 * linked, code highlighted. Clicking a link to an issue of the repo calls `onIssue`; images open a viewer.
 */
export function Markdown({ text, repoUrl, repoFullName, onIssue, class: cls }: { text: string; repoUrl?: string; repoFullName?: string; onIssue?: (n: number) => void; class?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.replaceChildren(renderMarkdown(text, repoUrl));
  }, [text, repoUrl]);
  const onClick = (e: MouseEvent): void => {
    const target = e.target as HTMLElement;
    const img = target.closest("img");
    if (img && !img.closest("a")) {
      e.preventDefault();
      openImage(img.getAttribute("src") ?? "", img.getAttribute("alt") ?? "");
      return;
    }
    const a = target.closest("a");
    if (a && onIssue && !e.metaKey && !e.ctrlKey) {
      const n = issueNumberFromUrl(a.getAttribute("href") ?? "", repoFullName);
      if (n !== null) {
        e.preventDefault();
        onIssue(n);
      }
    }
  };
  return <div ref={ref} class={`mp-issues-md ${cls ?? ""}`} onClick={onClick} />;
}

// ---- markdown editor ------------------------------------------------------------------------

const UPLOAD_LABEL = (): string => tr("Bild wird hochgeladen…", "Uploading image…");

function imageFiles(list: FileList | null | undefined): File[] {
  return [...(list ?? [])].filter((f) => f.type.startsWith("image/"));
}

export interface MarkdownEditorProps {
  value: string;
  onValue: (v: string) => void;
  /** Folder of the repo (upload target). */
  path: string;
  repoUrl?: string;
  repoFullName?: string;
  placeholder?: string;
  rows?: number;
  autoFocus?: boolean;
  /** Cmd/Ctrl+Enter. */
  onSubmit?: () => void;
  onUploadsChange?: (n: number) => void;
  disabled?: boolean;
}

/** Markdown textarea with write/preview tabs, formatting buttons and image paste/drop/attach (→ `/api/gh/upload`). */
export function MarkdownEditor({ value, onValue, path, repoUrl, repoFullName, placeholder, rows = 8, autoFocus, onSubmit, onUploadsChange, disabled }: MarkdownEditorProps) {
  const [tab, setTab] = useState<"write" | "preview">("write");
  const [uploads, setUploads] = useState(0);
  const [dragging, setDragging] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const latest = useRef(value);
  latest.current = value;
  /** Cursor after the last programmatic insert until the textarea selection catches up (next frame). */
  const pendingCursor = useRef<number | null>(null);

  useEffect(() => onUploadsChange?.(uploads), [uploads]);
  useEffect(() => {
    if (autoFocus) ta.current?.focus();
  }, []);

  const setText = (next: string, selStart?: number, selEnd?: number): void => {
    latest.current = next;
    onValue(next);
    if (selStart !== undefined) {
      pendingCursor.current = selStart;
      requestAnimationFrame(() => {
        pendingCursor.current = null;
        const el = ta.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(selStart, selEnd ?? selStart);
      });
    }
  };

  /** Inserts `snippet` on its own line at the cursor. */
  const insertBlock = (snippet: string): void => {
    const el = ta.current;
    const text = latest.current;
    const pending = pendingCursor.current;
    const start = pending ?? (el && tab === "write" ? el.selectionStart : text.length);
    const end = pending ?? (el && tab === "write" ? el.selectionEnd : text.length);
    const before = start > 0 ? text[start - 1] : "\n";
    const after = end < text.length ? text[end] : "\n";
    const insert = (before === "\n" ? "" : "\n") + snippet + (after === "\n" ? "" : "\n");
    setText(text.slice(0, start) + insert + text.slice(end), start + insert.length);
  };

  /** Wraps the selection (or a placeholder word) in `left`/`right`. */
  const wrap = (left: string, right = left, fallback = ""): void => {
    const el = ta.current;
    if (!el) return;
    const text = latest.current;
    const { selectionStart: s, selectionEnd: e } = el;
    const inner = text.slice(s, e) || fallback;
    setText(text.slice(0, s) + left + inner + right + text.slice(e), s + left.length, s + left.length + inner.length);
  };

  /** Prefixes every selected line. */
  const prefixLines = (prefix: string): void => {
    const el = ta.current;
    if (!el) return;
    const text = latest.current;
    const s = text.lastIndexOf("\n", el.selectionStart - 1) + 1;
    const e = el.selectionEnd;
    const block = text.slice(s, e) || "";
    const next = block
      .split("\n")
      .map((l) => prefix + l)
      .join("\n");
    setText(text.slice(0, s) + next + text.slice(e), s + next.length);
  };

  /** Swaps an upload placeholder for its Markdown (or removes it with its line break), keeping the caret. */
  const replacePlaceholder = (placeholder: string, replacement: string): void => {
    const text = latest.current;
    const at = text.indexOf(placeholder);
    if (at < 0) return;
    const cut = placeholder.length + (replacement === "" && text[at + placeholder.length] === "\n" ? 1 : 0);
    const next = text.slice(0, at) + replacement + text.slice(at + cut);
    const el = ta.current;
    const focused = !!el && document.activeElement === el;
    const caret = el?.selectionStart ?? next.length;
    setText(next, focused ? (caret > at ? Math.max(at, caret + replacement.length - cut) : caret) : undefined);
  };

  const uploadFiles = (files: File[]): void => {
    if (files.length === 0) return;
    for (const file of files) {
      const token = Math.random().toString(36).slice(2, 10);
      const placeholder = `![${UPLOAD_LABEL()}](upload-${token})`;
      insertBlock(placeholder);
      setUploads((n) => n + 1);
      const name = file.name && file.name !== "image.png" ? file.name : `Bild-${new Date().toTimeString().slice(0, 8).replace(/:/g, "")}.${(file.type.split("/")[1] ?? "png").replace("jpeg", "jpg")}`;
      ghUpload(path, file, name)
        .then((res) => replacePlaceholder(placeholder, res.markdown))
        .catch((err: unknown) => {
          replacePlaceholder(placeholder, "");
          toast(ghErrorMessage(err), "error");
        })
        .finally(() => setUploads((n) => n - 1));
    }
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key === "Enter") {
      e.preventDefault();
      onSubmit?.();
    } else if (mod && e.key.toLowerCase() === "b") {
      e.preventDefault();
      wrap("**", "**", tr("fett", "bold"));
    } else if (mod && e.key.toLowerCase() === "i") {
      e.preventDefault();
      wrap("_", "_", tr("kursiv", "italic"));
    } else if (mod && e.key.toLowerCase() === "k") {
      e.preventDefault();
      wrap("[", "](https://)", tr("Text", "text"));
    }
  };

  return (
    <div
      class={`mp-issues-editor ${dragging ? "is-dragging" : ""}`}
      onDragOver={(e) => {
        if (e.dataTransfer?.types.includes("Files")) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        const files = imageFiles(e.dataTransfer?.files);
        setDragging(false);
        if (files.length > 0) {
          e.preventDefault();
          setTab("write");
          uploadFiles(files);
        }
      }}
    >
      <div class="mp-issues-editor__bar">
        <div class="mp-issues-editor__tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "write"} class={tab === "write" ? "is-on" : ""} onClick={() => setTab("write")}>
            <Pencil size={12} /> {tr("Schreiben", "Write")}
          </button>
          <button type="button" role="tab" aria-selected={tab === "preview"} class={tab === "preview" ? "is-on" : ""} onClick={() => setTab("preview")}>
            <Eye size={12} /> {tr("Vorschau", "Preview")}
          </button>
        </div>
        <span class="mp-spacer" />
        {tab === "write" ? (
          <div class="mp-issues-editor__fmt">
            <IconButton size="sm" icon={Bold} label={tr("Fett (⌘B)", "Bold (⌘B)")} onClick={() => wrap("**", "**", tr("fett", "bold"))} />
            <IconButton size="sm" icon={Italic} label={tr("Kursiv (⌘I)", "Italic (⌘I)")} onClick={() => wrap("_", "_", tr("kursiv", "italic"))} />
            <IconButton size="sm" icon={Code} label={tr("Code", "Code")} onClick={() => wrap("`", "`", "code")} />
            <IconButton size="sm" icon={LinkIcon} label={tr("Link (⌘K)", "Link (⌘K)")} onClick={() => wrap("[", "](https://)", tr("Text", "text"))} />
            <IconButton size="sm" icon={List} label={tr("Liste", "List")} onClick={() => prefixLines("- ")} />
            <IconButton size="sm" icon={TextQuote} label={tr("Zitat", "Quote")} onClick={() => prefixLines("> ")} />
          </div>
        ) : null}
        <IconButton size="sm" icon={ImagePlus} label={tr("Bild anhängen", "Attach image")} disabled={disabled} onClick={() => fileInput.current?.click()} />
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            const input = e.currentTarget as HTMLInputElement;
            uploadFiles(imageFiles(input.files));
            input.value = "";
          }}
        />
      </div>
      {tab === "write" ? (
        <textarea
          ref={ta}
          class="mp-issues-editor__text"
          rows={rows}
          value={value}
          placeholder={placeholder ?? tr("Beschreibung (Markdown) – Bilder per Einfügen oder Ziehen", "Description (Markdown) – paste or drop images")}
          disabled={disabled}
          onInput={(e) => setText((e.currentTarget as HTMLTextAreaElement).value)}
          onKeyDown={onKeyDown}
          onPaste={(e) => {
            const files = imageFiles(e.clipboardData?.files);
            if (files.length === 0) return;
            const plain = e.clipboardData?.getData("text/plain")?.trim() ?? "";
            // Images win unless the clipboard also carries real text.
            if (plain && !/^https?:\/\/\S+$/.test(plain)) return;
            e.preventDefault();
            uploadFiles(files);
          }}
        />
      ) : (
        <div class="mp-issues-editor__preview" style={{ minHeight: `${rows * 1.5}em` }}>
          {value.trim() ? <Markdown text={value} repoUrl={repoUrl} repoFullName={repoFullName} /> : <p class="muted">{tr("Nichts zu zeigen.", "Nothing to preview.")}</p>}
        </div>
      )}
      <div class="mp-issues-editor__foot">
        {uploads > 0 ? (
          <span class="row">
            <Spinner size={12} /> {uploads === 1 ? UPLOAD_LABEL() : tr(`${uploads} Bilder werden hochgeladen…`, `Uploading ${uploads} images…`)}
          </span>
        ) : (
          <span class="faint">{tr("Markdown · Bilder einfügen, ziehen oder anhängen · ⌘↵ senden", "Markdown · paste, drop or attach images · ⌘↵ to send")}</span>
        )}
      </div>
    </div>
  );
}

// ---- pickers --------------------------------------------------------------------------------

function LabelPickerBody({ repo, path, initial, close }: { repo: string; path: string; initial: string[]; close: (v: string[] | undefined) => void }) {
  const labels = repoMeta.value[repo]?.labels ?? [];
  const [selected, setSelected] = useState(() => new Set(initial));
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [color, setColor] = useState(LABEL_PALETTE[Math.floor(Math.random() * LABEL_PALETTE.length)] ?? "1d76db");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const q = query.trim().toLowerCase();
  // Keep selected labels visible even when the repo list does not have them.
  const all = useMemo(() => {
    const known = new Set(labels.map((l) => l.name));
    return [...labels, ...initial.filter((n) => !known.has(n)).map((n): GHLabel => ({ name: n, color: "8b949e" }))];
  }, [labels, initial]);
  const shown = all.filter((l) => !q || l.name.toLowerCase().includes(q) || (l.description ?? "").toLowerCase().includes(q));
  const toggle = (n: string): void => {
    const next = new Set(selected);
    if (next.has(n)) next.delete(n);
    else next.add(n);
    setSelected(next);
  };
  const create = async (): Promise<void> => {
    const n = name.trim();
    if (!n || !parseHex(color)) return;
    setBusy(true);
    try {
      const label = await ghCreateLabel(path, { name: n, color: color.replace(/^#/, ""), ...(description.trim() ? { description: description.trim() } : {}) });
      addLabelToMeta(repo, label);
      setSelected(new Set([...selected, label.name]));
      setCreating(false);
      setName("");
      setDescription("");
    } catch (e) {
      toast(ghErrorMessage(e), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <DialogFrame
      title={tr("Labels", "Labels")}
      icon={Tag}
      onClose={() => close(undefined)}
      footer={
        <>
          <span class="muted mp-issues-picker__count">{tr(`${selected.size} ausgewählt`, `${selected.size} selected`)}</span>
          <Button variant="ghost" onClick={() => close(undefined)}>
            {tr("Abbrechen", "Cancel")}
          </Button>
          <Button variant="primary" icon={Check} onClick={() => close([...selected].sort())}>
            {tr("Übernehmen", "Apply")}
          </Button>
        </>
      }
    >
      <div class="mp-issues-picker">
        <Input icon={Search} value={query} onValue={setQuery} placeholder={tr("Labels filtern", "Filter labels")} autoFocus />
        <div class="mp-issues-picker__list">
          {shown.length === 0 ? <div class="muted mp-issues-picker__empty">{tr("Keine Labels", "No labels")}</div> : null}
          {shown.map((l) => (
            <button key={l.name} type="button" class={`mp-issues-picker__row ${selected.has(l.name) ? "is-on" : ""}`} onClick={() => toggle(l.name)}>
              <span class="mp-issues-picker__check">{selected.has(l.name) ? <Check size={13} /> : null}</span>
              <span class="mp-issues-picker__swatch" style={{ background: `#${parseHex(l.color) ? l.color : "8b949e"}` }} />
              <span class="mp-issues-picker__main">
                <span class="mp-issues-picker__name">{l.name}</span>
                {l.description ? <span class="mp-issues-picker__desc">{l.description}</span> : null}
              </span>
            </button>
          ))}
        </div>
        {creating ? (
          <div class="mp-issues-newlabel">
            <div class="row">
              <Input value={name} onValue={setName} placeholder={tr("Name des Labels", "Label name")} autoFocus />
              <LabelPill label={{ name: name.trim() || tr("Vorschau", "Preview"), color }} />
            </div>
            <div class="mp-issues-newlabel__palette">
              {LABEL_PALETTE.map((c) => (
                <button key={c} type="button" class={`mp-issues-newlabel__swatch ${c === color ? "is-on" : ""}`} style={{ background: `#${c}` }} aria-label={`#${c}`} onClick={() => setColor(c)} />
              ))}
              <Input class="mp-issues-newlabel__hex" value={color} onValue={(v) => setColor(v.replace(/^#/, "").slice(0, 6))} placeholder="hex" />
            </div>
            <Input value={description} onValue={setDescription} placeholder={tr("Beschreibung (optional)", "Description (optional)")} />
            <div class="row">
              <span class="grow" />
              <Button variant="ghost" size="sm" onClick={() => setCreating(false)}>
                {tr("Abbrechen", "Cancel")}
              </Button>
              <Button variant="primary" size="sm" icon={Plus} busy={busy} disabled={!name.trim() || !parseHex(color)} onClick={() => void create()}>
                {tr("Label anlegen", "Create label")}
              </Button>
            </div>
          </div>
        ) : (
          <Button
            variant="subtle"
            size="sm"
            icon={Plus}
            onClick={() => {
              setCreating(true);
              setName(query.trim());
            }}
          >
            {tr("Neues Label", "New label")}
          </Button>
        )}
      </div>
    </DialogFrame>
  );
}

/** Label multi-select (with "new label"); resolves with the chosen names or undefined. */
export function pickLabels(repo: string, path: string, initial: string[]): Promise<string[] | undefined> {
  return openDialog<string[]>((close) => <LabelPickerBody repo={repo} path={path} initial={initial} close={close} />);
}

function AssigneePickerBody({ repo, initial, close }: { repo: string; initial: string[]; close: (v: string[] | undefined) => void }) {
  const users = repoMeta.value[repo]?.users ?? [];
  const loaded = repoMeta.value[repo]?.loaded ?? false;
  const [selected, setSelected] = useState(() => new Set(initial));
  const [query, setQuery] = useState("");
  const all = useMemo(() => {
    const known = new Set(users.map((u) => u.login));
    return [...initial.filter((l) => !known.has(l)).map((login) => ({ login, name: null, avatar_url: "" })), ...users];
  }, [users, initial]);
  const q = query.trim().toLowerCase().replace(/^@/, "");
  const shown = all.filter((u) => !q || u.login.toLowerCase().includes(q) || (u.name ?? "").toLowerCase().includes(q));
  const toggle = (l: string): void => {
    const next = new Set(selected);
    if (next.has(l)) next.delete(l);
    else next.add(l);
    setSelected(next);
  };
  return (
    <DialogFrame
      title={tr("Zuständig", "Assignees")}
      icon={Users}
      onClose={() => close(undefined)}
      footer={
        <>
          <span class="muted mp-issues-picker__count">{tr(`${selected.size} ausgewählt`, `${selected.size} selected`)}</span>
          <Button variant="ghost" onClick={() => close(undefined)}>
            {tr("Abbrechen", "Cancel")}
          </Button>
          <Button variant="primary" icon={Check} onClick={() => close([...selected].sort())}>
            {tr("Übernehmen", "Apply")}
          </Button>
        </>
      }
    >
      <div class="mp-issues-picker">
        <Input icon={Search} value={query} onValue={setQuery} placeholder={tr("Personen filtern", "Filter people")} autoFocus />
        <div class="mp-issues-picker__list">
          {!loaded && users.length === 0 ? (
            <div class="mp-issues-picker__empty">
              <Spinner size={14} />
            </div>
          ) : null}
          {loaded && shown.length === 0 ? <div class="muted mp-issues-picker__empty">{tr("Niemand gefunden", "Nobody found")}</div> : null}
          {shown.map((u) => (
            <button key={u.login} type="button" class={`mp-issues-picker__row ${selected.has(u.login) ? "is-on" : ""}`} onClick={() => toggle(u.login)}>
              <span class="mp-issues-picker__check">{selected.has(u.login) ? <Check size={13} /> : null}</span>
              <Avatar login={u.login} users={users} size={22} />
              <span class="mp-issues-picker__main">
                <span class="mp-issues-picker__name">{u.login}</span>
                {u.name ? <span class="mp-issues-picker__desc">{u.name}</span> : null}
              </span>
            </button>
          ))}
        </div>
      </div>
    </DialogFrame>
  );
}

/** Assignee multi-select; resolves with the chosen logins or undefined. */
export function pickAssignees(repo: string, initial: string[]): Promise<string[] | undefined> {
  return openDialog<string[]>((close) => <AssigneePickerBody repo={repo} initial={initial} close={close} />);
}

// ---- issue editor ---------------------------------------------------------------------------

export interface IssueDraft {
  title: string;
  body: string;
  labels: string[];
  assignees: string[];
}

/** Unsent new-issue drafts per repo (survive closing the dialog by accident). */
const drafts = new Map<string, IssueDraft>();

function IssueEditorBody(props: {
  mode: "create" | "edit";
  repo: string;
  repoUrl?: string;
  path: string;
  initial: IssueDraft;
  heading?: ComponentChildren;
  onSave: (d: IssueDraft) => Promise<void>;
  close: (v: true | undefined) => void;
}) {
  const { mode, repo, path, onSave, close } = props;
  const draftKey = `${repo}`;
  const [d, setD] = useState<IssueDraft>(() => (mode === "create" ? (drafts.get(draftKey) ?? props.initial) : props.initial));
  const [uploads, setUploads] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const users = repoMeta.value[repo]?.users;
  const labels = repoMeta.value[repo]?.labels ?? [];
  const update = (change: Partial<IssueDraft>): void => {
    const next = { ...d, ...change };
    setD(next);
    if (mode === "create") drafts.set(draftKey, next);
  };
  const canSave = d.title.trim() !== "" && uploads === 0 && !busy;
  const save = async (): Promise<void> => {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({ ...d, title: d.title.trim() });
      if (mode === "create") drafts.delete(draftKey);
      close(true);
    } catch (e) {
      setError(ghErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <DialogFrame
      title={mode === "create" ? tr("Neues Issue", "New issue") : tr("Issue bearbeiten", "Edit issue")}
      icon={mode === "create" ? Plus : Pencil}
      onClose={() => close(undefined)}
      footer={
        <>
          {mode === "create" && (d.title || d.body) ? (
            <Button
              variant="ghost"
              onClick={() => {
                drafts.delete(draftKey);
                setD(props.initial);
              }}
            >
              {tr("Verwerfen", "Discard")}
            </Button>
          ) : null}
          <span class="grow" />
          <Button variant="ghost" onClick={() => close(undefined)}>
            {tr("Abbrechen", "Cancel")}
          </Button>
          <Button variant="primary" icon={Check} busy={busy} disabled={!canSave} onClick={() => void save()}>
            {mode === "create" ? tr("Issue anlegen", "Create issue") : tr("Speichern", "Save")}
          </Button>
        </>
      }
    >
      <div class="mp-issues-composer">
        {props.heading ? <div class="mp-issues-composer__heading">{props.heading}</div> : null}
        <input
          class="mp-issues-composer__title"
          value={d.title}
          placeholder={tr("Titel", "Title")}
          autoFocus
          onInput={(e) => update({ title: (e.currentTarget as HTMLInputElement).value })}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void save();
          }}
        />
        {mode === "create" ? (
          <div class="mp-issues-composer__meta">
            <div class="mp-issues-composer__metarow">
              <Button
                size="sm"
                variant="subtle"
                icon={Tag}
                onClick={async () => {
                  const next = await pickLabels(repo, path, d.labels);
                  if (next) update({ labels: next });
                }}
              >
                {tr("Labels", "Labels")}
              </Button>
              {d.labels.map((n) => (
                <LabelPill key={n} label={labels.find((l) => l.name === n) ?? { name: n, color: "8b949e" }} onRemove={() => update({ labels: d.labels.filter((x) => x !== n) })} />
              ))}
            </div>
            <div class="mp-issues-composer__metarow">
              <Button
                size="sm"
                variant="subtle"
                icon={Users}
                onClick={async () => {
                  const next = await pickAssignees(repo, d.assignees);
                  if (next) update({ assignees: next });
                }}
              >
                {tr("Zuständig", "Assignees")}
              </Button>
              {d.assignees.map((l) => (
                <span key={l} class="mp-issues-chip">
                  <Avatar login={l} users={users} size={16} />
                  {l}
                  <button type="button" class="mp-issues-chip__x" aria-label={tr("Entfernen", "Remove")} onClick={() => update({ assignees: d.assignees.filter((x) => x !== l) })}>
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          </div>
        ) : null}
        <MarkdownEditor value={d.body} onValue={(body) => update({ body })} path={path} repoUrl={props.repoUrl} repoFullName={repo} rows={14} onSubmit={() => void save()} onUploadsChange={setUploads} />
        {error ? <div class="mp-issues-composer__error">{error}</div> : null}
      </div>
    </DialogFrame>
  );
}

/** Issue editor dialog (create with labels/assignees, or edit title/body). `onSave` runs inside; errors stay in the dialog. */
export function openIssueEditor(opts: {
  mode: "create" | "edit";
  repo: string;
  repoUrl?: string;
  path: string;
  initial?: Partial<IssueDraft>;
  heading?: ComponentChildren;
  onSave: (d: IssueDraft) => Promise<void>;
}): Promise<boolean> {
  const initial: IssueDraft = { title: "", body: "", labels: [], assignees: [], ...opts.initial };
  return openDialog<true>((close) => <IssueEditorBody mode={opts.mode} repo={opts.repo} repoUrl={opts.repoUrl} path={opts.path} initial={initial} heading={opts.heading} onSave={opts.onSave} close={close} />, {
    wide: true,
  }).then((v) => v === true);
}
