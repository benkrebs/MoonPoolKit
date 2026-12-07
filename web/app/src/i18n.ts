// Language: German by default, English switchable (stored per browser). Texts are written inline as `tr(de, en)`,
// so every panel owns its strings and there is no central dictionary to keep in sync.

import { signal } from "@preact/signals";

export type Lang = "de" | "en";

const STORAGE_KEY = "moonpool.web.lang";

function initialLang(): Lang {
  const fromQuery = new URLSearchParams(location.search).get("lang");
  if (fromQuery === "de" || fromQuery === "en") return fromQuery;
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored === "de" || stored === "en") return stored;
  return "de";
}

/** Current UI language; reading it inside a component subscribes the component to changes. */
export const lang = signal<Lang>(initialLang());

export function setLang(next: Lang): void {
  localStorage.setItem(STORAGE_KEY, next);
  document.documentElement.lang = next;
  lang.value = next;
}

document.documentElement.lang = lang.value;

/** Inline bilingual text. */
export function tr(de: string, en: string): string {
  return lang.value === "en" ? en : de;
}

const locale = (): string => (lang.value === "en" ? "en-US" : "de-DE");

export function fmtNumber(n: number, digits = 0): string {
  return n.toLocaleString(locale(), { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

/** 1234 → "1,2k", 2_500_000 → "2,5M" (tokens). */
export function fmtCompact(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "–";
  return new Intl.NumberFormat(locale(), { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

export function fmtCost(usd: number | null | undefined, digits = 2): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return "–";
  return new Intl.NumberFormat(locale(), { style: "currency", currency: "USD", maximumFractionDigits: digits, minimumFractionDigits: digits }).format(usd);
}

export function fmtPercent(fraction: number | null | undefined, digits = 0): string {
  if (fraction === null || fraction === undefined || !Number.isFinite(fraction)) return "–";
  return new Intl.NumberFormat(locale(), { style: "percent", maximumFractionDigits: digits }).format(fraction);
}

export function fmtBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "–";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${fmtNumber(v, i === 0 || v >= 100 ? 0 : 1)} ${units[i]}`;
}

/** Absolute date/time; `epoch` in ms or ISO string. */
export function fmtDateTime(value: number | string | null | undefined, opts: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" }): string {
  if (value === null || value === undefined || value === "") return "–";
  const d = typeof value === "number" ? new Date(value) : new Date(value);
  if (Number.isNaN(d.getTime())) return "–";
  return new Intl.DateTimeFormat(locale(), opts).format(d);
}

/** "vor 5 Min." / "in 2 Std." relative to now. */
export function fmtRelative(value: number | string | null | undefined, now = Date.now()): string {
  if (value === null || value === undefined || value === "") return "–";
  const ms = typeof value === "number" ? value : new Date(value).getTime();
  if (!Number.isFinite(ms)) return "–";
  const diff = ms - now;
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: "auto", style: "short" });
  if (abs < 45_000) return tr("gerade eben", "just now");
  if (abs < 3_600_000) return rtf.format(Math.round(diff / 60_000), "minute");
  if (abs < 86_400_000) return rtf.format(Math.round(diff / 3_600_000), "hour");
  if (abs < 30 * 86_400_000) return rtf.format(Math.round(diff / 86_400_000), "day");
  return fmtDateTime(ms, { dateStyle: "medium" });
}

/** 95_000 → "1 Min. 35 Sek." style durations, compact: "1:35 h", "12 min", "45 s". */
export function fmtDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "–";
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}:${String(m % 60).padStart(2, "0")} h`;
  return `${Math.floor(h / 24)} ${tr("Tg.", "d")}`;
}
