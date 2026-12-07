// "Recently opened" times per pane ("session|paneId" → epoch ms), persisted per browser. Written by the terminal
// panel and Spaces when a pane is opened; read by the Spaces "recent" sort.

import { signal } from "@preact/signals";

const STORAGE_KEY = "moonpool.web.spaces.recent";
const MAX_ENTRIES = 300;

function load(): Record<string, number> {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export const recentPanes = signal<Record<string, number>>(load());

export function touchRecent(key: string, at = Date.now()): void {
  const next = { ...recentPanes.value, [key]: at };
  const keys = Object.keys(next);
  if (keys.length > MAX_ENTRIES) {
    for (const k of keys.sort((a, b) => (next[a] ?? 0) - (next[b] ?? 0)).slice(0, keys.length - MAX_ENTRIES)) delete next[k];
  }
  recentPanes.value = next;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // storage full / disabled
  }
}
