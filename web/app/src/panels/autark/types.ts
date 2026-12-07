// Response shapes of `/api/autark*` (gateway src/autark.ts).

import type { CapSetting, QueueItem, Span, TimeWindow } from "../../lib/autarkTime.ts";

export type Phase = "off" | "idle" | "waiting_window" | "waiting_quota" | "running" | "paused" | "waiting_input" | "finished";

/** Gateway texts arrive localized as strings; tolerate `{de, en}` objects too. */
export type GatewayText = string | { de?: string; en?: string } | null;

export interface AutarkCurrent {
  number: number;
  title: string;
  session: string;
  pane_id: string;
  started_at: number;
}

export interface AutarkHistoryEntry {
  number: number;
  title: string;
  result: "review" | "skipped" | "failed" | string;
  at: number;
  note: GatewayText;
}

export interface AutarkPlan {
  dir: string;
  repo: string | null;
  enabled: boolean;
  agent: string;
  provider: string | null;
  mode: "windows" | "all_in";
  windows: TimeWindow[];
  caps: CapSetting[];
  on_question: "skip" | "wait";
  question_timeout_min: number;
  queue: QueueItem[];
  state: { phase: Phase | string; reason: GatewayText; next_start: number | null; current: AutarkCurrent | null };
  history: AutarkHistoryEntry[];
}

export interface QuotaWindow {
  label: string;
  used: number | null;
  resets_at: number | string | null;
  window_ms: number | null;
  projected: Span[];
}

export interface QuotaProvider {
  provider: string;
  name: string;
  windows: QuotaWindow[];
}

export interface AutarkOverview {
  plans: AutarkPlan[];
  quota: QuotaProvider[];
  timezone: string;
  now: number;
}

export interface BacklogItem {
  number: number;
  title: string;
  status?: string | null;
  url?: string | null;
  labels?: string[];
}

export interface Backlog {
  items: BacklogItem[];
  project: { number: number; title: string } | null;
}
