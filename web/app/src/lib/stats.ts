// Pure helpers for the statistics panel: time ranges, chart scales and paths, series pivoting, plan lines.
// No DOM, no i18n (unit-tested with node:test).

export const HOUR = 3_600_000;
export const DAY = 86_400_000;

export type RangePreset = "today" | "7d" | "30d" | "month" | "90d" | "year" | "all" | "custom";

export const RANGE_PRESETS: RangePreset[] = ["today", "7d", "30d", "month", "90d", "year", "all", "custom"];

/** Minutes east of UTC (the gateway's `tz` parameter). */
export function tzMinutes(d: Date = new Date()): number {
  return -d.getTimezoneOffset();
}

/** Local midnight of the day containing `t`. */
export function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Local start of the month containing `t`. */
export function startOfMonth(t: number): number {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
}

/**
 * `from`/`to` (epoch ms) of a preset. `custom` uses the given bounds (`to` is clamped to now); `all` starts at the
 * first recorded message when known.
 */
export function rangeBounds(preset: RangePreset, now: number, custom?: { from?: number; to?: number }, firstMessageAt?: number | null): { from: number; to: number } {
  switch (preset) {
    case "today":
      return { from: startOfDay(now), to: now };
    case "7d":
      return { from: now - 7 * DAY, to: now };
    case "30d":
      return { from: now - 30 * DAY, to: now };
    case "month":
      return { from: startOfMonth(now), to: now };
    case "90d":
      return { from: now - 90 * DAY, to: now };
    case "year":
      return { from: now - 365 * DAY, to: now };
    case "all":
      return { from: firstMessageAt && firstMessageAt > 0 ? startOfDay(firstMessageAt) : 0, to: now };
    case "custom": {
      const to = Math.min(now, custom?.to ?? now);
      const from = custom?.from ?? to - 30 * DAY;
      return from < to ? { from, to } : { from: to - DAY, to };
    }
  }
}

/** The period right before `range` with the same length (what the gateway reports as `previous`). */
export function previousRange(range: { from: number; to: number }): { from: number; to: number } {
  const span = range.to - range.from;
  return { from: range.from - span, to: range.from };
}

export interface Trend {
  /** "+12 %", "−30 %" or "×4" (from almost nothing a factor says more). */
  text: string;
  dir: "up" | "down" | "flat";
  change: number;
}

export function trend(current: number, previous: number): Trend | null {
  if (!(previous > 0) || !Number.isFinite(current)) return null;
  const change = (current - previous) / previous;
  const dir = change > 0.05 ? "up" : change < -0.05 ? "down" : "flat";
  if (current >= previous * 3) return { text: `×${Math.round(current / previous)}`, dir, change };
  const pct = Math.round(Math.abs(change) * 100);
  return { text: `${change >= 0 ? "+" : "−"}${pct} %`, dir, change };
}

export interface TokenSums {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  cost: number;
  total: number;
}

/** Share of input-side tokens served from the cache. */
export function cacheShare(t: Pick<TokenSums, "input" | "cache_read" | "cache_write">): number {
  const side = t.input + t.cache_read + t.cache_write;
  return side > 0 ? t.cache_read / side : 0;
}

export function sumTokens<T extends Partial<TokenSums>>(rows: T[]): TokenSums {
  const out: TokenSums = { input: 0, output: 0, cache_read: 0, cache_write: 0, cost: 0, total: 0 };
  for (const r of rows) {
    out.input += r.input ?? 0;
    out.output += r.output ?? 0;
    out.cache_read += r.cache_read ?? 0;
    out.cache_write += r.cache_write ?? 0;
    out.cost += r.cost ?? 0;
  }
  out.total = out.input + out.output + out.cache_read + out.cache_write;
  return out;
}

