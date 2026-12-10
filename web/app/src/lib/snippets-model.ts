// Snippet library model (iOS SnippetStore): sorting, search, display title, and the merge rules the gateway uses to
// sync the library between app, web and Mac app (MoonPool src/snippets.ts). Pure; unit-tested with node:test.

export interface Snippet {
  id: string;
  title: string;
  content: string;
  pinned: boolean;
  /** epoch ms */
  createdAt: number;
  lastUsedAt: number | null;
  useCount: number;
  /** epoch ms of the last edit (title, content, pin, deletion); usage does not count */
  updatedAt: number;
  /** Tombstone: kept for a while so other devices drop the snippet too. */
  deleted?: boolean;
}

export const TOMBSTONE_TTL_MS = 90 * 86_400_000;

/** Title, or the first non-empty content line. */
export function displayTitle(s: Snippet): string {
  const t = s.title.trim();
  if (t) return t;
  return s.content.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
}

/** Pinned first, then most recently used (falling back to creation), newest first. */
export function sortSnippets(items: Snippet[]): Snippet[] {
  return [...items].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const da = a.lastUsedAt ?? a.createdAt;
    const db = b.lastUsedAt ?? b.createdAt;
    if (da !== db) return db - da;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase();
}

/** Case- and diacritic-insensitive; all words must match title or content. */
export function filterSnippets(items: Snippet[], query: string): Snippet[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return items;
  return items.filter((s) => {
    const hay = fold(`${s.title}\n${s.content}`);
    return words.every((w) => hay.includes(w));
  });
}

export function newSnippet(content: string, title = "", now = Date.now(), id: string = globalThis.crypto.randomUUID()): Snippet {
  return { id, title, content, pinned: false, createdAt: now, lastUsedAt: null, useCount: 0, updatedAt: now };
}

/** An edit (title, content, pin) with a new `updatedAt`. */
export function editSnippet(items: Snippet[], id: string, changes: Partial<Pick<Snippet, "title" | "content" | "pinned">>, now = Date.now()): Snippet[] {
  return items.map((s) => (s.id === id ? { ...s, ...changes, updatedAt: Math.max(now, s.updatedAt + 1) } : s));
}

/** Deletion as a tombstone (content removed). */
export function deleteSnippet(items: Snippet[], id: string, now = Date.now()): Snippet[] {
  return items.map((s) => (s.id === id ? { ...s, title: "", content: "", pinned: false, deleted: true, updatedAt: Math.max(now, s.updatedAt + 1) } : s));
}

/** Two versions of one snippet: the newer edit wins (tie: deletion, then larger text); usage is the maximum. */
export function mergeSnippet(a: Snippet, b: Snippet): Snippet {
  let winner: Snippet;
  if (a.updatedAt !== b.updatedAt) winner = a.updatedAt > b.updatedAt ? a : b;
  else if (Boolean(a.deleted) !== Boolean(b.deleted)) winner = a.deleted ? a : b;
  else winner = `${a.title}\n${a.content}` >= `${b.title}\n${b.content}` ? a : b;
  const lastUsedAt = a.lastUsedAt === null ? b.lastUsedAt : b.lastUsedAt === null ? a.lastUsedAt : Math.max(a.lastUsedAt, b.lastUsedAt);
  return { ...winner, createdAt: Math.min(a.createdAt || b.createdAt, b.createdAt || a.createdAt), lastUsedAt, useCount: Math.max(a.useCount, b.useCount) };
}

/** Merges `incoming` into `base` by id; old tombstones are dropped. */
export function mergeSnippets(base: Snippet[], incoming: Snippet[], now = Date.now()): Snippet[] {
  const map = new Map(base.map((s) => [s.id, s]));
  for (const s of incoming) {
    const old = map.get(s.id);
    map.set(s.id, old ? mergeSnippet(old, s) : s);
  }
  return [...map.values()].filter((s) => !(s.deleted && now - s.updatedAt > TOMBSTONE_TTL_MS));
}

export function markUsed(items: Snippet[], id: string, now = Date.now()): Snippet[] {
  return items.map((s) => (s.id === id ? { ...s, lastUsedAt: now, useCount: s.useCount + 1 } : s));
}

/** Drops malformed entries from storage. */
export function sanitizeSnippets(value: unknown): Snippet[] {
  if (!Array.isArray(value)) return [];
  const out: Snippet[] = [];
  for (const v of value) {
    if (!v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    const deleted = o.deleted === true;
    if (typeof o.id !== "string" || (!deleted && typeof o.content !== "string")) continue;
    const createdAt = typeof o.createdAt === "number" ? o.createdAt : 0;
    const snippet: Snippet = {
      // UUIDs from iOS are upper case; the gateway stores them lower case.
      id: o.id.toLowerCase(),
      title: !deleted && typeof o.title === "string" ? o.title : "",
      content: deleted ? "" : String(o.content),
      pinned: !deleted && o.pinned === true,
      createdAt,
      lastUsedAt: typeof o.lastUsedAt === "number" ? o.lastUsedAt : null,
      useCount: typeof o.useCount === "number" ? o.useCount : 0,
      updatedAt: typeof o.updatedAt === "number" ? o.updatedAt : createdAt,
    };
    if (deleted) snippet.deleted = true;
    out.push(snippet);
  }
  return out;
}
