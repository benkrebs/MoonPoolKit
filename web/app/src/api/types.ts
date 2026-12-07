// Gateway data shapes used across panels (see docs/REQUIREMENTS.md in the MoonPool repo for the full contract).
// Panel-specific response types live next to the panel that uses them.

export type AgentStatus = "working" | "blocked" | "done" | "idle" | "unknown";

export interface SessionSummary {
  name: string;
  status: "connecting" | "up" | "down" | string;
  default?: boolean;
}

export interface PaneInfo {
  pane_id: string;
  workspace_id: string;
  tab_id: string;
  agent?: string | null;
  agent_status?: AgentStatus | string;
  terminal_title?: string;
  terminal_title_stripped?: string;
  cwd?: string;
  foreground_cwd?: string;
  focused?: boolean;
  revision?: number;
  name?: string | null;
  [key: string]: unknown;
}

export interface WorkspaceInfo {
  workspace_id: string;
  label?: string;
  number?: number;
  focused?: boolean;
  [key: string]: unknown;
}

export interface TabInfo {
  tab_id: string;
  workspace_id: string;
  label?: string;
  number?: number;
  focused?: boolean;
  [key: string]: unknown;
}

export interface LayoutInfo {
  tab_id: string;
  panes: { pane_id: string; rect: { x?: number; y?: number; width: number; height: number } }[];
}

export interface Snapshot {
  workspaces: WorkspaceInfo[];
  tabs: TabInfo[];
  panes: PaneInfo[];
  agents: unknown[];
  layouts: LayoutInfo[];
  [key: string]: unknown;
}

export interface Usage {
  agent: string;
  model: string | null;
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  total: number;
  cost: number | null;
  context: number | null;
  updated_at: number;
}

export interface PaneStats {
  last_activity: number | null;
  usage: Usage | null;
}

export interface Hello {
  type: "hello";
  version: string;
  hostname: string;
  gateway_id: string;
  home: string;
  platform: string;
  features: string[];
  sessions: SessionSummary[];
}

export interface ScreenFrame {
  type: "screen";
  session: string;
  pane_id: string;
  revision: number;
  cols: number;
  rows: number;
  full: boolean;
  line_count: number;
  changes: [number, string][];
}

export interface PreviewMessage {
  type: "preview";
  session: string;
  pane_id: string;
  lines: string[];
}

export interface QuotaLimit {
  id: string;
  label: string;
  short_label?: string;
  used_fraction: number | null;
  used?: number | null;
  limit?: number | null;
  unit?: string | null;
  resets_at: number | string | null;
  window_ms: number | null;
  status?: string;
}

export interface QuotaProvider {
  provider: string;
  name: string;
  account?: string | null;
  plan?: string | null;
  models?: { model: string; roles: string[] }[];
  limits: QuotaLimit[];
  saved_resets?: unknown;
  fetched_at?: number | string | null;
}

export interface QuotaReport {
  fetched_at: number | string | null;
  error: string | null;
  providers: QuotaProvider[];
}

export interface GatewayStatus {
  version: string;
  hostname: string;
  gateway_id: string;
  platform: string;
  home: string;
  started_at: number;
  uptime_s: number;
  clients: { address: string; user_agent: string; connected_at: number }[];
  sessions: SessionSummary[];
  agents: { working: number; blocked: number; done: number; idle: number };
  [key: string]: unknown;
}

/** A pane together with where it lives (resolved from a snapshot). */
export interface PaneRef {
  session: string;
  paneId: string;
}

export interface FsEntry {
  name: string;
  path: string;
  type: "file" | "dir" | "symlink" | "other";
  size: number;
  mtime: number;
  git: "M" | "A" | "D" | "R" | "?" | "U" | null;
  /** Target kind of a symlink. */
  link_type?: "dir" | "file" | "other" | null;
}

export interface FsList {
  path: string;
  parent: string | null;
  entries: FsEntry[];
  git: { root: string; branch: string | null } | null;
}

export interface FsStat {
  path: string;
  type: FsEntry["type"];
  size: number;
  mtime: number;
  etag: string;
  mime: string;
}
