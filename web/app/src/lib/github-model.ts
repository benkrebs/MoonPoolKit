// GitHub data model for the Issues and Board panels: response types of `/api/gh/*`, the issue filter (server
// query + local refinement), Kanban columns, label/status colors and repo-image proxy links. Pure (no DOM).

export interface GHLabel {
  name: string;
  /** 6-digit hex without '#', may be empty. */
  color: string;
  description?: string | null;
}

export interface GHRepo {
  owner: string;
  name: string;
  full_name: string;
  url: string;
  default_branch: string;
  viewer_permission: string | null;
  viewer_login: string;
  has_issues: boolean;
  has_projects: boolean;
}

export type GHIssueState = "open" | "closed";

export interface GHIssue {
  id: string;
  number: number;
  title: string;
  state: GHIssueState;
  url: string;
  labels: GHLabel[];
  assignees: string[];
  author: string;
  comments: number;
  created_at: string;
  updated_at: string;
  images: string[];
}

export interface GHComment {
  id: string;
  author: string;
  body: string;
  created_at: string;
  url: string;
}

export interface GHIssueDetail extends Omit<GHIssue, "comments"> {
  body: string;
  comments: GHComment[];
}

export interface GHUser {
  login: string;
  name: string | null;
  avatar_url: string;
}

export interface GHProjectSummary {
  id: string;
  number: number;
  title: string;
  owner: string;
  url: string;
  closed: boolean;
  linked: boolean;
}

export interface GHStatusOption {
  id: string;
  name: string;
  /** Projects color enum: GRAY, BLUE, GREEN, YELLOW, ORANGE, RED, PINK, PURPLE. */
  color: string;
}

export interface GHStatusField {
  id: string;
  name: string;
  options: GHStatusOption[];
}

export type GHContentType = "Issue" | "PullRequest" | "DraftIssue";

export interface GHItemContent {
  type: GHContentType;
  id: string;
  number?: number;
  title: string;
  state?: string;
  url?: string;
  repo?: string;
  labels: GHLabel[];
  assignees: string[];
}

export interface GHProjectItem {
  id: string;
  status_option_id: string | null;
  content: GHItemContent;
}

export interface GHProject {
  id: string;
  number: number;
  title: string;
  url: string;
  status_field: GHStatusField | null;
  items: GHProjectItem[];
}

// ---- filter ---------------------------------------------------------------------------------

export type GHStateFilter = "open" | "closed" | "all";

export interface GHIssueFilter {
  state: GHStateFilter;
  /** All selected labels must be present (GitHub semantics of `labels=a,b`). */
  labels: string[];
  /** Assigned to the viewer (`assignee=@me`). */
  mine: boolean;
  q: string;
}

export const DEFAULT_FILTER: GHIssueFilter = { state: "open", labels: [], mine: false, q: "" };

export function isNarrowed(f: GHIssueFilter): boolean {
  return f.labels.length > 0 || f.mine || f.q.trim() !== "";
}

/** Query of `GET /api/gh/issues`. */
export function issueQuery(path: string, f: GHIssueFilter, limit = 100): Record<string, string> {
  const q: Record<string, string> = { path, state: f.state, limit: String(limit) };
  if (f.labels.length > 0) q.labels = [...f.labels].sort().join(",");
  if (f.mine) q.assignee = "@me";
  if (f.q.trim()) q.q = f.q.trim();
  return q;
}

function lower(s: string): string {
  return s.toLocaleLowerCase();
}

function matchesCommon(f: GHIssueFilter, labels: GHLabel[], assignees: string[], viewer: string | null | undefined): boolean {
  if (f.labels.length > 0) {
    const names = new Set(labels.map((l) => lower(l.name)));
    if (!f.labels.every((l) => names.has(lower(l)))) return false;
  }
  if (f.mine) {
    if (!viewer) return false;
    if (!assignees.some((a) => lower(a) === lower(viewer))) return false;
  }
  return true;
}

/** Every whitespace-separated token must hit the title, `#number`, a label or an assignee (`@login`). */
export function matchesText(query: string, title: string, num: number | undefined, labels: GHLabel[], assignees: string[]): boolean {
  const tokens = query.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const t = lower(title);
  return tokens.every((token) => {
    const tok = lower(token);
    if (num !== undefined) {
      const digits = tok.startsWith("#") ? tok.slice(1) : tok;
      if (digits !== "" && String(num) === digits) return true;
    }
    if (t.includes(tok)) return true;
    if (labels.some((l) => lower(l.name).includes(tok))) return true;
    const login = tok.startsWith("@") ? tok.slice(1) : tok;
    return login !== "" && assignees.some((a) => lower(a).includes(login));
  });
}

