// Anfragen: searchable, sortable request table with infinite scroll and a detail side panel (breakdown, cumulative
// cost timeline, model calls, linked commit) – parity with iOS HistoryRequestsList / HistoryRequestDetailView.

import { ArrowDown, ArrowUp, BadgeCheck, Bot, Database, FolderOpen, GitBranch, MessageSquareText, Search, Users, X, Zap } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { fmtCompact, fmtDateTime, fmtNumber, tr } from "../../i18n.ts";
import { shortModel, sumTokens } from "../../lib/stats.ts";
import { openFolder, openGit } from "../../shell/actions.ts";
import { Button, ErrorBox, IconButton, Input, Segmented, Spinner } from "../../ui/controls.tsx";
import { useAsync, useDebounced } from "../../ui/hooks.ts";
import { CompositionBar, LineChart, RankRow } from "./charts.tsx";
import { Card, Kpi, Loading, Placeholder } from "./parts.tsx";
import { COLORS, TOKEN_COLORS, historyGet, kindColor, kindLabel, providerColor, providerName, usd } from "./style.ts";
import type { HistoryRequest, RequestDetail, RequestsPage, StatsFilter } from "./types.ts";

type Sort = "recent" | "cost" | "tokens";

const dayTime: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };

function duration(ms: number): string {
  const s = Math.max(0, ms / 1000);
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  return `${fmtNumber(s / 3600, 1)} h`;
}

function context(r: { workspace: string | null; tab: string | null; project_name: string | null }): string {
  return [r.workspace ?? r.project_name, r.tab].filter(Boolean).join(" › ");
}

/** Compact request item (overview "most expensive" list). */
export function RequestRow({ request: r, onClick }: { request: HistoryRequest; onClick: () => void }) {
  const ctx = context(r);
  return (
    <button type="button" class="mp-stats-reqrow" onClick={onClick}>
      <div class="mp-stats-reqrow__meta">
        <Bot size={12} />
        <span>{fmtDateTime(r.started_at, dayTime)}</span>
        {ctx ? <span class="mp-stats-reqrow__ctx truncate">· {ctx}</span> : null}
        <span class="grow" />
        <b class="num mp-stats-cost">{usd(r.cost)}</b>
      </div>
      <div class="mp-stats-reqrow__prompt">{r.prompt ?? r.title ?? tr("(ohne Text)", "(no text)")}</div>
      <TokenLine r={r} />
    </button>
  );
}

function TokenLine({ r }: { r: HistoryRequest }) {
  return (
    <div class="mp-stats-tokline">
      <span style={{ color: TOKEN_COLORS.input }} title="Input + Cache write">
        <ArrowDown size={10} strokeWidth={3} />
        {fmtCompact(r.input + r.cache_write)}
      </span>
      <span style={{ color: TOKEN_COLORS.output }} title="Output">
        <ArrowUp size={10} strokeWidth={3} />
        {fmtCompact(r.output)}
      </span>
      <span style={{ color: TOKEN_COLORS.cache_read }} title={tr("Cache gelesen", "Cache read")}>
        <Database size={10} strokeWidth={2.6} />
        {fmtCompact(r.cache_read)}
      </span>
      {r.sub_messages > 0 ? (
        <span style={{ color: COLORS.tide }} title={tr("Subagenten-Aufrufe", "Subagent calls")}>
          <Users size={10} strokeWidth={2.6} />
          {r.sub_messages}
        </span>
      ) : null}
    </div>
  );
}

