// Live connection to the gateway through the web service's /ws proxy. Keeps the global store current, multiplexes
// pane watches and preview subscriptions of all panels, and restores them after a reconnect.

import { batch } from "@preact/signals";
import { lang } from "../i18n.ts";
import { connection, hello, notices, paneStats, previews, sessions, snapshots, type Notices } from "../state/store.ts";
import { ApiError, get, sessionLost } from "./http.ts";
import type { Hello, PaneStats, PreviewMessage, ScreenFrame, SessionSummary, Snapshot } from "./types.ts";

type Op = Record<string, unknown> & { op: string };

interface Pending {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: number;
}

interface Watcher {
  onFrame: (frame: ScreenFrame) => void;
  onGone?: () => void;
}

const REQUEST_TIMEOUT_MS = 60_000;
const PING_INTERVAL_MS = 20_000;
const PING_TIMEOUT_MS = 8_000;

class GatewaySocket {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  /** "session|pane" → watchers; the gateway gets one watch per pane while at least one watcher exists. */
  private readonly watchers = new Map<string, Set<Watcher>>();
  /** owner → session → pane ids; the union per session is sent as the connection's preview set. */
  private readonly previewOwners = new Map<string, Map<string, { ids: string[]; lines: number }>>();
  private readonly listeners = new Set<(msg: Record<string, unknown>) => void>();
  private reconnectDelay = 500;
  private reconnectTimer: number | undefined;
  private pingTimer: number | undefined;
  private stopped = true;

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
    document.addEventListener("visibilitychange", this.onVisible);
    window.addEventListener("online", this.onVisible);
  }

  stop(): void {
    this.stopped = true;
    document.removeEventListener("visibilitychange", this.onVisible);
    window.removeEventListener("online", this.onVisible);
    clearTimeout(this.reconnectTimer);
    this.ws?.close(1000);
    this.ws = null;
  }

  private readonly onVisible = (): void => {
    if (document.hidden || this.stopped) return;
    if (!this.ws || this.ws.readyState === WebSocket.CLOSED) {
      this.reconnectDelay = 500;
      this.connect();
    }
  };

  private connect(): void {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    connection.value = "connecting";
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?lang=${lang.value}`;
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      connection.value = "open";
      this.reconnectDelay = 500;
      this.resubscribe();
      this.startPing();
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws || typeof e.data !== "string") return;
      try {
        this.dispatch(JSON.parse(e.data) as Record<string, unknown>);
      } catch (err) {
        console.warn("moonpool: bad ws message", err);
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      connection.value = "closed";
      clearInterval(this.pingTimer);
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new ApiError(0, "ws_closed", "connection closed"));
      }
      this.pending.clear();
      if (!this.stopped) void this.scheduleReconnect();
    };
  }

  private async scheduleReconnect(): Promise<void> {
    // A refused upgrade looks like any other close: ask the web service whether the session is still valid.
    try {
      const state = await get<{ stage: string }>("/auth/state");
      if (state.stage !== "ok") {
        sessionLost.value = true;
        return;
      }
    } catch {
      // web service unreachable: keep retrying
    }
    if (this.stopped) return;
    const jitter = Math.random() * 0.3 * this.reconnectDelay;
    this.reconnectTimer = window.setTimeout(() => this.connect(), this.reconnectDelay + jitter);
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 5_000);
  }

  private startPing(): void {
    clearInterval(this.pingTimer);
    this.pingTimer = window.setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const timeout = window.setTimeout(() => ws.close(4000, "ping timeout"), PING_TIMEOUT_MS);
      this.request({ op: "ping" }).then(
        () => clearTimeout(timeout),
        () => clearTimeout(timeout),
      );
    }, PING_INTERVAL_MS);
  }

  private resubscribe(): void {
    for (const key of this.watchers.keys()) {
      const [session, paneId] = splitKey(key);
      this.send({ op: "watch", session, pane_id: paneId });
    }
    for (const session of this.previewSessions()) this.flushPreviews(session);
  }

  private dispatch(msg: Record<string, unknown>): void {
    switch (msg.type) {
      case "hello": {
        const h = msg as unknown as Hello;
        batch(() => {
          hello.value = h;
          applySessions(h.sessions);
        });
        break;
      }
      case "sessions":
        applySessions(msg.sessions as SessionSummary[]);
        break;
      case "snapshot":
        snapshots.value = { ...snapshots.value, [msg.session as string]: msg.snapshot as Snapshot };
        break;
      case "stats": {
        const session = msg.session as string;
        const delta = msg.panes as Record<string, PaneStats | null>;
        const current = msg.full ? {} : { ...(paneStats.value[session] ?? {}) };
        for (const [id, value] of Object.entries(delta)) {
          if (value === null) delete current[id];
          else current[id] = value;
        }
        paneStats.value = { ...paneStats.value, [session]: current };
        break;
      }
      case "preview": {
        const p = msg as unknown as PreviewMessage;
        previews.value = { ...previews.value, [`${p.session}|${p.pane_id}`]: p.lines };
        break;
      }
      case "screen": {
        const frame = msg as unknown as ScreenFrame;
        for (const w of this.watchers.get(`${frame.session}|${frame.pane_id}`) ?? []) w.onFrame(frame);
        break;
      }
      case "pane_gone": {
        const key = `${msg.session as string}|${msg.pane_id as string}`;
        for (const w of this.watchers.get(key) ?? []) w.onGone?.();
        break;
      }
      case "notices":
        notices.value = msg as unknown as Notices;
        break;
      case "reply": {
        const id = msg.id as number | undefined;
        const p = id === undefined ? undefined : this.pending.get(id);
        if (!p) break;
        this.pending.delete(id!);
        clearTimeout(p.timer);
        if (msg.ok) p.resolve(msg.result);
        else {
          const e = (msg.error ?? {}) as Record<string, unknown>;
          p.reject(new ApiError(0, String(e.code ?? "error"), String(e.message ?? "error"), e));
        }
        break;
      }
    }
    for (const l of this.listeners) l(msg);
  }

  /** Fire-and-forget op (errors of ops without id are ignored by the gateway reply). */
  send(op: Op): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(op));
    return true;
  }

  /** Op with reply; rejects with ApiError (`ws_closed` when not connected). */
  request<T = unknown>(op: Op, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    if (this.ws?.readyState !== WebSocket.OPEN) {
      reject(new ApiError(0, "ws_closed", "not connected"));
      return promise;
    }
    const id = this.nextId++;
    const timer = window.setTimeout(() => {
      this.pending.delete(id);
      reject(new ApiError(0, "timeout", "timeout"));
    }, timeoutMs);
    this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
    this.ws.send(JSON.stringify({ ...op, id }));
    return promise;
  }

  /** Raw message listener (all server messages); returns an unsubscribe function. */
  onMessage(listener: (msg: Record<string, unknown>) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Live screen frames of one pane. The first frame after (re)subscribing is `full`. */
  watch(session: string, paneId: string, watcher: Watcher): () => void {
    const key = `${session}|${paneId}`;
    let set = this.watchers.get(key);
    if (!set) {
      set = new Set();
      this.watchers.set(key, set);
      this.send({ op: "watch", session, pane_id: paneId });
    } else {
      // A second viewer needs a full frame too: re-watch makes the gateway send one.
      this.send({ op: "watch", session, pane_id: paneId });
    }
    set.add(watcher);
    return () => {
      const current = this.watchers.get(key);
      if (!current) return;
      current.delete(watcher);
      if (current.size === 0) {
        this.watchers.delete(key);
        this.send({ op: "unwatch", session, pane_id: paneId });
      }
    };
  }

  /** Declares the panes whose preview lines `owner` wants (replaces its previous set; `[]` removes it). */
  setPreviews(owner: string, session: string, paneIds: string[], lines = 5): void {
    let sets = this.previewOwners.get(owner);
    if (!sets) {
      sets = new Map();
      this.previewOwners.set(owner, sets);
    }
    if (paneIds.length === 0) sets.delete(session);
    else sets.set(session, { ids: paneIds, lines });
    this.flushPreviews(session);
  }

  clearPreviews(owner: string): void {
    const sets = this.previewOwners.get(owner);
    if (!sets) return;
    this.previewOwners.delete(owner);
    for (const session of sets.keys()) this.flushPreviews(session);
  }

  private previewSessions(): Set<string> {
    const out = new Set<string>();
    for (const sets of this.previewOwners.values()) for (const s of sets.keys()) out.add(s);
    return out;
  }

  private flushPreviews(session: string): void {
    const ids = new Set<string>();
    let lines = 1;
    for (const sets of this.previewOwners.values()) {
      const entry = sets.get(session);
      if (!entry) continue;
      for (const id of entry.ids) ids.add(id);
      lines = Math.max(lines, entry.lines);
    }
    this.send({ op: "previews", session, pane_ids: [...ids], lines: Math.min(12, lines) });
  }
}

function splitKey(key: string): [string, string] {
  const i = key.indexOf("|");
  return [key.slice(0, i), key.slice(i + 1)];
}

function applySessions(list: SessionSummary[]): void {
  sessions.value = list;
  const names = new Set(list.map((s) => s.name));
  const snaps = Object.fromEntries(Object.entries(snapshots.value).filter(([name]) => names.has(name)));
  if (Object.keys(snaps).length !== Object.keys(snapshots.value).length) snapshots.value = snaps;
}

export const socket = new GatewaySocket();

/** herdr RPC through the gateway's `call` op (e.g. `tab.create`, `workspace.create`, `pane.close`). */
export function herdrCall<T = unknown>(session: string, method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
  return socket.request<T>({ op: "call", session, method, params, ...(timeoutMs ? { timeout_ms: timeoutMs } : {}) });
}

/** Text or special keys into a pane (FIFO per pane in the gateway). Keys: herdr key names, e.g. "enter", "escape", "ctrl+c". */
export function sendInput(session: string, paneId: string, input: { text?: string; keys?: string[] }): Promise<unknown> {
  return socket.request({ op: "input", session, pane_id: paneId, ...input });
}

/** Prompt to the agent in a pane (typed + submitted by herdr); `agent_blocked` when it waits on a question. */
export function sendPrompt(session: string, paneId: string, text: string): Promise<unknown> {
  return socket.request({ op: "prompt", session, target: paneId, text });
}

/** Text of a pane (`source`: "visible" | "recent" | "recent_unwrapped"; `format` "text" | "ansi"). */
export function readPane(session: string, paneId: string, opts: { source?: string; lines?: number; format?: "text" | "ansi" } = {}): Promise<{ text: string; revision?: number }> {
  return socket.request({ op: "read", session, pane_id: paneId, source: opts.source ?? "recent_unwrapped", lines: opts.lines ?? 500, format: opts.format ?? "text" });
}