/** Local refinement of list results (the server already applied the full text, which also covers bodies). */
export function matchesIssue(f: GHIssueFilter, issue: GHIssue, viewer: string | null | undefined, includeQuery = false): boolean {
  if (f.state === "open" && issue.state !== "open") return false;
  if (f.state === "closed" && issue.state !== "closed") return false;
  if (!matchesCommon(f, issue.labels, issue.assignees, viewer)) return false;
  return !includeQuery || matchesText(f.q, issue.title, issue.number, issue.labels, issue.assignees);
}

/** Board cards: labels, mine, full text (status columns replace the state filter). */
export function matchesCard(f: GHIssueFilter, content: GHItemContent, viewer: string | null | undefined): boolean {
  return matchesCommon(f, content.labels, content.assignees, viewer) && matchesText(f.q, content.title, content.number, content.labels, content.assignees);
}

// ---- board ----------------------------------------------------------------------------------

export const NO_STATUS_ID = "__no_status__";

export interface GHBoardColumn {
  /** null = "no status". */
  option: GHStatusOption | null;
  id: string;
  items: GHProjectItem[];
  /** Items in this column before filtering. */
  total: number;
}

/**
 * One column per status option (field order). "No status" (no or unknown option) comes first when it has items or
 * the project has no status field. `include` filters cards only, so columns never vanish while filtering.
 */
export function boardColumns(project: GHProject, include: (item: GHProjectItem) => boolean = () => true): GHBoardColumn[] {
  const options = project.status_field?.options ?? [];
  const known = new Set(options.map((o) => o.id));
  const byOption = new Map<string, GHProjectItem[]>();
  const totals = new Map<string, number>();
  const none: GHProjectItem[] = [];
  let noneTotal = 0;
  for (const item of project.items) {
    const opt = item.status_option_id;
    if (opt && known.has(opt)) {
      totals.set(opt, (totals.get(opt) ?? 0) + 1);
      if (include(item)) {
        const list = byOption.get(opt) ?? [];
        list.push(item);
        byOption.set(opt, list);
      }
    } else {
      noneTotal++;
      if (include(item)) none.push(item);
    }
  }
  const columns: GHBoardColumn[] = [];
  if (noneTotal > 0 || !project.status_field) columns.push({ option: null, id: NO_STATUS_ID, items: none, total: noneTotal });
  for (const o of options) columns.push({ option: o, id: o.id, items: byOption.get(o.id) ?? [], total: totals.get(o.id) ?? 0 });
  return columns;
}

const SETTLED_WORDS = ["review", "done", "erledigt", "fertig", "abgeschlossen", "geschlossen", "closed", "complete", "testing", "qa", "deployed", "released", "shipped", "merged", "prüfung"];

export function isSettledName(name: string): boolean {
  const n = lower(name);
  return SETTLED_WORDS.some((w) => n.includes(w));
}

/** Status options from the first review/done-like option on (in field order). */
export function settledOptionIds(project: GHProject | null | undefined): Set<string> {
  const options = project?.status_field?.options ?? [];
  const first = options.findIndex((o) => isSettledName(o.name));
  return new Set(first < 0 ? [] : options.slice(first).map((o) => o.id));
}

/** Issue node id → status option (board column) of the issue in `project`. */
export function statusByIssue(project: GHProject | null | undefined): Map<string, GHStatusOption> {
  const out = new Map<string, GHStatusOption>();
  if (!project?.status_field) return out;
  const byId = new Map(project.status_field.options.map((o) => [o.id, o]));
  for (const item of project.items) {
    const opt = item.status_option_id ? byId.get(item.status_option_id) : undefined;
    if (opt) out.set(item.content.id, opt);
  }
  return out;
}

/** Board items that open in the Issues panel: issues of the panel's repository. */
export function isLocalIssue(content: GHItemContent, repoFullName: string | null | undefined): boolean {
  if (content.type !== "Issue" || content.number === undefined || !repoFullName) return false;
  return !content.repo || lower(content.repo) === lower(repoFullName);
}

// ---- colors ---------------------------------------------------------------------------------

export interface RGB {
  r: number;
  g: number;
  b: number;
}

