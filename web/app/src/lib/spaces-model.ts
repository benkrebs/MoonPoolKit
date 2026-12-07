// Pure model of the Spaces panel: tab grouping, filtering, sorting, token totals and the "Neu" match against the
// gateway's background scan. Mirrors the iOS HomeModel (HomeSorting / HomeInbox). Unit-tested with node:test.

import type { PaneInfo, PaneStats, TabInfo, Usage, WorkspaceInfo } from "../api/types.ts";

export type StatusFilter = "working" | "blocked" | "done" | "idle";
export type SortMode = "herdr" | "recent" | "activity" | "status" | "name" | "tokens";

export const STATUS_FILTERS: StatusFilter[] = ["working", "blocked", "done", "idle"];
export const SORT_MODES: SortMode[] = ["herdr", "recent", "activity", "status", "name", "tokens"];

/** One pane with where it lives (structurally the store's PaneEntry). */
export interface PaneRow {
  session: string;
  pane: PaneInfo;
  tab: TabInfo | undefined;
  workspace: WorkspaceInfo | undefined;
  stats: PaneStats | undefined;
}

export function rowKey(row: { session: string; pane: { pane_id: string } }): string {
  return `${row.session}|${row.pane.pane_id}`;
}

export function hasAgent(pane: PaneInfo): boolean {
  return typeof pane.agent === "string" && pane.agent.trim() !== "";
}

/** Agent status of a pane, null for plain shells. */
export function agentStatus(pane: PaneInfo): string | null {
  if (!hasAgent(pane)) return null;
  const s = pane.agent_status;
  return s === "working" || s === "blocked" || s === "done" || s === "idle" ? s : "unknown";
}

/** blocked → done → working → idle → unknown → no agent. */
export function urgency(status: string | null | undefined): number {
  switch (status) {
    case "blocked":
      return 0;
    case "done":
      return 1;
    case "working":
      return 2;
    case "idle":
      return 3;
    case "unknown":
      return 4;
    default:
      return 5;
  }
}

export function paneFolder(pane: PaneInfo): string | null {
  return (pane.foreground_cwd || pane.cwd || null) as string | null;
}

export function baseName(path: string | null | undefined): string {
  if (!path) return "";
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.split("/").pop() || path;
}

/** The pane's own title (terminal title, else folder name, else id). */
export function paneOwnTitle(pane: PaneInfo): string {
  const title = (pane.terminal_title_stripped || pane.terminal_title || "").trim();
  return title || baseName(paneFolder(pane)) || pane.pane_id;
}

export interface Totals {
  total: number;
  /** Only set when at least one pane reports a cost. */
  cost: number | null;
  /** Largest current context among the summed panes. */
  context: number | null;
  /** Panes with usage. */
  count: number;
}

export function emptyTotals(): Totals {
  return { total: 0, cost: null, context: null, count: 0 };
}

export function addUsage(t: Totals, u: Usage | null | undefined): Totals {
  if (!u) return t;
  const total = Number.isFinite(u.total) ? u.total : (u.input ?? 0) + (u.output ?? 0) + (u.cache_read ?? 0) + (u.cache_write ?? 0);
  return {
    total: t.total + total,
    cost: u.cost === null || u.cost === undefined ? t.cost : (t.cost ?? 0) + u.cost,
    context: u.context === null || u.context === undefined ? t.context : Math.max(t.context ?? 0, u.context),
    count: t.count + 1,
  };
}

export function sumTotals(rows: { stats: PaneStats | undefined }[]): Totals {
  let t = emptyTotals();
  for (const r of rows) t = addUsage(t, r.stats?.usage);
  return t;
}

export function lastActivity(rows: { stats: PaneStats | undefined }[]): number | null {
  let best: number | null = null;
  for (const r of rows) {
    const v = r.stats?.last_activity;
    if (typeof v === "number" && (best === null || v > best)) best = v;
  }
  return best;
}

export interface TabGroup {
  /** "session|tab_id" */
  id: string;
  session: string;
  sessionIndex: number;
  workspace: WorkspaceInfo | undefined;
  tab: TabInfo | undefined;
  panes: PaneRow[];
}

