// Global live state from the gateway (WebSocket) plus the cross-panel selection. Panels read these signals;
// only the socket and the actions module write them.

import { computed, effect, signal } from "@preact/signals";
import type { GatewayStatus, Hello, PaneInfo, PaneRef, PaneStats, QuotaReport, SessionSummary, Snapshot, TabInfo, WorkspaceInfo } from "../api/types.ts";

export type ConnectionState = "connecting" | "open" | "closed";

export const connection = signal<ConnectionState>("connecting");
export const hello = signal<Hello | null>(null);
export const sessions = signal<SessionSummary[]>([]);
/** session name → latest herdr snapshot. Replaced (not mutated) on every change. */
export const snapshots = signal<Record<string, Snapshot>>({});
/** session name → pane id → statistics (tokens, last activity). */
export const paneStats = signal<Record<string, Record<string, PaneStats>>>({});
/** "session|paneId" → last preview lines (ANSI) for subscribed panes. */
export const previews = signal<Record<string, string[]>>({});
export const gatewayStatus = signal<GatewayStatus | null>(null);
export const quota = signal<QuotaReport | null>(null);

export interface InboxIssue {
  number: number;
  title: string;
  url: string;
  author?: string;
  created_at?: string;
  excerpt?: string;
  images?: string[];
}

export interface InboxFeedbackItem {
  id: string;
  kind: string;
  created_at?: string;
  comment?: string | null;
  build?: string | null;
  device?: string | null;
  screenshots?: unknown[];
}

/** Background scan result (`GET /api/inbox`, WebSocket `notices`). */
export interface Notices {
  interval_min?: number;
  scanned_at?: number | string | null;
  next_scan_at?: number | string | null;
  scanning?: boolean;
  github: { repo: string; paths: string[]; new: InboxIssue[]; error?: string | null }[];
  feedback: { dir: string; bundle_id?: string; name?: string; paths: string[]; new: InboxFeedbackItem[]; error?: string | null }[];
  software_updates?: { id: string; name: string; version?: string | null; latest?: string | null }[];
}

export const notices = signal<Notices | null>(null);

/** Number of new issues + new feedback items. */
export const newCount = computed(() => {
  const n = notices.value;
  if (!n) return 0;
  return n.github.reduce((sum, g) => sum + g.new.length, 0) + n.feedback.reduce((sum, f) => sum + f.new.length, 0);
});

const SELECTION_KEY = "moonpool.web.selection";

function storedSelection(): { pane: PaneRef | null; dir: string | null } {
  try {
    const raw = JSON.parse(localStorage.getItem(SELECTION_KEY) ?? "null") as { pane?: PaneRef | null; dir?: string | null } | null;
    return { pane: raw?.pane ?? null, dir: raw?.dir ?? null };
  } catch {
    return { pane: null, dir: null };
  }
}

const initialSelection = storedSelection();

/** The pane the user works with right now (last focused terminal or picked in Spaces). Survives reloads. */
export const activePane = signal<PaneRef | null>(initialSelection.pane);
/**
 * The folder panels without their own folder follow (file browser, Git, GitHub, feedback, autark): the cwd of the
 * active pane, or a folder the user picked explicitly. Survives reloads.
 */
export const activeDir = signal<string | null>(initialSelection.dir);

effect(() => {
  const value = JSON.stringify({ pane: activePane.value, dir: activeDir.value });
  try {
    localStorage.setItem(SELECTION_KEY, value);
  } catch {
    // storage disabled
  }
});

export const features = computed(() => new Set(hello.value?.features ?? []));
export const home = computed(() => hello.value?.home ?? "~");

export function paneKey(ref: PaneRef): string {
  return `${ref.session}|${ref.paneId}`;
}

export interface PaneEntry {
  session: string;
  pane: PaneInfo;
  tab: TabInfo | undefined;
  workspace: WorkspaceInfo | undefined;
  stats: PaneStats | undefined;
}

/** Every pane of every session with its tab/workspace, in herdr order. */
export const allPanes = computed<PaneEntry[]>(() => {
  const out: PaneEntry[] = [];
  const stats = paneStats.value;
  for (const s of sessions.value) {
    const snap = snapshots.value[s.name];
    if (!snap) continue;
    for (const pane of snap.panes) {
      out.push({
        session: s.name,
        pane,
        tab: snap.tabs.find((t) => t.tab_id === pane.tab_id),
        workspace: snap.workspaces.find((w) => w.workspace_id === pane.workspace_id),
        stats: stats[s.name]?.[pane.pane_id],
      });
    }
  }
  return out;
});

export function findPane(ref: PaneRef | null | undefined): PaneEntry | undefined {
  if (!ref) return undefined;
  return allPanes.value.find((e) => e.session === ref.session && e.pane.pane_id === ref.paneId);
}

/** Working folder of a pane: the foreground process's cwd if known. */
export function paneDir(pane: PaneInfo | undefined): string | null {
  return (pane?.foreground_cwd || pane?.cwd || null) as string | null;
}

/** Human title of a pane: agent title, else tab label, else last folder name. */
export function paneTitle(entry: PaneEntry | undefined): string {
  if (!entry) return "–";
  const title = (entry.pane.terminal_title_stripped || entry.pane.terminal_title || "").trim();
  const label = entry.tab?.label?.trim();
  const tabLabel = label && label !== String(entry.tab?.number ?? "") ? label : "";
  const dir = paneDir(entry.pane);
  const folder = dir ? dir.replace(/\/+$/, "").split("/").pop() || dir : "";
  return tabLabel || title || folder || entry.pane.pane_id;
}

/** Agent counts over all sessions (overview header). */
export const agentCounts = computed(() => {
  const counts = { working: 0, blocked: 0, done: 0, idle: 0 };
  for (const e of allPanes.value) {
    if (!e.pane.agent) continue;
    const s = e.pane.agent_status;
    if (s === "working" || s === "blocked" || s === "done" || s === "idle") counts[s]++;
  }
  return counts;
});
