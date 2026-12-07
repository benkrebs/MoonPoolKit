// File type detection (by name, extension and mime) and small path helpers for the file viewer/editor.
// Pure module (no DOM) – tested with node:test.

export type FileKind = "markdown" | "csv" | "code" | "text" | "html" | "svg" | "image" | "pdf" | "video" | "audio" | "binary";

export interface FileType {
  kind: FileKind;
  /** Lowercased extension without dot ("" when none). */
  ext: string;
  /** Text content (loaded as string; viewer/editor work on text). */
  text: boolean;
  /** Can be edited as text. */
  editable: boolean;
  /** Has a rendered view distinct from its source (Markdown, CSV grid, HTML, SVG). */
  rendered: boolean;
  /** CSV/TSV delimiter hint from the extension. */
  delimiter?: string;
}

/** Text larger than this opens read-only with a download offer (iOS parity: 5 MB). */
export const TEXT_VIEW_LIMIT = 5 * 1024 * 1024;
/** Gateway PUT limit. */
export const MAX_SAVE_BYTES = 20 * 1024 * 1024;

const MARKDOWN = new Set(["md", "markdown", "mdown", "mkd", "mkdn", "mdx", "mdwn"]);
const CSV = new Set(["csv", "tsv", "tab", "psv"]);
const HTML = new Set(["html", "htm", "xhtml"]);
const IMAGES = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "apng", "heic", "heif", "tif", "tiff"]);
const VIDEOS = new Set(["mp4", "mov", "m4v", "webm", "mkv", "avi", "3gp", "ogv"]);
const AUDIO = new Set(["mp3", "m4a", "aac", "wav", "flac", "ogg", "oga", "opus", "aiff", "aif", "caf", "weba"]);
const TEXT = new Set(["txt", "text", "log", "rst", "adoc", "asciidoc", "org", "out", "lock", "nfo", "srt", "vtt", "license", "readme"]);
const CODE = new Set([
  "swift", "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "json", "jsonc", "jsonl", "ndjson", "json5", "py", "pyi", "rb",
  "go", "rs", "c", "h", "cc", "cpp", "cxx", "hpp", "hh", "m", "mm", "java", "kt", "kts", "scala", "cs", "fs", "php", "pl", "lua",
  "r", "dart", "ex", "exs", "erl", "hs", "clj", "zig", "nim", "vue", "svelte", "astro", "sh", "bash", "zsh", "fish", "ps1",
  "css", "scss", "sass", "less", "xml", "plist", "xib", "storyboard", "entitlements", "yml", "yaml", "toml", "ini", "cfg", "conf",
  "sql", "graphql", "gql", "proto", "diff", "patch", "mk", "cmake", "dockerfile", "tf", "hcl", "gradle", "groovy", "tex",
  "env", "properties", "nix", "pbxproj", "xcconfig", "strings", "gitignore", "editorconfig", "vim", "el", "jl", "sol",
]);
/** Whole file names that are code/config without an informative extension. */
const NAMED_CODE = new Set([
  "makefile", "gnumakefile", "dockerfile", "containerfile", "gemfile", "rakefile", "podfile", "brewfile", "vagrantfile",
  "justfile", "procfile", "cmakelists.txt", "package.swift", ".bashrc", ".zshrc", ".profile", ".bash_profile", ".zprofile",
  ".gitignore", ".gitattributes", ".dockerignore", ".npmrc", ".editorconfig", ".gitconfig", ".env", ".prettierrc", ".eslintrc",
]);

export function basename(path: string): string {
  const p = path.replace(/\/+$/, "");
  const i = p.lastIndexOf("/");
  return i < 0 ? p : p.slice(i + 1);
}

/** Parent folder ("/" for top-level files, "." for bare names). */
export function dirname(path: string): string {
  const p = path.replace(/\/+$/, "");
  const i = p.lastIndexOf("/");
  if (i < 0) return ".";
  if (i === 0) return "/";
  return p.slice(0, i);
}

export function extname(path: string): string {
  const name = basename(path).toLowerCase();
  const i = name.lastIndexOf(".");
  return i <= 0 ? "" : name.slice(i + 1);
}

/** Joins and normalises (`.`/`..`) path segments; keeps a leading `/` or `~`. */
export function joinPath(base: string, rel: string): string {
  if (rel.startsWith("/") || rel.startsWith("~")) return normalizePath(rel);
  return normalizePath(`${base.replace(/\/+$/, "")}/${rel}`);
}

export function normalizePath(path: string): string {
  const absolute = path.startsWith("/");
  const out: string[] = [];
  for (const seg of path.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length > 0 && out[out.length - 1] !== ".." && !(out.length === 1 && out[0]!.startsWith("~"))) out.pop();
      else if (!absolute) out.push("..");
      continue;
    }
    out.push(seg);
  }
  return (absolute ? "/" : "") + out.join("/");
}

/** `scheme:` or protocol-relative `//host` – everything that is not a local file reference. */
export function isExternalHref(href: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//");
}

