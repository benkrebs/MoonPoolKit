// Snippet library of MoonPool Web. With a gateway that has the feature `snippets`, the library is the gateway's –
// shared with the iOS app and the Mac app: the first sync after each (re)connect sends all local records (this also
// migrates the snippets that used to live only in this browser), later ones only the changed records; the gateway
// answers with the merged library and announces changes of other devices as `{type: "snippets"}`.
// localStorage stays as offline cache; without the feature it is the only store (as before).

import { computed, effect, signal } from "@preact/signals";
import { post } from "../api/http.ts";
import { socket } from "../api/socket.ts";
import { deleteSnippet, editSnippet, markUsed, mergeSnippets, newSnippet, sanitizeSnippets, type Snippet } from "../lib/snippets-model.ts";
import { connection, features } from "./store.ts";

const STORAGE_KEY = "moonpool.web.snippets";

export type SnippetSync = "local" | "syncing" | "synced" | "error";

function loadLocal(): Snippet[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw === null ? [] : sanitizeSnippets(JSON.parse(raw));
  } catch {
    return [];
  }
}

const records = signal<Snippet[]>(loadLocal());
/** Visible snippets (no tombstones). */
export const snippets = computed(() => records.value.filter((s) => !s.deleted));
export const snippetSync = signal<SnippetSync>("local");

/** Local changes not yet confirmed by the gateway: id → change counter. */
const dirty = new Map<string, number>();
let inflight: Promise<void> | null = null;
let again = false;
let sendAll = true;

const shared = (): boolean => features.value.has("snippets") && connection.value === "open";

function commit(next: Snippet[], changed: string[]): void {
  records.value = next;
  for (const id of changed) dirty.set(id, (dirty.get(id) ?? 0) + 1);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // storage full / disabled – the gateway still has it
  }
  void syncSnippets();
}

/** Sends local changes (all records on the first run after a connect) and takes over the merged library. */
export function syncSnippets(): Promise<void> {
  if (!shared()) {
    snippetSync.value = "local";
    return Promise.resolve();
  }
  if (inflight) {
    again = true;
    return inflight;
  }
  inflight = (async () => {
    do {
      again = false;
      const all = sendAll;
      const send = all ? records.value : records.value.filter((s) => dirty.has(s.id));
      const sent = new Map(send.map((s) => [s.id, dirty.get(s.id) ?? 0]));
      snippetSync.value = "syncing";
      try {
        const res = await post<{ snippets: unknown }>("/api/snippets/sync", { snippets: send });
        sendAll = false;
        for (const [id, counter] of sent) if (dirty.get(id) === counter) dirty.delete(id);
        // Edits made while the request was on its way stay on top.
        const pending = records.value.filter((s) => dirty.has(s.id));
        records.value = mergeSnippets(sanitizeSnippets(res.snippets), pending);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(records.value));
        snippetSync.value = "synced";
      } catch {
        snippetSync.value = "error";
        break;
      }
    } while (again);
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

let started = false;

/** Called once by the workbench: syncs after every (re)connect and when another device changed the library. */
export function startSnippetSync(): void {
  if (started) return;
  started = true;
  effect(() => {
    if (shared()) {
      sendAll = true;
      void syncSnippets();
    } else if (!features.value.has("snippets")) {
      snippetSync.value = "local";
    }
  });
  socket.onMessage((msg) => {
    if (msg.type === "snippets") void syncSnippets();
  });
  // Another tab of this browser.
  window.addEventListener("storage", (e) => {
    if (e.key === STORAGE_KEY && !shared()) records.value = loadLocal();
  });
}

export function addSnippet(content: string, title = "", pinned = false): Snippet {
  const s = { ...newSnippet(content, title), pinned };
  commit([...records.value, s], [s.id]);
  return s;
}

export function updateSnippet(id: string, changes: Partial<Pick<Snippet, "title" | "content" | "pinned">>): void {
  commit(editSnippet(records.value, id, changes), [id]);
}

export function removeSnippet(id: string): void {
  commit(deleteSnippet(records.value, id), [id]);
}

export function recordSnippetUse(id: string): void {
  commit(markUsed(records.value, id), [id]);
}