/** A "nice" upper bound ≥ `max` (1, 2, 2.5, 5 × 10^n). */
export function niceMax(max: number): number {
  if (!(max > 0) || !Number.isFinite(max)) return 1;
  const exp = Math.floor(Math.log10(max));
  const base = 10 ** exp;
  for (const m of [1, 2, 2.5, 5, 10]) {
    if (m * base >= max * 0.9999999) return m * base;
  }
  return 10 * base;
}

/** Evenly spaced ticks from 0 to a nice maximum ≥ `max` (`count` intervals). */
export function niceTicks(max: number, count = 4): number[] {
  const step = niceMax(max / count);
  const ticks: number[] = [];
  for (let i = 0; i <= count; i++) ticks.push(Number((step * i).toPrecision(12)));
  // Trim intervals that only add empty space above `max`.
  while (ticks.length > 2 && ticks[ticks.length - 2]! >= max) ticks.pop();
  return ticks;
}

/** Bucket start times the gateway uses for `series` (`t = floor((ts + tz) / b) * b - tz`). */
export function bucketTimes(from: number, to: number, bucketMs: number, tzMs: number, maxBuckets = 2000): number[] {
  if (!(bucketMs > 0) || to <= from) return [];
  const first = Math.floor((from + tzMs) / bucketMs) * bucketMs - tzMs;
  const out: number[] = [];
  for (let t = first; t < to && out.length < maxBuckets; t += bucketMs) out.push(t);
  return out;
}

export interface PivotRow {
  t: number;
  values: Record<string, number>;
  total: number;
}

/**
 * Turns `[{t, provider, …}]` into one row per bucket with a value per provider (missing = 0). Buckets come from
 * `times` (points outside are appended in order); providers are sorted by their overall value, largest first.
 */
export function pivotSeries<P extends { t: number; provider: string }>(points: P[], times: number[], value: (p: P) => number): { providers: string[]; rows: PivotRow[] } {
  const byT = new Map<number, PivotRow>();
  for (const t of times) byT.set(t, { t, values: {}, total: 0 });
  const sums = new Map<string, number>();
  for (const p of points) {
    let row = byT.get(p.t);
    if (!row) {
      row = { t: p.t, values: {}, total: 0 };
      byT.set(p.t, row);
    }
    const v = value(p);
    row.values[p.provider] = (row.values[p.provider] ?? 0) + v;
    row.total += v;
    sums.set(p.provider, (sums.get(p.provider) ?? 0) + v);
  }
  const providers = [...sums.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([p]) => p);
  const rows = [...byT.values()].sort((a, b) => a.t - b.t);
  return { providers, rows };
}

/** Indices of at most `max` evenly spread labels over `n` items (always includes the first). */
export function labelIndices(n: number, max: number): number[] {
  if (n <= 0) return [];
  if (n <= max) return [...Array(n).keys()];
  const step = Math.ceil(n / Math.max(1, max));
  const out: number[] = [];
  for (let i = 0; i < n; i += step) out.push(i);
  return out;
}

const r2 = (v: number): string => String(Math.round(v * 100) / 100);

/** Polyline path through points. */
export function linePath(points: [number, number][]): string {
  return points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${r2(x)},${r2(y)}`).join("");
}

/** Step path (value holds until the next point; like Swift Charts' `.stepEnd`), optionally extended to `endX`. */
export function stepPath(points: [number, number][], endX?: number): string {
  if (points.length === 0) return "";
  let d = `M${r2(points[0]![0])},${r2(points[0]![1])}`;
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i]!;
    d += `H${r2(x)}V${r2(y)}`;
  }
  if (endX !== undefined && endX > points[points.length - 1]![0]) d += `H${r2(endX)}`;
  return d;
}

/** Closes a top path (`line` or `step`) down to `baseY` between `x0` and `x1`. */
export function closeArea(topPath: string, x0: number, x1: number, baseY: number): string {
  if (!topPath) return "";
  return `${topPath}L${r2(x1)},${r2(baseY)}L${r2(x0)},${r2(baseY)}Z`;
}

/** Area between an upper and lower polyline (stacked areas). */
export function bandPath(upper: [number, number][], lower: [number, number][]): string {
  if (upper.length === 0) return "";
  const back = [...lower].reverse();
  return `${linePath(upper)}${back.map(([x, y]) => `L${r2(x)},${r2(y)}`).join("")}Z`;
}

/** Compact countdown: "2d 3h", "3:05 h", "12 min", "40 s" (`dayUnit` localises the day suffix). */
export function countdown(ms: number, dayUnit = "d"): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0 s";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}:${String(m % 60).padStart(2, "0")} h`;
  const d = Math.floor(h / 24);
  return `${d}${dayUnit} ${h % 24}h`;
}