export function parseHex(hex: string): RGB | null {
  let t = hex.trim().replace(/^#/, "");
  if (t.length === 3) t = [...t].map((c) => c + c).join("");
  if (!/^[0-9a-fA-F]{6}$/.test(t)) return null;
  const v = parseInt(t, 16);
  return { r: ((v >> 16) & 0xff) / 255, g: ((v >> 8) & 0xff) / 255, b: (v & 0xff) / 255 };
}

export function toHex(c: RGB): string {
  const h = (x: number): string => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, "0");
  return `${h(c.r)}${h(c.g)}${h(c.b)}`;
}

/** WCAG relative luminance. */
export function luminance(c: RGB): number {
  const lin = (x: number): number => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

const FALLBACK: RGB = { r: 0.55, g: 0.62, b: 0.72 };

export function baseColor(hex: string): RGB {
  return parseHex(hex) ?? FALLBACK;
}

/** Text on a solid label fill: dark on light colors. */
export function prefersDarkText(hex: string): boolean {
  return luminance(baseColor(hex)) > 0.4;
}

/** Text color on a translucent label pill over the dark UI: dark colors are lifted toward white. */
export function pillTextHex(hex: string): string {
  const c = baseColor(hex);
  const l = luminance(c);
  const target = 0.42;
  if (l >= target) return toHex(c);
  const t = Math.min(1, 0.25 + (target - l) * 1.2);
  return toHex({ r: c.r + (1 - c.r) * t, g: c.g + (1 - c.g) * t, b: c.b + (1 - c.b) * t });
}

/** Label pill colors: background (alpha), border and text. */
export function labelPillStyle(hex: string): { background: string; borderColor: string; color: string } {
  const c = baseColor(hex);
  const rgb = `${Math.round(c.r * 255)}, ${Math.round(c.g * 255)}, ${Math.round(c.b * 255)}`;
  return { background: `rgba(${rgb}, 0.18)`, borderColor: `rgba(${rgb}, 0.45)`, color: `#${pillTextHex(hex)}` };
}

/** Projects v2 option color enum → hex. */
export function statusHex(name: string | null | undefined): string {
  switch ((name ?? "").toUpperCase()) {
    case "BLUE":
      return "4493f8";
    case "GREEN":
      return "3fb950";
    case "YELLOW":
      return "d29922";
    case "ORANGE":
      return "db6d28";
    case "RED":
      return "f85149";
    case "PINK":
      return "db61a2";
    case "PURPLE":
      return "ab7df8";
    default:
      return "9198a1";
  }
}

/** GitHub's suggestions for new labels. */
export const LABEL_PALETTE = [
  "b60205", "d93f0b", "fbca04", "0e8a16", "006b75", "1d76db", "0052cc", "5319e7",
  "e99695", "f9d0c4", "fef2c0", "c2e0c6", "bfdadc", "c5def5", "bfd4f2", "d4c5f9",
];

// ---- repo images ----------------------------------------------------------------------------

/**
 * Images stored in a repository (uploads land in the `moonpool-assets` branch) need the host's `gh` login:
 * `github.com/<o>/<r>/blob/<ref>/<path>?raw=true`, `github.com/<o>/<r>/raw/<ref>/<path>`, `raw.githubusercontent.com/…`.
 */
export function isRepoAsset(text: string): boolean {
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return false;
  }
  if (u.protocol !== "https:") return false;
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split("/").filter(Boolean);
  if (host === "raw.githubusercontent.com") return parts.length >= 4;
  if (host === "github.com" || host === "www.github.com") {
    if (parts.length < 5) return false;
    if (parts[2] === "raw") return true;
    return parts[2] === "blob" && u.searchParams.get("raw") === "true";
  }
  return false;
}

/** Loadable image URL: repo images via the gateway proxy (`/api/gh/asset`), others unchanged. */
export function imageSrc(url: string): string {
  return isRepoAsset(url) ? `/api/gh/asset?url=${encodeURIComponent(url)}` : url;
}

/** Issue number when `href` points at an issue of `repoFullName` on github.com, else null. */
export function issueNumberFromUrl(href: string, repoFullName: string | null | undefined): number | null {
  if (!repoFullName) return null;
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  if (u.hostname.toLowerCase() !== "github.com" && u.hostname.toLowerCase() !== "www.github.com") return null;
  const m = /^\/([^/]+)\/([^/]+)\/issues\/(\d+)\/?$/.exec(u.pathname);
  if (!m || lower(`${m[1]}/${m[2]}`) !== lower(repoFullName)) return null;
  return Number(m[3]);
}

/** Avatar URL of a GitHub login (used when the assignee list has no avatar for it). */
export function avatarUrl(login: string, size = 40): string {
  return `https://github.com/${encodeURIComponent(login)}.png?size=${size}`;
}