export function tabTitle(t: TabGroup): string {
  const label = t.tab?.label?.trim();
  if (label && !/^\d+$/.test(label)) return label;
  const first = t.panes[0];
  return first ? paneOwnTitle(first.pane) : `Tab ${t.tab?.number ?? ""}`.trim();
}

export function tabStatus(t: TabGroup): string | null {
  let best: string | null = null;
  for (const r of t.panes) {
    const s = agentStatus(r.pane);
    if (s === null || s === "unknown") continue;
    if (best === null || urgency(s) < urgency(best)) best = s;
  }
  return best;
}

export function isBusy(pane: PaneInfo): boolean {
  const s = agentStatus(pane);
  return s === "working" || s === "blocked";
}

/** Groups panes (herdr order) into tabs, keeping first-seen order. */
export function buildTabs(rows: PaneRow[], sessionOrder: string[]): TabGroup[] {
  const out: TabGroup[] = [];
  const index = new Map<string, TabGroup>();
  for (const row of rows) {
    const id = `${row.session}|${row.pane.tab_id}`;
    let group = index.get(id);
    if (!group) {
      const si = sessionOrder.indexOf(row.session);
      group = { id, session: row.session, sessionIndex: si < 0 ? sessionOrder.length : si, workspace: row.workspace, tab: row.tab, panes: [] };
      index.set(id, group);
      out.push(group);
    }
    group.panes.push(row);
  }
  return out;
}

export function matches(row: PaneRow, search: string, status: StatusFilter | null): boolean {
  if (status && agentStatus(row.pane) !== status) return false;
  const words = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = [
    paneOwnTitle(row.pane),
    row.pane.agent ?? "",
    paneFolder(row.pane) ?? "",
    row.pane.pane_id,
    row.tab?.label ?? "",
    row.workspace?.label ?? "",
    row.pane.name ?? "",
  ]
    .join(" ")
    .toLocaleLowerCase();
  return words.every((w) => hay.includes(w));
}

export interface TabMetrics {
  recent?: Map<string, number>;
  activity?: Map<string, number>;
  tokens?: Map<string, number>;
}

function num(v: number | undefined): number {
  return v ?? Number.NEGATIVE_INFINITY;
}

