// Snippet library model (iOS SnippetStore): sorting, search, display title. Pure; unit-tested with node:test.

export interface Snippet {
  id: string;
  title: string;
  content: string;
  pinned: boolean;
  /** epoch ms */
  createdAt: number;
  lastUsedAt: number | null;
  useCount: number;
}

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
  return { id, title, content, pinned: false, createdAt: now, lastUsedAt: null, useCount: 0 };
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
    if (typeof o.content !== "string" || typeof o.id !== "string") continue;
    out.push({
      id: o.id,
      title: typeof o.title === "string" ? o.title : "",
      content: o.content,
      pinned: o.pinned === true,
      createdAt: typeof o.createdAt === "number" ? o.createdAt : 0,
      lastUsedAt: typeof o.lastUsedAt === "number" ? o.lastUsedAt : null,
      useCount: typeof o.useCount === "number" ? o.useCount : 0,
    });
  }
  return out;
}
