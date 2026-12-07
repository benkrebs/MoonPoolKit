// Response shapes of `/api/history/*` (MoonPool src/history.ts) and panel params.

import type { RangePreset, TokenSums } from "../../lib/stats.ts";

export type Section = "overview" | "quota" | "requests" | "commits" | "plans";
export type Metric = "tokens" | "cost" | "output";

/** Narrowing of the history queries (gateway filter parameters + chip labels). */
export interface StatsFilter {
  herdr_session?: string;
  workspace_id?: string;
  workspace?: string;
  tab_id?: string;
  project?: string;
  provider?: string;
  model?: string;
  agent?: string;
  workspace_label?: string;
  tab_label?: string;
}

export interface StatsParams {
  section?: Section;
  range?: RangePreset;
  /** Custom range bounds (epoch ms). */
  from?: number;
  to?: number;
  compare?: boolean;
  filter?: StatsFilter;
}

export interface Totals extends TokenSums {
  messages: number;
  requests: number;
  sessions: number;
}

export interface SeriesPoint extends TokenSums {
  t: number;
  provider: string;
}

export interface Group extends TokenSums {
  provider?: string | null;
  name?: string | null;
  model?: string | null;
  herdr_session?: string | null;
  workspace_id?: string | null;
  workspace?: string | null;
  project?: string | null;
  agent?: string | null;
  kind?: string | null;
  requests: number;
}

export interface HeatCell {
  weekday: number;
  hour: number;
  total: number;
  cost: number;
  requests: number;
}

export interface CommitRef {
  sha: string;
  ts: number;
  subject: string;
}

export interface HistoryRequest extends TokenSums {
  id: number;
  started_at: number;
  ended_at: number;
  prompt: string | null;
  title: string | null;
  agent: string;
  session_key?: string;
  herdr_session: string | null;
  workspace_id: string | null;
  workspace: string | null;
  tab: string | null;
  project: string | null;
  project_name: string | null;
  models: string[];
  providers: string[];
  messages: number;
  sub_messages: number;
  commit: CommitRef | null;
}

export interface Amount {
  total: number;
  cost: number;
}

export interface MonthForecast {
  month_start: number;
  month_end: number;
  actual: Amount;
  projected: Amount;
  daily_average: Amount;
  last7: Amount;
  prev7: Amount;
  days: { day: number; total: number; cost: number; projected: boolean }[];
}

export interface Ingest {
  files: number;
  pending_files: number;
  pending_bytes: number;
  total_bytes: number;
  last_scan_at: number | null;
}

export interface Summary {
  range: { from: number; to: number; bucket_ms: number };
  totals: Totals;
  previous: Totals;
  series: SeriesPoint[];
  by_provider: Group[];
  by_model: Group[];
  by_workspace: Group[];
  by_project: Group[];
  by_agent: Group[];
  by_kind: Group[];
  heatmap: HeatCell[];
  top_requests: HistoryRequest[];
  forecast: MonthForecast;
  data: { first_message_at: number | null; ingest: Ingest };
}

export interface HistoryStatus {
  ingest: Ingest;
  messages: number;
  requests: number;
  quota_samples: number;
  first_message_at: number | null;
}

export interface RequestsPage {
  requests: HistoryRequest[];
  has_more: boolean;
}

export interface HistoryMessage extends TokenSums {
  ts: number;
  provider: string;
  model: string;
  kind: string;
  subagent: string | null;
}

export interface Breakdown extends TokenSums {
  provider: string;
  model: string;
  kind: string;
  count: number;
}

export interface RequestDetail {
  id: number;
  started_at: number;
  ended_at: number;
  prompt: string | null;
  title: string | null;
  agent: string;
  workspace: string | null;
  tab: string | null;
  project: string | null;
  project_name: string | null;
  commit: CommitRef | null;
  breakdown: Breakdown[];
  messages: HistoryMessage[];
}

export interface Commit extends TokenSums {
  project: string;
  project_name: string;
  sha: string;
  ts: number;
  subject: string | null;
  author: string | null;
  requests: number;
}

export interface Uncommitted extends TokenSums {
  project: string;
  project_name: string;
  since: number;
  requests: number;
}

export interface Commits {
  commits: Commit[];
  uncommitted: Uncommitted[];
}

export interface QuotaWindow {
  start: number;
  end: number;
  peak: number;
  capped: boolean;
}

export interface QuotaForecast {
  rate_per_hour: number | null;
  projected_at_reset: number | null;
  exhaust_at: number | null;
}

export interface QuotaHistoryLimit {
  id: string;
  label: string;
  short_label: string;
  window_ms: number | null;
  current: { used_fraction: number; resets_at: number | null; ts: number } | null;
  samples: [number, number][];
  windows: QuotaWindow[];
  hits: number;
  average_peak: number | null;
  forecast: QuotaForecast | null;
}

export interface QuotaHistoryProvider {
  provider: string;
  name: string;
  plan: string | null;
  limits: QuotaHistoryLimit[];
}

export interface QuotaHistory {
  providers: QuotaHistoryProvider[];
}

export interface PlanOption {
  id: string;
  name: string;
  price: number;
  capacity: number;
  estimate?: boolean;
}

export interface ResolvedPlan extends PlanOption {
  source: "auto" | "manual" | "default" | string;
}

export interface PlanSim {
  plan_id: string;
  name: string;
  price: number;
  capacity: number;
  threshold: number;
  hits: number;
  uncertain_hits: number;
  current: boolean;
  estimate: boolean;
}

export interface DemandWindow {
  start: number;
  end: number;
  demand: number;
  capped: boolean;
  estimated: boolean;
}

export interface PlanLimit {
  id: string;
  label: string;
  short_label: string;
  window_ms: number;
  per_dollar: number | null;
  windows: DemandWindow[];
  plans: PlanSim[];
}

export interface PlanRecommendation {
  plan_id: string;
  name: string;
  price: number;
  hits: number;
  saving: number;
}

export interface PlanProvider {
  provider: string;
  name: string;
  current: ResolvedPlan;
  catalog: PlanOption[];
  month: string;
  month_start: number;
  month_end: number;
  is_current_month: boolean;
  tokens: number;
  api_cost: number;
  api_cost_previous_month: number;
  projected_api_cost: number;
  limits: PlanLimit[];
  combined: PlanSim[];
  recommendation: PlanRecommendation | null;
  without_limits: PlanRecommendation | null;
}

export interface Plans {
  currency: string;
  providers: PlanProvider[];
}
