// Pure helpers of the Autark panel: HH:MM windows, the 24h timeline geometry (gateway time zone), queue edits and
// the diff of editable plan settings. No DOM, no JSX (runs under node:test).

export const DAY_MINUTES = 1440;

export interface TimeWindow {
  start: string;
  end: string;
}

export interface Segment {
  start: number;
  end: number;
}

export interface Span {
  /** Epoch ms. */
  start: number;
  end: number;
}

/** "23:05" → 1385; null for anything that is not a valid HH:MM. */
export function parseHHMM(text: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

/** 1385 → "23:05" (wraps around the day). */
export function formatHHMM(minutes: number): string {
  const m = ((Math.round(minutes) % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** Length of a window in minutes (`end <= start` runs across midnight; equal = whole day). */
export function windowLength(w: TimeWindow): number {
  const s = parseHHMM(w.start);
  const e = parseHHMM(w.end);
  if (s === null || e === null) return 0;
  return e > s ? e - s : DAY_MINUTES - (s - e);
}

export function isOvernight(w: TimeWindow): boolean {
  const s = parseHHMM(w.start);
  const e = parseHHMM(w.end);
  return s !== null && e !== null && e <= s;
}

/** "5 h" / "1:30 h". */
export function formatLength(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return m === 0 ? `${h} h` : `${h}:${String(m).padStart(2, "0")} h`;
}

/** Splits [start, start+length) on a 0…1440 axis into one or two segments. */
export function wrap(start: number, length: number): Segment[] {
  if (length <= 0) return [];
  const s = ((start % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  const e = s + Math.min(length, DAY_MINUTES);
  if (e <= DAY_MINUTES) return [{ start: s, end: e }];
  return [
    { start: s, end: DAY_MINUTES },
    { start: 0, end: e - DAY_MINUTES },
  ].filter((x) => x.end > x.start);
}

const partsCache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = partsCache.get(timeZone);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    } catch {
      f = new Intl.DateTimeFormat("en-GB", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    }
    partsCache.set(timeZone, f);
  }
  return f;
}

function parts(ms: number, timeZone: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of formatter(timeZone).formatToParts(new Date(ms))) {
    if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  return out;
}

/** Minute of the day (with seconds as fraction) of an instant in a time zone. */
export function minuteOfDay(ms: number, timeZone: string): number {
  const p = parts(ms, timeZone);
  return ((p.hour ?? 0) % 24) * 60 + (p.minute ?? 0) + (p.second ?? 0) / 60;
}

/** "2026-12-07" of an instant in a time zone. */
export function dayKey(ms: number, timeZone: string): string {
  const p = parts(ms, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** The timeline axis: the coming 24 h from the current full hour on the gateway clock. */
export interface Axis {
  /** Minute of the gateway day where the axis starts. */
  originMinute: number;
  /** Epoch ms of the axis start. */
  startMs: number;
}

export function axisFrom(nowMs: number, timeZone: string): Axis {
  const minute = minuteOfDay(nowMs, timeZone);
  const intoHour = minute % 60;
  const startMs = Math.round(nowMs - intoHour * 60_000);
  return { originMinute: minute - intoHour, startMs };
}

/** Axis position (0…1440) of a minute of the day. */
export function axisPosition(axis: Axis, minute: number): number {
  const p = (minute - axis.originMinute) % DAY_MINUTES;
  return p < 0 ? p + DAY_MINUTES : p;
}

/** Minute of the day for an axis position. */
export function minuteAt(axis: Axis, position: number): number {
  return (((axis.originMinute + position) % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
}

/** Segments of a daily window on the axis (two when it crosses the axis end). */
export function windowSegments(w: TimeWindow, axis: Axis): Segment[] {
  const s = parseHHMM(w.start);
  if (s === null || parseHHMM(w.end) === null) return [];
  return wrap(axisPosition(axis, s), windowLength(w));
}

/** Projected absolute span, clipped to the 24 h after the axis start. */
export function spanSegments(span: Span, axis: Axis): Segment[] {
  const s = Math.max(0, (span.start - axis.startMs) / 60_000);
  const e = Math.min(DAY_MINUTES, (span.end - axis.startMs) / 60_000);
  return e > s ? [{ start: s, end: e }] : [];
}

/** Allowed window matching an absolute span (rounded to whole minutes). */
export function windowFromSpan(span: Span, timeZone: string): TimeWindow {
  return { start: formatHHMM(Math.round(minuteOfDay(span.start, timeZone))), end: formatHHMM(Math.round(minuteOfDay(span.end, timeZone))) };
}

/** Window created by dragging on the axis from position a to b (snapped to `snap` minutes). */
export function windowFromDrag(axis: Axis, a: number, b: number, snap = 15): TimeWindow | null {
  const lo = Math.max(0, Math.min(a, b));
  const hi = Math.min(DAY_MINUTES, Math.max(a, b));
  const from = minuteAt(axis, lo);
  const s = Math.round(from / snap) * snap;
  const e = Math.round((from + hi - lo) / snap) * snap;
  if (e - s < snap) return null;
  return { start: formatHHMM(s), end: formatHHMM(e) };
}

/** Whether every part of `parts` lies inside one of `allowed` (half-minute tolerance). */
export function covered(segments: Segment[], allowed: Segment[]): boolean {
  return segments.length > 0 && segments.every((p) => allowed.some((a) => a.start <= p.start + 0.5 && a.end >= p.end - 0.5));
}

/** Window suggested by "add": 23:00–04:00 first, then the 5 hours after the last window. */
export function suggestWindow(windows: TimeWindow[]): TimeWindow {
  const last = windows.at(-1);
  const end = last ? parseHHMM(last.end) : null;
  if (end === null) return { start: "23:00", end: "04:00" };
  return { start: formatHHMM(end), end: formatHHMM(end + 300) };
}

/** "23:00" today, "morgen 23:00" / "gestern 23:00", otherwise "Sa., 5.12. 23:00" – in the gateway's time zone. */
export function relativeClock(ms: number, nowMs: number, timeZone: string, words: { tomorrow: string; yesterday: string; locale: string }): string {
  const hhmm = formatHHMM(Math.floor(minuteOfDay(ms, timeZone)));
  const day = dayKey(ms, timeZone);
  if (day === dayKey(nowMs, timeZone)) return hhmm;
  if (day === dayKey(nowMs + 86_400_000, timeZone)) return `${words.tomorrow} ${hhmm}`;
  if (day === dayKey(nowMs - 86_400_000, timeZone)) return `${words.yesterday} ${hhmm}`;
  let date: string;
  try {
    date = new Intl.DateTimeFormat(words.locale, { timeZone, weekday: "short", day: "numeric", month: "numeric" }).format(new Date(ms));
  } catch {
    date = new Intl.DateTimeFormat(words.locale, { weekday: "short", day: "numeric", month: "numeric" }).format(new Date(ms));
  }
  return `${date} ${hhmm}`;
}

// ---- queue ----------------------------------------------------------------------------------

export interface QueueItem {
  number: number;
  title: string;
}

/** Moves the item at `from` so it ends up before the item that was at `to` (to = length: append). */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length) return list;
  const out = list.slice();
  const [item] = out.splice(from, 1);
  const target = to > from ? to - 1 : to;
  out.splice(Math.max(0, Math.min(out.length, target)), 0, item as T);
  return out;
}

/** Appends items whose number is not queued yet, in the given order. */
export function addToQueue(queue: QueueItem[], items: QueueItem[]): QueueItem[] {
  const seen = new Set(queue.map((q) => q.number));
  const out = queue.slice();
  for (const item of items) {
    if (seen.has(item.number)) continue;
    seen.add(item.number);
    out.push({ number: item.number, title: item.title });
  }
  return out;
}

// ---- settings diff --------------------------------------------------------------------------

export interface CapSetting {
  provider: string;
  five_hour: number | null;
  seven_day: number | null;
}

/** Editable plan fields (what `PUT /api/autark/plan` takes besides `dir`; `enabled` goes through start/stop). */
export interface PlanSettings {
  agent: string;
  provider: string | null;
  mode: "windows" | "all_in";
  windows: TimeWindow[];
  caps: CapSetting[];
  on_question: "skip" | "wait";
  question_timeout_min: number;
  queue: QueueItem[];
}

export const SETTING_KEYS: (keyof PlanSettings)[] = ["agent", "provider", "mode", "windows", "caps", "on_question", "question_timeout_min", "queue"];

/** Normalised settings of a plan-like object (caps without any limit dropped, nested objects reduced to known keys). */
export function settingsOf(p: PlanSettings): PlanSettings {
  return {
    agent: p.agent,
    provider: p.provider ?? null,
    mode: p.mode === "all_in" ? "all_in" : "windows",
    windows: p.windows.map((w) => ({ start: w.start, end: w.end })),
    caps: p.caps
      .filter((c) => c.five_hour !== null && c.five_hour !== undefined || c.seven_day !== null && c.seven_day !== undefined)
      .map((c) => ({ provider: c.provider, five_hour: c.five_hour ?? null, seven_day: c.seven_day ?? null })),
    on_question: p.on_question === "wait" ? "wait" : "skip",
    question_timeout_min: p.question_timeout_min,
    queue: p.queue.map((q) => ({ number: q.number, title: q.title })),
  };
}

/** Fields of `next` that differ from `base` (normalised), for a minimal PUT body. */
export function changedSettings(base: PlanSettings, next: PlanSettings): Partial<PlanSettings> {
  const a = settingsOf(base);
  const b = settingsOf(next);
  const out: Partial<PlanSettings> = {};
  for (const key of SETTING_KEYS) {
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) (out as Record<string, unknown>)[key] = b[key];
  }
  return out;
}

/** Provider derived from the agent kind when the plan leaves it open (mirrors the gateway default). */
export function derivedProvider(agent: string): string | null {
  switch (agent) {
    case "claude":
      return "anthropic";
    case "codex":
      return "openai-codex";
    case "gemini":
      return "google-gemini-cli";
    default:
      return null;
  }
}
