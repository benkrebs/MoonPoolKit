// Pure helpers for the file browser panel: POSIX path math, breadcrumbs, sorting, filtering, type-to-select.
// No DOM, no JSX – runnable under `node --test`.

export interface PathEntry {
  name: string;
  path: string;
  type: "file" | "dir" | "symlink" | "other";
  size: number;
  mtime: number;
  git: "M" | "A" | "D" | "R" | "?" | "U" | null;
  /** Symlinks: type of the target (null when dangling). */
  link_type?: "dir" | "file" | "other" | null;
}

/** Folders and symlinks pointing at folders. */
export function isDirEntry(e: Pick<PathEntry, "type" | "link_type">): boolean {
  return e.type === "dir" || (e.type === "symlink" && e.link_type === "dir");
}

export type SortKey = "name" | "size" | "mtime";
export type SortDir = "asc" | "desc";

/** Removes duplicate and trailing slashes ("/a//b/" → "/a/b"); keeps "/" and "~". */
export function normalizePath(p: string): string {
  const trimmed = p.trim();
  if (trimmed === "") return "";
  const collapsed = trimmed.replace(/\/{2,}/g, "/");
  return collapsed.length > 1 ? collapsed.replace(/\/+$/, "") : collapsed;
}

export function joinPath(dir: string, name: string): string {
  const d = normalizePath(dir);
  const n = name.replace(/^\/+/, "");
  if (d === "" || d === "/") return `/${n}`;
  return `${d}/${n}`;
}

/** Parent folder; null for "/" (and for "~" which the gateway resolves itself). */
export function parentPath(p: string): string | null {
  const n = normalizePath(p);
  if (n === "/" || n === "" || n === "~") return null;
  const i = n.lastIndexOf("/");
  if (i < 0) return null;
  if (i === 0) return "/";
  return n.slice(0, i);
}

export function baseName(p: string): string {
  const n = normalizePath(p);
  if (n === "/") return "/";
  const i = n.lastIndexOf("/");
  return i < 0 ? n : n.slice(i + 1);
}

/** Expands a leading "~" with the gateway home (for display/comparison; the gateway also accepts "~"). */
export function expandHome(p: string, home: string): string {
  const n = normalizePath(p);
  if (!home || home === "~") return n;
  if (n === "~") return normalizePath(home);
  if (n.startsWith("~/")) return joinPath(home, n.slice(2));
  return n;
}

/** Abbreviates the home prefix as "~". */
export function abbreviateHome(p: string, home: string): string {
  const n = normalizePath(p);
  const h = normalizePath(home);
  if (!h || h === "~" || h === "/") return n;
  if (n === h) return "~";
  if (n.startsWith(`${h}/`)) return `~${n.slice(h.length)}`;
  return n;
}

export interface Crumb {
  label: string;
  path: string;
}

/** Breadcrumbs of an absolute path; the home folder collapses into a single "~" crumb. */
export function crumbs(p: string, home: string): Crumb[] {
  const n = normalizePath(p);
  const h = normalizePath(home);
  const out: Crumb[] = [];
  let rest: string;
  let base: string;
  if (h && h !== "/" && h !== "~" && (n === h || n.startsWith(`${h}/`))) {
    out.push({ label: "~", path: h });
    base = h;
    rest = n.slice(h.length);
  } else {
    out.push({ label: "/", path: "/" });
    base = "";
    rest = n;
  }
  for (const part of rest.split("/").filter(Boolean)) {
    base = `${base}/${part}`;
    out.push({ label: part, path: base });
  }
  return out;
}

/** Is `child` inside `dir` (or equal)? */
export function isInside(dir: string, child: string): boolean {
  const d = normalizePath(dir);
  const c = normalizePath(child);
  if (d === "/") return c.startsWith("/");
  return c === d || c.startsWith(`${d}/`);
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Folders first (always), then by key; ties by name. */
export function sortEntries<T extends PathEntry>(entries: readonly T[], key: SortKey, dir: SortDir): T[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...entries].sort((a, b) => {
    const aDir = isDirEntry(a);
    if (aDir !== isDirEntry(b)) return aDir ? -1 : 1;
    let c = 0;
    if (key === "size") c = aDir ? 0 : a.size - b.size;
    else if (key === "mtime") c = a.mtime - b.mtime;
    if (c === 0) c = collator.compare(a.name, b.name);
    return c * sign;
  });
}

/** Case-insensitive substring match; whitespace-separated terms must all match. */
export function matchesFilter(name: string, filter: string): boolean {
  const terms = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const n = name.toLowerCase();
  return terms.every((t) => n.includes(t));
}

/**
 * Type-to-select: index of the first name starting with `prefix` (case-insensitive), searching from `from`
 * (inclusive) and wrapping around; -1 when none matches.
 */
export function typeaheadIndex(names: readonly string[], prefix: string, from: number): number {
  if (!prefix || names.length === 0) return -1;
  const p = prefix.toLowerCase();
  const start = ((from % names.length) + names.length) % names.length;
  for (let k = 0; k < names.length; k++) {
    const i = (start + k) % names.length;
    if (names[i]?.toLowerCase().startsWith(p)) return i;
  }
  return -1;
}

/** File names the gateway can write as a direct child: non-empty, no slash, not "." / "..", no NUL. */
export function validFileName(name: string): boolean {
  const n = name.trim();
  return n !== "" && n !== "." && n !== ".." && !n.includes("/") && !n.includes("\0");
}

export function extension(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}