/**
 * Resolves a relative link/image reference of a document in `baseDir` to a gateway path. Returns null for external
 * URLs and pure anchors. `fragment` is the part after `#` (without it); `line` is parsed from `#L12` / `#L12-L20`.
 */
export function resolveLocalHref(baseDir: string, href: string): { path: string; fragment: string; line?: number } | null {
  if (!href || href.startsWith("#") || isExternalHref(href)) return null;
  const hash = href.indexOf("#");
  const rawPath = (hash < 0 ? href : href.slice(0, hash)).split("?")[0] ?? "";
  const fragment = hash < 0 ? "" : href.slice(hash + 1);
  if (rawPath === "") return null;
  let decoded = rawPath;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    // keep as written
  }
  const line = lineFromFragment(fragment);
  return { path: joinPath(baseDir, decoded), fragment, ...(line ? { line } : {}) };
}

/** `L12`, `L12-L20`, `L12C3` → 12. */
export function lineFromFragment(fragment: string): number | undefined {
  const m = /^L(\d+)/.exec(fragment);
  return m ? Number(m[1]) : undefined;
}

/** GitHub-style heading slug; `used` makes it unique within a document (`intro`, `intro-1`, …). */
export function slugify(text: string, used?: Map<string, number>): string {
  let slug = text
    .trim()
    .toLowerCase()
    .replace(/<[^>]*>/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
  if (slug === "") slug = "section";
  if (!used) return slug;
  const n = used.get(slug);
  if (n === undefined) {
    used.set(slug, 1);
    return slug;
  }
  used.set(slug, n + 1);
  const next = `${slug}-${n}`;
  used.set(next, 1);
  return next;
}

/** Heuristic for content without a known type: NUL bytes or many control characters in the first chunk. */
export function looksBinary(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 8192);
  if (n === 0) return false;
  let control = 0;
  for (let i = 0; i < n; i++) {
    const b = bytes[i]!;
    if (b === 0) return true;
    if (b < 7 || (b > 13 && b < 32 && b !== 27)) control++;
  }
  return control / n > 0.1;
}

/** Detects the file type from its name and (optional) mime type from `/api/fs/stat`. */
export function fileType(path: string, mime = ""): FileType {
  const name = basename(path).toLowerCase();
  const ext = extname(path);
  const m = mime.toLowerCase().split(";")[0]?.trim() ?? "";
  const make = (kind: FileKind, extra: Partial<FileType> = {}): FileType => {
    const text = kind === "markdown" || kind === "csv" || kind === "code" || kind === "text" || kind === "html" || kind === "svg";
    return { kind, ext, text, editable: text, rendered: kind === "markdown" || kind === "csv" || kind === "html" || kind === "svg", ...extra };
  };
  if (NAMED_CODE.has(name) || name.startsWith(".env")) return make("code");
  if (MARKDOWN.has(ext) || m === "text/markdown") return make("markdown");
  if (CSV.has(ext) || m === "text/csv" || m === "text/tab-separated-values") {
    const delimiter = ext === "tsv" || ext === "tab" || m === "text/tab-separated-values" ? "\t" : ext === "psv" ? "|" : undefined;
    return make("csv", delimiter ? { delimiter } : {});
  }
  if (ext === "svg" || m === "image/svg+xml") return make("svg");
  if (HTML.has(ext) || m === "text/html") return make("html");
  if (ext === "pdf" || m === "application/pdf") return make("pdf");
  if (IMAGES.has(ext) || m.startsWith("image/")) return make("image");
  if (VIDEOS.has(ext) || m.startsWith("video/")) return make("video");
  if (AUDIO.has(ext) || m.startsWith("audio/")) return make("audio");
  if (CODE.has(ext)) return make("code");
  if (TEXT.has(ext)) return make("text");
  if (m === "application/json" || m === "application/xml" || m.endsWith("+json") || m.endsWith("+xml") || m === "application/javascript") return make("code");
  if (m.startsWith("text/")) return make(ext === "" ? "text" : "code");
  // Dotfiles without extension are usually config.
  if (ext === "" && name.startsWith(".")) return make("code");
  return make("binary");
}

/** Short human label of a kind (German/English pairs are applied by the caller). */
export const KIND_LABELS: Record<FileKind, [string, string]> = {
  markdown: ["Markdown", "Markdown"],
  csv: ["Tabelle", "Table"],
  code: ["Code", "Code"],
  text: ["Text", "Text"],
  html: ["HTML", "HTML"],
  svg: ["SVG", "SVG"],
  image: ["Bild", "Image"],
  pdf: ["PDF", "PDF"],
  video: ["Video", "Video"],
  audio: ["Audio", "Audio"],
  binary: ["Binärdatei", "Binary"],
};

/** Dominant line ending of a text (CRLF only when no lone LF occurs). */
export function textLineEnding(text: string): "\n" | "\r\n" {
  const crlf = text.indexOf("\r\n");
  if (crlf < 0) return "\n";
  // Any LF not preceded by CR → mixed; keep LF semantics.
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) if (text[i - 1] !== "\r") return "\n";
  return "\r\n";
}