export function herdrCompare(a: TabGroup, b: TabGroup): number {
  return (
    a.sessionIndex - b.sessionIndex ||
    (a.workspace?.number ?? 0) - (b.workspace?.number ?? 0) ||
    (a.tab?.number ?? 0) - (b.tab?.number ?? 0)
  );
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Sorts tabs; ties (and `herdr`) fall back to session → workspace → tab number. Stable. */
export function sortTabs(tabs: TabGroup[], mode: SortMode, metrics: TabMetrics = {}): TabGroup[] {
  const indexed = tabs.map((t, i) => ({ t, i }));
  indexed.sort(({ t: a, i: ia }, { t: b, i: ib }) => {
    let c = 0;
    switch (mode) {
      case "recent":
        c = num(metrics.recent?.get(b.id)) - num(metrics.recent?.get(a.id));
        break;
      case "activity":
        c = num(metrics.activity?.get(b.id)) - num(metrics.activity?.get(a.id));
        break;
      case "status":
        c = urgency(tabStatus(a)) - urgency(tabStatus(b));
        break;
      case "name":
        c = collator.compare(tabTitle(a), tabTitle(b));
        break;
      case "tokens":
        c = (metrics.tokens?.get(b.id) ?? 0) - (metrics.tokens?.get(a.id) ?? 0);
        break;
      default:
        break;
    }
    if (Number.isNaN(c)) c = 0;
    return c || herdrCompare(a, b) || ia - ib;
  });
  return indexed.map((x) => x.t);
}

export function metricsFor(tabs: TabGroup[], mode: SortMode, recentOf: (key: string) => number | undefined): TabMetrics {
  const m: TabMetrics = {};
  if (mode === "recent") {
    m.recent = new Map();
    for (const t of tabs) {
      let best: number | undefined;
      for (const r of t.panes) {
        const v = recentOf(rowKey(r));
        if (v !== undefined && (best === undefined || v > best)) best = v;
      }
      if (best !== undefined) m.recent.set(t.id, best);
    }
  } else if (mode === "activity") {
    m.activity = new Map();
    for (const t of tabs) {
      const v = lastActivity(t.panes);
      if (v !== null) m.activity.set(t.id, v);
    }
  } else if (mode === "tokens") {
    m.tokens = new Map();
    for (const t of tabs) m.tokens.set(t.id, sumTotals(t.panes).total);
  }
  return m;
}

export interface WorkspaceGroup {
  /** "session|workspace_id" */
  id: string;
  session: string;
  workspace: WorkspaceInfo | undefined;
  tabs: TabGroup[];
}

/** Groups already sorted tabs by workspace; a group sits where its first (best) tab is. */
export function groupWorkspaces(sorted: TabGroup[]): WorkspaceGroup[] {
  const out: WorkspaceGroup[] = [];
  const index = new Map<string, WorkspaceGroup>();
  for (const t of sorted) {
    const id = `${t.session}|${t.workspace?.workspace_id ?? t.panes[0]?.pane.workspace_id ?? "?"}`;
    let g = index.get(id);
    if (!g) {
      g = { id, session: t.session, workspace: t.workspace, tabs: [] };
      index.set(id, g);
      out.push(g);
    }
    g.tabs.push(t);
  }
  return out;
}

export function statusCounts(rows: PaneRow[]): Record<StatusFilter, number> {
  const c: Record<StatusFilter, number> = { working: 0, blocked: 0, done: 0, idle: 0 };
  for (const r of rows) {
    const s = agentStatus(r.pane);
    if (s === "working" || s === "blocked" || s === "done" || s === "idle") c[s]++;
  }
  return c;
}

/** Structural subset of the store's `Notices`. */
export interface NoticeSource {
  github: { paths: string[]; new: unknown[] }[];
  feedback: { paths: string[]; new: unknown[] }[];
}

/** New issues and new feedback of the repositories/apps behind these working folders (each repo/app counted once). */
export function newCounts(notices: NoticeSource | null | undefined, paths: Set<string>): { issues: number; feedback: number } {
  const out = { issues: 0, feedback: 0 };
  if (!notices || paths.size === 0) return out;
  for (const g of notices.github) if (g.paths.some((p) => paths.has(p))) out.issues += g.new.length;
  for (const f of notices.feedback) if (f.paths.some((p) => paths.has(p))) out.feedback += f.new.length;
  return out;
}

export function newItems(notices: NoticeSource | null | undefined, paths: Set<string>): number {
  const c = newCounts(notices, paths);
  return c.issues + c.feedback;
}

export function tabPaths(t: TabGroup, home: string): Set<string> {
  return new Set(t.panes.map((r) => paneFolder(r.pane) ?? home));
}

/** Expands a leading "~" with the gateway's home folder (iOS FolderQuery.expand). */
export function expandHome(path: string, home: string): string {
  const p = path.trim();
  if (p === "~") return home;
  if (p.startsWith("~/")) return `${home.replace(/\/+$/, "")}/${p.slice(2)}`;
  return p;
}

/** Shortens the home prefix to "~". */
export function tildePath(path: string | null | undefined, home: string): string {
  if (!path) return "";
  const h = home.replace(/\/+$/, "");
  if (h && h !== "~" && (path === h || path.startsWith(`${h}/`))) return `~${path.slice(h.length)}`;
  return path;
}

/** herdr agent names must match `[a-z][a-z0-9_-]{0,31}` and be unique; a random suffix avoids collisions. */
export function suggestedAgentName(kind: string, random: () => number = Math.random): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  let suffix = "";
  for (let i = 0; i < 4; i++) suffix += alphabet[Math.floor(random() * alphabet.length)] ?? "a";
  return `${kind.slice(0, 24)}-${suffix}`;
}

export const AGENT_KINDS = ["claude", "codex", "omp", "gemini", "opencode", "cursor", "copilot", "amp"];
export const MORE_AGENT_KINDS = ["pi", "devin", "agy", "cline", "mastracode", "kimi", "kiro", "droid", "grok", "hermes", "kilo", "qodercli", "qwen", "maki", "muse"];
