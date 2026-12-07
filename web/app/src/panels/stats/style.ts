// Colors, names and formats shared by the statistics sections (mirrors iOS HistoryStyle / HistoryFormat).

import { fmtCompact, fmtCost, fmtNumber, tr } from "../../i18n.ts";
import { get, type Query } from "../../api/http.ts";
import { tzMinutes, type TokenSums } from "../../lib/stats.ts";
import type { Metric, StatsFilter } from "./types.ts";

export const COLORS = {
  glow: "#1fe8f2",
  foam: "#befbfe",
  glowSoft: "#7efdfe",
  tide: "#237aa6",
  muted: "#8ea7c7",
  faint: "#5d7499",
  done: "#3be0a0",
  blocked: "#ff6b8a",
  warning: "#f5c76e",
  info: "#5aa9ff",
  new: "#ffd84d",
  pink: "#f573b3",
  line: "rgba(143, 166, 207, 0.16)",
  grid: "rgba(143, 166, 207, 0.09)",
} as const;

export const TOKEN_COLORS = { input: COLORS.glow, output: COLORS.foam, cache_read: COLORS.tide, cache_write: COLORS.pink } as const;

const PROVIDER_COLORS: Record<string, string> = {
  anthropic: "#ed8461",
  "openai-codex": "#3dd1a3",
  openai: "#3dd1a3",
  "google-antigravity": "#5c94fc",
  google: "#5c94fc",
  "google-gemini-cli": "#5c94fc",
  "github-copilot": "#4aa6d6",
};

const FALLBACK = [COLORS.glow, COLORS.warning, COLORS.pink, COLORS.info, COLORS.new, COLORS.done, COLORS.glowSoft];

export function providerColor(provider: string | null | undefined): string {
  if (!provider) return COLORS.muted;
  const known = PROVIDER_COLORS[provider];
  if (known) return known;
  let h = 0;
  for (let i = 0; i < provider.length; i++) h = (h * 31 + provider.charCodeAt(i)) >>> 0;
  return FALLBACK[h % FALLBACK.length]!;
}

const PROVIDER_NAMES: Record<string, string> = {
  anthropic: "Claude",
  "openai-codex": "Codex",
  openai: "OpenAI",
  "google-antigravity": "Antigravity",
  google: "Gemini",
  "github-copilot": "Copilot",
};

export function providerName(provider: string | null | undefined): string {
  if (!provider) return "–";
  return PROVIDER_NAMES[provider] ?? provider;
}

export function kindLabel(kind: string | null | undefined): string {
  switch (kind) {
    case "main":
      return tr("Hauptagent", "Main agent");
    case "sub":
      return tr("Subagenten", "Subagents");
    case "side":
      return tr("Nebenaufrufe", "Side calls");
    default:
      return kind ?? "–";
  }
}

export function kindColor(kind: string | null | undefined): string {
  return kind === "main" ? COLORS.glow : kind === "sub" ? COLORS.tide : COLORS.muted;
}

/** Cost with a compact form above $1k (like iOS `HistoryFormat.usd`). */
export function usd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  if (Math.abs(v) >= 1000) return `$${fmtNumber(v / 1000, 1)}k`;
  return fmtCost(v, Math.abs(v) >= 100 ? 0 : 2);
}

/** List price: "$20" or "$12.50". */
export function price(v: number): string {
  return Number.isInteger(v) ? `$${v}` : fmtCost(v, 2);
}

export function metricValue(metric: Metric, t: Pick<TokenSums, "total" | "cost" | "output">): number {
  return metric === "cost" ? t.cost : metric === "output" ? t.output : t.total;
}

export function metricFormat(metric: Metric, v: number): string {
  return metric === "cost" ? usd(v) : fmtCompact(v);
}

export function metricLabel(metric: Metric): string {
  return metric === "cost" ? tr("Kosten", "Cost") : metric === "output" ? "Output" : "Tokens";
}

export function weekdayShort(wd: number): string {
  const de = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
  const en = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return tr(de[wd] ?? "", en[wd] ?? "");
}

export function basename(p: string | null | undefined): string {
  if (!p) return "–";
  return p.replace(/\/+$/, "").split("/").pop() || p;
}

export function filterQuery(f: StatsFilter | undefined): Query {
  const q: Query = {};
  if (!f) return q;
  if ((f.workspace_id || f.tab_id) && f.herdr_session) q.herdr_session = f.herdr_session;
  if (f.workspace_id) q.workspace_id = f.workspace_id;
  if (f.workspace) q.workspace = f.workspace;
  if (f.tab_id) q.tab_id = f.tab_id;
  if (f.project) q.project = f.project;
  if (f.provider) q.provider = f.provider;
  if (f.model) q.model = f.model;
  if (f.agent) q.agent = f.agent;
  return q;
}

export function filterIsEmpty(f: StatsFilter | undefined): boolean {
  return !f || !(f.workspace_id || f.workspace || f.tab_id || f.project || f.provider || f.model || f.agent);
}

/** GET `/api/history/<action>` with range, timezone and filter. */
export function historyGet<T>(action: string, range: { from: number; to: number } | null, filter: StatsFilter | undefined, extra: Query, signal?: AbortSignal): Promise<T> {
  const q: Query = { ...filterQuery(filter), ...extra, tz: tzMinutes() };
  if (range) {
    q.from = Math.round(range.from);
    q.to = Math.round(range.to);
  }
  return get<T>(`/api/history/${action}`, q, signal);
}

export function toEpoch(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined || v === "") return null;
  const ms = typeof v === "number" ? v : new Date(v).getTime();
  return Number.isFinite(ms) ? ms : null;
}