/** "YYYY-MM" of a local date. */
export function monthKey(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** Local start (epoch ms) of a "YYYY-MM" key. */
export function monthStart(key: string): number {
  const [y, m] = key.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, 1).getTime();
}

export function shiftMonth(key: string, delta: number): string {
  const [y, m] = key.split("-").map(Number);
  return monthKey(new Date(y ?? 1970, (m ?? 1) - 1 + delta, 1).getTime());
}

export interface HeatCell {
  weekday: number;
  hour: number;
  total: number;
  cost: number;
  requests: number;
}

/** Monday-first 7×24 grid with normalised intensity (`v` 0…1, gamma-corrected for visibility). */
export function heatGrid(cells: HeatCell[]): { rows: { weekday: number; cells: (HeatCell & { v: number })[] }[]; peak: HeatCell | null } {
  const byKey = new Map(cells.map((c) => [`${c.weekday}-${c.hour}`, c]));
  const max = Math.max(1, ...cells.map((c) => c.total));
  const rows = [1, 2, 3, 4, 5, 6, 0].map((weekday) => ({
    weekday,
    cells: [...Array(24).keys()].map((hour) => {
      const c = byKey.get(`${weekday}-${hour}`) ?? { weekday, hour, total: 0, cost: 0, requests: 0 };
      return { ...c, v: c.total > 0 ? Math.pow(c.total / max, 0.6) : 0 };
    }),
  }));
  const peak = cells.reduce<HeatCell | null>((a, c) => (!a || c.total > a.total ? c : a), null);
  return { rows, peak: peak && peak.total > 0 ? peak : null };
}

export interface PlanSimLike {
  plan_id: string;
  name: string;
  threshold: number;
  hits: number;
  current: boolean;
}

export interface PlanLine {
  threshold: number;
  name: string;
  hits: number;
  current: boolean;
}

/** Plans with the same limit share one line; plans above `top` are reported as never reached. */
export function planLines<T extends PlanSimLike>(plans: T[], top: number): { lines: PlanLine[]; hidden: T[] } {
  const groups = new Map<number, T[]>();
  for (const p of plans) {
    if (p.threshold > top) continue;
    const key = Math.round(p.threshold * 1000);
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const lines = [...groups.values()]
    .map((g) => ({ threshold: g[0]!.threshold, name: g.map((p) => p.name).join(" / "), hits: g[0]!.hits, current: g.some((p) => p.current) }))
    .sort((a, b) => a.threshold - b.threshold);
  return { lines, hidden: plans.filter((p) => p.threshold > top) };
}

/** Drops vendor prefixes from model ids for compact labels. */
export function shortModel(model: string): string {
  return model.replace(/^anthropic\//, "").replace(/^claude-/, "");
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Index of the bucket nearest to `x` for `n` equally wide buckets over `width`. */
export function bucketAt(x: number, width: number, n: number): number {
  if (n <= 0 || width <= 0) return -1;
  return clamp(Math.floor((x / width) * n), 0, n - 1);
}

/** Date input value ("YYYY-MM-DD", local) ⇄ epoch ms. */
export function toDateInput(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function fromDateInput(value: string, endOfDay = false): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (endOfDay) d.setDate(d.getDate() + 1);
  return d.getTime();
}
