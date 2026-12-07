// Connects the snippet library (and other insert sources) with open terminal panels: a terminal registers the
// input handler of its pane, so "insert" lands in its composer (line mode) or is typed (live mode). Without an open
// terminal the caller falls back to sending directly.

export interface PaneInputHandler {
  /** Insert without submitting (composer in line mode, typed in live mode). */
  insert(text: string): void;
  /** Submit (prompt for agents, else text + Enter). */
  send(text: string): Promise<void>;
}

const handlers = new Map<string, PaneInputHandler[]>();

/** Registers a handler for "session|paneId"; returns the unregister function. Last registered wins. */
export function registerPaneInput(key: string, handler: PaneInputHandler): () => void {
  handlers.set(key, [...(handlers.get(key) ?? []), handler]);
  return () => {
    const rest = (handlers.get(key) ?? []).filter((h) => h !== handler);
    if (rest.length) handlers.set(key, rest);
    else handlers.delete(key);
  };
}

export function paneInputHandler(key: string): PaneInputHandler | undefined {
  return handlers.get(key)?.at(-1);
}
