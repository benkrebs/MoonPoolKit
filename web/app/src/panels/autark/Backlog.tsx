// Multi-select of the project's Backlog/Ready issues (`GET /api/autark/backlog`); appends them to the queue.

import { CircleCheck, Circle, ExternalLink, ListPlus, Search } from "lucide-preact";
import { useEffect, useState } from "preact/hooks";
import { get } from "../../api/http.ts";
import { tr } from "../../i18n.ts";
import type { QueueItem } from "../../lib/autarkTime.ts";
import { Button, EmptyState, ErrorBox, Input, Pill, Spinner } from "../../ui/controls.tsx";
import { DialogFrame, openDialog } from "../../ui/overlay.tsx";
import { errorText } from "../feedback/common.tsx";
import type { Backlog, BacklogItem } from "./types.ts";

function Picker({ dir, queued, close }: { dir: string; queued: Set<number>; close: (v: QueueItem[] | undefined) => void }) {
  const [backlog, setBacklog] = useState<Backlog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<number[]>([]);
  const [anchor, setAnchor] = useState<number | null>(null);

  const load = (): void => {
    setError(null);
    get<Backlog>("/api/autark/backlog", { dir }).then(setBacklog, (e: unknown) => setError(errorText(e)));
  };
  useEffect(load, [dir]);

  const q = query.trim().toLowerCase();
  const items = (backlog?.items ?? []).filter((i) => !q || `${i.number} ${i.title} ${(i.labels ?? []).join(" ")} ${i.status ?? ""}`.toLowerCase().includes(q));
  const free = items.filter((i) => !queued.has(i.number));

  const toggle = (item: BacklogItem, e: MouseEvent): void => {
    if (queued.has(item.number)) return;
    if (e.shiftKey && anchor !== null) {
      const a = items.findIndex((i) => i.number === anchor);
      const b = items.findIndex((i) => i.number === item.number);
      const range = items.slice(Math.min(a, b), Math.max(a, b) + 1).filter((i) => !queued.has(i.number)).map((i) => i.number);
      setSelection((s) => [...s, ...range.filter((n) => !s.includes(n))]);
    } else {
      setSelection((s) => (s.includes(item.number) ? s.filter((n) => n !== item.number) : [...s, item.number]));
    }
    setAnchor(item.number);
  };

  const add = (): void => {
    const byNumber = new Map((backlog?.items ?? []).map((i) => [i.number, i]));
    close(selection.map((n) => byNumber.get(n)).filter((i): i is BacklogItem => !!i).map((i) => ({ number: i.number, title: i.title })));
  };

  return (
    <DialogFrame
      title={backlog?.project ? tr(`Backlog · Board „${backlog.project.title}“`, `Backlog · board “${backlog.project.title}”`) : tr("Backlog · offene Issues", "Backlog · open issues")}
      icon={ListPlus}
      onClose={() => close(undefined)}
      footer={
        <>
          <Button variant="ghost" disabled={free.length === 0} onClick={() => setSelection(selection.length === free.length ? [] : free.map((i) => i.number))}>
            {selection.length === free.length && free.length > 0 ? tr("Keine", "None") : tr("Alle", "All")}
          </Button>
          <span class="mp-spacer" />
          <Button variant="ghost" onClick={() => close(undefined)}>
            {tr("Abbrechen", "Cancel")}
          </Button>
          <Button variant="primary" disabled={selection.length === 0} onClick={add}>
            {selection.length === 0 ? tr("Hinzufügen", "Add") : tr(`Hinzufügen (${selection.length})`, `Add (${selection.length})`)}
          </Button>
        </>
      }
    >
      <Input icon={Search} value={query} onValue={setQuery} placeholder={tr("Issues durchsuchen", "Search issues")} autoFocus />
      {error ? <ErrorBox error={error} onRetry={load} /> : null}
      {!backlog && !error ? (
        <div class="mp-autark-loading">
          <Spinner /> <span class="muted">{tr("Backlog wird geladen …", "Loading backlog …")}</span>
        </div>
      ) : null}
      {backlog && items.length === 0 ? <EmptyState title={backlog.items.length === 0 ? tr("Keine offenen Issues im Backlog.", "No open issues in the backlog.") : tr("Keine Treffer.", "No matches.")} /> : null}
      <ul class="mp-autark-backlog">
        {items.map((item) => {
          const isQueued = queued.has(item.number);
          const order = selection.indexOf(item.number);
          return (
            <li key={item.number} class={`${isQueued ? "is-queued" : ""} ${order >= 0 ? "is-selected" : ""}`} onClick={(e) => toggle(item, e)}>
              {isQueued ? <CircleCheck size={16} class="faint" /> : order >= 0 ? <span class="mp-autark-backlog__order">{order + 1}</span> : <Circle size={16} class="faint" />}
              <div class="grow">
                <div class="mp-autark-backlog__title">{item.title}</div>
                <div class="row mp-autark-backlog__meta">
                  <span class="mono faint">#{item.number}</span>
                  {item.status ? <Pill tone={item.status === "Ready" ? "success" : "neutral"}>{item.status}</Pill> : null}
                  {(item.labels ?? []).slice(0, 4).map((l) => (
                    <Pill key={l} tone="info">
                      {l}
                    </Pill>
                  ))}
                  {isQueued ? <span class="faint">{tr("in Warteschlange", "queued")}</span> : null}
                </div>
              </div>
              {item.url ? (
                <a class="mp-iconbtn mp-iconbtn--sm mp-btn--ghost" href={item.url} target="_blank" rel="noreferrer noopener" title={tr("Auf GitHub öffnen", "Open on GitHub")} onClick={(e) => e.stopPropagation()}>
                  <ExternalLink size={14} />
                </a>
              ) : null}
            </li>
          );
        })}
      </ul>
    </DialogFrame>
  );
}

export function pickBacklog(dir: string, queued: Set<number>): Promise<QueueItem[] | undefined> {
  return openDialog<QueueItem[]>((close) => <Picker dir={dir} queued={queued} close={close} />, { wide: true });
}