export function RequestsSection({ range, filter, reload, selected, onSelect }: { range: { from: number; to: number }; filter: StatsFilter; reload: number; selected: number | null; onSelect: (id: number | null) => void }) {
  const [sort, setSort] = useState<Sort>("recent");
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim(), 300);
  const [items, setItems] = useState<HistoryRequest[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const gen = useRef(0);
  const sentinel = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const key = JSON.stringify([range, filter, sort, q, reload]);

  const load = (reset: boolean): void => {
    const g = reset ? ++gen.current : gen.current;
    setLoading(true);
    const offset = reset ? 0 : items.length;
    historyGet<RequestsPage>("requests", range, filter, { sort, q: q || undefined, offset, limit: 60 }).then(
      (page) => {
        if (g !== gen.current) return;
        setItems((prev) => (reset ? page.requests : [...prev, ...page.requests]));
        setHasMore(page.has_more);
        setError(null);
        setLoading(false);
      },
      (e: unknown) => {
        if (g !== gen.current) return;
        setError(e);
        setLoading(false);
      },
    );
  };

  useEffect(() => load(true), [key]);

  // Infinite scroll: load the next page when the sentinel scrolls into view.
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore || loading) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) load(false);
    });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, loading, items.length]);

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && selected !== null) {
      onSelect(null);
      e.preventDefault();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const idx = items.findIndex((r) => r.id === selected);
    const next = e.key === "ArrowDown" ? Math.min(items.length - 1, idx + 1) : Math.max(0, idx - 1);
    const r = items[next];
    if (r) {
      onSelect(r.id);
      tableRef.current?.querySelector(`[data-id="${r.id}"]`)?.scrollIntoView({ block: "nearest" });
    }
  };

  return (
    <div class={`mp-stats-split ${selected !== null ? "has-detail" : ""}`}>
      <div class="mp-stats-split__main">
        <div class="mp-stats-reqbar">
          <Input icon={Search} class="grow" value={search} onValue={setSearch} placeholder={tr("Prompt durchsuchen …", "Search prompts …")} />
          <Segmented
            size="sm"
            value={sort}
            options={[
              { value: "recent", label: tr("Neueste", "Newest") },
              { value: "cost", label: tr("Teuerste", "Most expensive") },
              { value: "tokens", label: tr("Meiste Tokens", "Most tokens") },
            ]}
            onValue={setSort}
          />
        </div>
        <div class="mp-stats-tablewrap" ref={tableRef} tabIndex={0} onKeyDown={onKey}>
          {error && items.length === 0 ? <ErrorBox error={error} onRetry={() => load(true)} /> : null}
          {!loading && !error && items.length === 0 ? (
            <Placeholder icon={MessageSquareText} title={tr("Keine Anfragen", "No requests")}>
              {tr("Im Zeitraum gibt es keine Anfragen für diesen Filter.", "No requests for this filter in the range.")}
            </Placeholder>
          ) : null}
          {items.length > 0 ? (
            <table class="mp-table mp-stats-table">
              <thead>
                <tr>
                  <th>{tr("Zeit", "Time")}</th>
                  <th>{tr("Anfrage", "Request")}</th>
                  <th class="is-wide">{tr("Modelle", "Models")}</th>
                  <th class="num">Input</th>
                  <th class="num">Output</th>
                  <th class="num is-wide">Cache</th>
                  <th class="num">{tr("Kosten", "Cost")}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((r) => (
                  <tr key={r.id} data-id={r.id} class={r.id === selected ? "is-selected" : ""} onClick={() => onSelect(r.id === selected ? null : r.id)}>
                    <td class="mp-stats-nowrap muted">{fmtDateTime(r.started_at, dayTime)}</td>
                    <td class="mp-stats-prompt-cell">
                      <div class="mp-stats-prompt truncate">{r.prompt ?? r.title ?? tr("(ohne Text)", "(no text)")}</div>
                      <small class="truncate">
                        {r.agent}
                        {context(r) ? ` · ${context(r)}` : ""}
                        {r.sub_messages > 0 ? ` · ${r.sub_messages} sub` : ""}
                        {r.commit ? (
                          <span class="mp-stats-commitref">
                            {" "}
                            · <BadgeCheck size={10} /> {r.commit.sha.slice(0, 7)}
                          </span>
                        ) : null}
                      </small>
                    </td>
                    <td class="is-wide">
                      <div class="mp-stats-models">
                        {r.providers.map((p) => (
                          <i key={p} style={{ background: providerColor(p) }} title={providerName(p)} />
                        ))}
                        <span class="truncate">{r.models.map(shortModel).join(", ")}</span>
                      </div>
                    </td>
                    <td class="num">{fmtCompact(r.input + r.cache_write)}</td>
                    <td class="num">{fmtCompact(r.output)}</td>
                    <td class="num is-wide">{fmtCompact(r.cache_read)}</td>
                    <td class="num mp-stats-cost">{usd(r.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <div ref={sentinel} class="mp-stats-sentinel">
            {loading ? <Spinner size={16} /> : hasMore ? null : items.length > 0 ? <span class="faint">{tr(`${items.length} Anfragen`, `${items.length} requests`)}</span> : null}
          </div>
        </div>
      </div>
      {selected !== null ? (
        <aside class="mp-stats-split__detail">
          <RequestDetailView id={selected} onClose={() => onSelect(null)} />
        </aside>
      ) : null}
    </div>
  );
}

export function RequestDetailView({ id, onClose }: { id: number; onClose: () => void }) {
  const { data: d, error, loading, reload } = useAsync((signal) => historyGet<RequestDetail>("request", null, undefined, { id }, signal), [id]);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => setShowAll(false), [id]);
  return (
    <div class="mp-stats-detail">
      <header class="mp-stats-detail__head">
        <MessageSquareText size={14} />
        <b class="grow">{tr("Anfrage", "Request")} #{id}</b>
        <IconButton size="sm" icon={X} label={tr("Schließen (Esc)", "Close (Esc)")} onClick={onClose} />
      </header>
      <div class="mp-stats-detail__body">
        {error ? <ErrorBox error={error} onRetry={reload} /> : null}
        {!d && loading ? <Loading /> : null}
        {d && d.id === id ? <DetailContent d={d} showAll={showAll} onShowAll={() => setShowAll(true)} /> : null}
      </div>
    </div>
  );
}

function DetailContent({ d, showAll, onShowAll }: { d: RequestDetail; showAll: boolean; onShowAll: () => void }) {
  const totals = sumTokens(d.messages);
  let running = 0;
  const cumulative: [number, number][] = d.messages.map((m) => {
    running += m.cost;
    return [m.ts, running];
  });
  const x0 = d.messages[0]?.ts ?? d.started_at;
  const x1 = Math.max(x0 + 1000, d.messages[d.messages.length - 1]?.ts ?? d.ended_at);
  const topCost = Math.max(0.0001, ...d.breakdown.map((b) => b.cost));
  const shown = showAll ? d.messages : d.messages.slice(0, 150);
  return (
    <>
      <Card>
        <div class="mp-stats-detail__prompt">{d.prompt ?? tr("(ohne Text)", "(no text)")}</div>
        {d.title ? <div class="muted mp-stats-detail__title">{d.title}</div> : null}
        <div class="mp-stats-detail__ctx">
          <Bot size={12} /> {[d.agent, d.workspace, d.tab, d.project_name].filter(Boolean).join(" › ")}
        </div>
        <div class="faint">
          {fmtDateTime(d.started_at, dayTime)} · {duration(d.ended_at - d.started_at)}
        </div>
        {d.project ? (
          <div class="row mp-stats-detail__actions">
            <Button size="sm" variant="subtle" icon={FolderOpen} onClick={() => openFolder(d.project!)}>
              {tr("Ordner öffnen", "Open folder")}
            </Button>
            <Button size="sm" variant="subtle" icon={GitBranch} onClick={() => openGit(d.project!)}>
              Git
            </Button>
          </div>
        ) : null}
      </Card>
      <Card title={tr("Verbrauch", "Usage")} icon={Zap} tint={COLORS.foam}>
        <div class="mp-stats-kpis is-compact">
          <Kpi value={fmtCompact(totals.total)} caption="Tokens" />
          <Kpi value={usd(totals.cost)} caption={tr("API-Gegenwert", "API value")} tint={COLORS.foam} />
          <Kpi value={fmtNumber(d.messages.length)} caption={tr("Modellaufrufe", "Model calls")} />
        </div>
        <CompositionBar tokens={totals} />
      </Card>
      {d.messages.length > 1 ? (
        <Card title={tr("Ablauf", "Timeline")} icon={Zap} subtitle={tr("Kosten kumuliert, Punkte = Modellaufrufe", "Cumulative cost, dots = model calls")}>
          <LineChart
            height={150}
            x0={x0}
            x1={x1}
            yMax={Math.max(0.0001, running) * 1.1}
            series={[{ points: cumulative, color: COLORS.foam, area: true, dots: d.messages.map((m) => ({ color: kindColor(m.kind) })) }]}
            format={(v) => usd(v)}
            timeLabel={(t) => fmtDateTime(t, { hour: "2-digit", minute: "2-digit" })}
            tipTime={(t) => fmtDateTime(t, { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
          />
          <div class="mp-stats-legend">
            {["main", "sub", "side"].map((k) => (
              <span key={k} class="mp-stats-legend__item is-static">
                <i style={{ background: kindColor(k), borderRadius: "50%" }} />
                {kindLabel(k)}
              </span>
            ))}
          </div>
        </Card>
      ) : null}
      <Card title={tr("Modelle & Agenten", "Models & agents")} icon={Bot} tint={COLORS.tide}>
        <div class="mp-stats-ranks">
          {d.breakdown.map((b) => (
            <RankRow
              key={`${b.provider}|${b.model}|${b.kind}`}
              title={shortModel(b.model)}
              subtitle={`${providerName(b.provider)} · ${kindLabel(b.kind)} · ${b.count}×`}
              value={b.cost}
              max={topCost}
              primary={usd(b.cost)}
              secondary={`In ${fmtCompact(b.input + b.cache_read + b.cache_write)} · Out ${fmtCompact(b.output)}`}
              color={providerColor(b.provider)}
            />
          ))}
        </div>
      </Card>
      {d.commit ? (
        <Card title="Commit" icon={BadgeCheck} tint={COLORS.done} subtitle={tr("nächster Commit im Repository nach der Anfrage", "next commit in the repository after the request")}>
          <div class="mp-stats-commitbox">
            <b>{d.commit.subject}</b>
            <span class="mono faint">
              {d.commit.sha.slice(0, 7)} · {fmtDateTime(d.commit.ts, dayTime)}
            </span>
            {d.project ? (
              <button type="button" class="mp-link" onClick={() => openGit(d.project!)}>
                {tr("In Git öffnen", "Open in Git")}
              </button>
            ) : null}
          </div>
        </Card>
      ) : null}
      <Card title={tr("Modellaufrufe", "Model calls")} icon={MessageSquareText}>
        <table class="mp-table mp-stats-table is-dense">
          <thead>
            <tr>
              <th>{tr("Zeit", "Time")}</th>
              <th>{tr("Modell", "Model")}</th>
              <th class="num">In</th>
              <th class="num">Out</th>
              <th class="num">Cache</th>
              <th class="num">{tr("Kosten", "Cost")}</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((m, i) => (
              <tr key={i}>
                <td class="mp-stats-nowrap muted">{fmtDateTime(m.ts, { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</td>
                <td>
                  <div class="mp-stats-models">
                    <i style={{ background: kindColor(m.kind) }} title={kindLabel(m.kind)} />
                    <span class="truncate">
                      {shortModel(m.model)}
                      {m.subagent ? <small class="faint"> · {m.subagent}</small> : null}
                    </span>
                  </div>
                </td>
                <td class="num">{fmtCompact(m.input + m.cache_write)}</td>
                <td class="num">{fmtCompact(m.output)}</td>
                <td class="num">{fmtCompact(m.cache_read)}</td>
                <td class="num">{usd(m.cost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!showAll && d.messages.length > shown.length ? (
          <Button size="sm" variant="ghost" onClick={onShowAll}>
            {tr(`Alle ${d.messages.length} anzeigen`, `Show all ${d.messages.length}`)}
          </Button>
        ) : null}
      </Card>
    </>
  );
}
