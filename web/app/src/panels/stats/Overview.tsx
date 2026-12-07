// Überblick: KPIs with Δ, stacked time series by provider, provider share, forecast, heatmap, rankings, most
// expensive requests and insights (parity with iOS HistoryOverview, laid out as a dashboard grid).

import { Activity, Bolt, Building2, CalendarClock, Cpu, Crown, Database, Divide, Flame, Folder, Layers, Lightbulb, List, Sparkles, TrendingDown, TrendingUp, Users, Wand2 } from "lucide-preact";
import type { LucideIcon } from "lucide-preact";
import { useMemo, useState } from "preact/hooks";
import { fmtCompact, fmtDateTime, fmtNumber, fmtPercent, tr } from "../../i18n.ts";
import { DAY, HOUR, bucketTimes, cacheShare, pivotSeries, shortModel, trend, heatGrid, tzMinutes, type RangePreset } from "../../lib/stats.ts";
import { Button, Segmented } from "../../ui/controls.tsx";
import { CompositionBar, Donut, Heatmap, Legend, RankRow, StackedChart, TimeBars } from "./charts.tsx";
import { comparisonLabel } from "./filters.tsx";
import { Card, Kpi, Placeholder, TrendBadge } from "./parts.tsx";
import { RequestRow } from "./Requests.tsx";
import { COLORS, kindColor, kindLabel, metricFormat, metricLabel, metricValue, providerColor, providerName, usd, weekdayShort } from "./style.ts";
import type { Group, Ingest, Metric, Section, StatsFilter, Summary } from "./types.ts";

export function IngestBanner({ ingest }: { ingest: Ingest }) {
  const progress = ingest.total_bytes > 0 ? 1 - ingest.pending_bytes / ingest.total_bytes : 0;
  return (
    <div class="mp-stats-ingest">
      <Activity size={14} />
      <div class="grow">
        <b>{tr("Historie wird aufgebaut", "Building history")}</b>
        <span class="muted">
          {" "}
          · {fmtNumber(ingest.files)} {tr("Transkripte", "transcripts")} · {fmtNumber(ingest.pending_files)} {tr("ausstehend", "pending")}
        </span>
        <div class="mp-stats-ingest__bar">
          <span style={{ width: `${Math.max(2, progress * 100)}%` }} />
        </div>
      </div>
      <b class="num">{fmtPercent(progress)}</b>
    </div>
  );
}

function timeFormatter(bucket: number, from: number, to: number): { axis: (t: number) => string; tip: (t: number) => string } {
  if (bucket <= HOUR) {
    const multiDay = to - from > DAY + HOUR;
    return {
      axis: (t) => fmtDateTime(t, multiDay ? { weekday: "short", hour: "2-digit", minute: "2-digit" } : { hour: "2-digit", minute: "2-digit" }),
      tip: (t) => `${fmtDateTime(t, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} – ${fmtDateTime(t + bucket, { hour: "2-digit", minute: "2-digit" })}`,
    };
  }
  if (bucket <= DAY) {
    return { axis: (t) => fmtDateTime(t, { day: "numeric", month: "short" }), tip: (t) => fmtDateTime(t, { weekday: "long", day: "numeric", month: "long" }) };
  }
  return {
    axis: (t) => fmtDateTime(t, { day: "numeric", month: "short" }),
    tip: (t) => `${fmtDateTime(t, { day: "numeric", month: "short" })} – ${fmtDateTime(t + bucket - DAY, { day: "numeric", month: "short", year: "numeric" })}`,
  };
}

interface Insight {
  icon: LucideIcon;
  tint: string;
  title: string;
  detail: string;
}

function insights(s: Summary): Insight[] {
  const out: Insight[] = [];
  const t = s.totals;
  if (t.requests > 0) {
    out.push({
      icon: Divide,
      tint: COLORS.glow,
      title: tr(`Ø pro Anfrage: ${usd(t.cost / t.requests)}`, `Avg. per request: ${usd(t.cost / t.requests)}`),
      detail: tr(
        `${fmtCompact(t.total / t.requests)} Tokens, davon ${fmtCompact(t.output / t.requests)} Output, ${Math.round(t.messages / Math.max(1, t.requests))} Modellaufrufe.`,
        `${fmtCompact(t.total / t.requests)} tokens, ${fmtCompact(t.output / t.requests)} output, ${Math.round(t.messages / Math.max(1, t.requests))} model calls.`,
      ),
    });
  }
  const share = cacheShare(t);
  if (share > 0.5) {
    out.push({
      icon: Database,
      tint: COLORS.tide,
      title: tr(`${fmtPercent(share)} der Eingabe aus dem Cache`, `${fmtPercent(share)} of input from cache`),
      detail: tr(`${fmtCompact(t.cache_read)} Tokens wurden gelesen statt neu verarbeitet – Cache-Lesen kostet nur einen Bruchteil.`, `${fmtCompact(t.cache_read)} tokens were read instead of reprocessed – cache reads cost a fraction.`),
    });
  }
  const kindCost = Math.max(0.0001, s.by_kind.reduce((a, k) => a + k.cost, 0));
  const sub = s.by_kind.find((k) => k.kind === "sub");
  if (sub && sub.cost / kindCost > 0.25) {
    out.push({
      icon: Users,
      tint: COLORS.tide,
      title: tr(`Subagenten: ${fmtPercent(sub.cost / kindCost)} der Kosten`, `Subagents: ${fmtPercent(sub.cost / kindCost)} of cost`),
      detail: tr(`Parallel arbeitende Subagenten (Tasks) verbrauchten ${fmtCompact(sub.total)} Tokens.`, `Parallel subagents (tasks) used ${fmtCompact(sub.total)} tokens.`),
    });
  }
  const topWs = s.by_workspace[0];
  if (topWs?.workspace && s.by_workspace.length > 1 && t.cost > 0) {
    out.push({
      icon: Crown,
      tint: COLORS.foam,
      title: tr(`${topWs.workspace} führt mit ${fmtPercent(topWs.cost / t.cost)}`, `${topWs.workspace} leads with ${fmtPercent(topWs.cost / t.cost)}`),
      detail: tr(`${usd(topWs.cost)} API-Gegenwert in ${topWs.requests} Anfragen.`, `${usd(topWs.cost)} API value in ${topWs.requests} requests.`),
    });
  }
  if (s.range.bucket_ms >= DAY) {
    const byDay = new Map<number, { total: number; cost: number }>();
    for (const p of s.series) {
      const d = byDay.get(p.t) ?? { total: 0, cost: 0 };
      d.total += p.total;
      d.cost += p.cost;
      byDay.set(p.t, d);
    }
    const best = [...byDay.entries()].sort((a, b) => b[1].total - a[1].total)[0];
    if (best) {
      out.push({
        icon: TrendingUp,
        tint: COLORS.glow,
        title: tr(`Stärkster ${s.range.bucket_ms > DAY ? "Zeitraum" : "Tag"}: ${fmtDateTime(best[0], { weekday: "long", day: "numeric", month: "long" })}`, `Busiest ${s.range.bucket_ms > DAY ? "period" : "day"}: ${fmtDateTime(best[0], { weekday: "long", day: "numeric", month: "long" })}`),
        detail: `${fmtCompact(best[1].total)} Tokens · ${usd(best[1].cost)}`,
      });
    }
  }
  const f = s.forecast;
  if (f.prev7.total > 0) {
    const change = (f.last7.total - f.prev7.total) / f.prev7.total;
    if (Math.abs(change) > 0.3) {
      out.push({
        icon: change > 0 ? TrendingUp : TrendingDown,
        tint: change > 0 ? COLORS.foam : COLORS.done,
        title: change > 0 ? tr("Verbrauch zieht an", "Usage is picking up") : tr("Ruhigere Woche", "Quieter week"),
        detail: tr(`Letzte 7 Tage ${trend(f.last7.total, f.prev7.total)?.text ?? ""} ggü. den 7 Tagen davor.`, `Last 7 days ${trend(f.last7.total, f.prev7.total)?.text ?? ""} vs. the 7 days before.`),
      });
    }
  }
  const topModel = s.by_model[0];
  if (topModel?.model && t.cost > 0 && topModel.cost / t.cost > 0.6) {
    out.push({
      icon: Cpu,
      tint: providerColor(topModel.provider),
      title: tr(`${shortModel(topModel.model)} dominiert`, `${shortModel(topModel.model)} dominates`),
      detail: tr(`${fmtPercent(topModel.cost / t.cost)} der Kosten – günstigere Modelle für Nebenrollen (commit, tiny) lohnen sich.`, `${fmtPercent(topModel.cost / t.cost)} of cost – cheaper models for side roles (commit, tiny) pay off.`),
    });
  }
  return out;
}

export function Overview({
  summary,
  previous,
  preset,
  compare,
  filter,
  onFilter,
  onZoom,
  onOpenRequest,
  onShowSection,
}: {
  summary: Summary;
  previous: Summary | undefined;
  preset: RangePreset;
  compare: boolean;
  filter: StatsFilter;
  onFilter: (f: StatsFilter) => void;
  onZoom: (from: number, to: number) => void;
  onOpenRequest: (id: number) => void;
  onShowSection: (s: Section) => void;
}) {
  const [metric, setMetric] = useState<Metric>("tokens");
  const [mode, setMode] = useState<"bars" | "area">("bars");
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const s = summary;
  const t = s.totals;
  const p = s.previous;
  const showTrend = compare && preset !== "all";
  const cmpLabel = comparisonLabel(preset);
  const tzMs = tzMinutes() * 60_000;

  const pivot = useMemo(() => {
    // "All" may start at 1970 until the first message date is known: begin at the first bucket with data.
    const start = preset === "all" && s.series.length > 0 ? Math.max(s.range.from, Math.min(...s.series.map((pt) => pt.t))) : s.range.from;
    return pivotSeries(s.series, bucketTimes(start, s.range.to, s.range.bucket_ms, tzMs), (pt) => metricValue(metric, pt));
  }, [s, metric, tzMs, preset]);
  // "All": start at the first bucket with data instead of 1970.
  const rows = useMemo(() => {
    if (preset !== "all") return pivot.rows;
    const first = pivot.rows.findIndex((r) => r.total > 0);
    return first > 0 ? pivot.rows.slice(first) : pivot.rows;
  }, [pivot, preset]);
  const compareSeries = useMemo(() => {
    if (!showTrend || !previous || previous.range.bucket_ms !== s.range.bucket_ms) return undefined;
    const prev = pivotSeries(previous.series, bucketTimes(previous.range.from, previous.range.to, previous.range.bucket_ms, tzMs), (pt) => metricValue(metric, pt));
    const vals = prev.rows.map((r) => Object.entries(r.values).reduce((a, [k, v]) => a + (hidden.has(k) ? 0 : v), 0));
    return rows.map((_, i) => vals[i] ?? 0);
  }, [previous, showTrend, metric, rows, hidden, s.range.bucket_ms, tzMs]);
  const fmt = timeFormatter(s.range.bucket_ms, s.range.from, s.range.to);

  if (t.messages === 0) {
    return (
      <Card>
        <Placeholder icon={Sparkles} title={tr("Keine Aufrufe im Zeitraum", "No calls in this range")}>
          {Object.keys(filter).length === 0 ? tr("Wähle einen längeren Zeitraum.", "Pick a longer range.") : tr("Für diesen Filter gibt es keine Daten – entferne Filter oder wähle einen längeren Zeitraum.", "No data for this filter – remove filters or pick a longer range.")}
        </Placeholder>
      </Card>
    );
  }

  const providerTotals = new Map<string, number>();
  for (const r of pivot.rows) for (const [k, v] of Object.entries(r.values)) providerTotals.set(k, (providerTotals.get(k) ?? 0) + v);
  const toggle = (k: string): void => {
    const next = new Set(hidden);
    if (next.has(k)) next.delete(k);
    else if (next.size < pivot.providers.length - 1) next.add(k);
    setHidden(next);
  };

  const providers = s.by_provider.filter((g) => g.cost > 0 || g.total > 0);
  const providerCost = Math.max(0.0001, providers.reduce((a, g) => a + g.cost, 0));
  const kinds = [...s.by_kind].sort((a, b) => ["main", "sub"].indexOf(a.kind ?? "z") - ["main", "sub"].indexOf(b.kind ?? "z"));
  const kindCost = Math.max(0.0001, kinds.reduce((a, k) => a + k.cost, 0));
  const heat = heatGrid(s.heatmap);
  const avgReq = t.requests > 0 ? t.cost / t.requests : 0;
  const avgReqPrev = p.requests > 0 ? p.cost / p.requests : 0;

  return (
    <div class="mp-stats-grid">
      <Card span={3} class="mp-stats-hero">
        <div class="mp-stats-kpis">
          <Kpi big icon={Bolt} value={fmtCompact(t.total)} caption="Tokens" tint={COLORS.glow} detail={showTrend ? <TrendBadge trend={trend(t.total, p.total)} suffix={tr(`ggü. ${cmpLabel}`, `vs. ${cmpLabel}`)} /> : null} />
          <Kpi big value={usd(t.cost)} caption={tr("API-Gegenwert", "API value")} tint={COLORS.foam} detail={showTrend ? <TrendBadge trend={trend(t.cost, p.cost)} suffix={usd(p.cost)} /> : null} />
          <Kpi big value={fmtNumber(t.requests)} caption={tr("Anfragen", "Requests")} detail={showTrend ? <TrendBadge trend={trend(t.requests, p.requests)} suffix={fmtNumber(p.requests)} /> : <span class="muted">{fmtNumber(t.messages)} {tr("Modellaufrufe", "model calls")}</span>} />
          <Kpi
            big
            value={fmtPercent(cacheShare(t))}
            caption={tr("aus dem Cache", "from cache")}
            tint={COLORS.tide}
            detail={
              showTrend && p.messages > 0 ? (
                <span class="muted">
                  {cmpLabel}: {fmtPercent(cacheShare(p))}
                </span>
              ) : null
            }
          />
          <Kpi value={usd(avgReq)} caption={tr("Ø je Anfrage", "Avg. per request")} detail={showTrend ? <TrendBadge trend={trend(avgReq, avgReqPrev)} /> : null} />
          <Kpi value={fmtNumber(t.sessions)} caption={tr("Sitzungen", "Sessions")} detail={showTrend ? <TrendBadge trend={trend(t.sessions, p.sessions)} /> : null} />
        </div>
        <CompositionBar tokens={t} />
      </Card>

      <Card
        span={3}
        title={tr("Verlauf", "Timeline")}
        icon={Activity}
        subtitle={`${s.range.bucket_ms <= HOUR ? tr("pro Stunde", "per hour") : s.range.bucket_ms <= DAY ? tr("pro Tag", "per day") : tr("pro Woche", "per week")}${s.range.bucket_ms >= DAY ? tr(" · Klick zoomt", " · click to zoom") : ""}`}
        actions={
          <>
            <Segmented size="sm" value={metric} options={(["tokens", "cost", "output"] as Metric[]).map((m) => ({ value: m, label: metricLabel(m) }))} onValue={setMetric} />
            <Segmented
              size="sm"
              value={mode}
              options={[
                { value: "bars", label: tr("Balken", "Bars") },
                { value: "area", label: tr("Fläche", "Area") },
              ]}
              onValue={setMode}
            />
          </>
        }
      >
        <StackedChart
          rows={rows}
          keys={pivot.providers}
          hidden={hidden}
          mode={mode}
          height={260}
          color={providerColor}
          label={providerName}
          format={(v) => metricFormat(metric, v)}
          timeLabel={fmt.axis}
          tipTime={fmt.tip}
          compare={compareSeries}
          compareLabel={cmpLabel}
          onPick={s.range.bucket_ms >= DAY ? (r) => onZoom(r.t, Math.min(Date.now(), r.t + s.range.bucket_ms)) : undefined}
        />
        <Legend
          items={[
            ...pivot.providers.map((k) => ({ key: k, label: providerName(k), color: providerColor(k), value: metricFormat(metric, providerTotals.get(k) ?? 0), off: hidden.has(k) })),
            ...(compareSeries ? [{ key: "__cmp", label: cmpLabel, color: COLORS.muted, dashed: true }] : []),
          ]}
          onToggle={(k) => k !== "__cmp" && toggle(k)}
        />
      </Card>

      <Card title={tr("Anbieter", "Providers")} icon={Building2} subtitle={tr("Anteil am API-Gegenwert · Klick filtert", "Share of API value · click filters")}>
        <div class="mp-stats-providers">
          <Donut
            parts={providers.map((g) => ({ key: g.provider ?? "", value: g.cost, color: providerColor(g.provider), label: `${g.name ?? providerName(g.provider)}: ${usd(g.cost)}` }))}
            center={
              <>
                <b class="num">{usd(t.cost)}</b>
                <small>{tr("gesamt", "total")}</small>
              </>
            }
          />
          <div class="mp-stats-providers__list">
            {providers.map((g) => (
              <button key={g.provider} type="button" class={`mp-stats-provider ${filter.provider === g.provider ? "is-active" : ""}`} onClick={() => onFilter({ ...filter, provider: filter.provider === g.provider ? undefined : (g.provider ?? undefined) })}>
                <i style={{ background: providerColor(g.provider) }} />
                <span class="grow">
                  <b>{g.name ?? providerName(g.provider)}</b>
                  <small>
                    {fmtCompact(g.total)} · {g.requests} {tr("Anfr.", "req.")}
                  </small>
                </span>
                <span class="mp-stats-provider__vals">
                  <b class="num">{usd(g.cost)}</b>
                  <small class="num">{fmtPercent(g.cost / providerCost)}</small>
                </span>
              </button>
            ))}
          </div>
        </div>
        {kinds.length > 1 ? (
          <div class="mp-stats-kinds">
            <small class="muted">{tr("Wer verbraucht?", "Who uses it?")}</small>
            <div class="mp-stats-comp__bar">
              {kinds.map((k) => (
                <span key={k.kind} style={{ flexGrow: Math.max(0.01, k.cost / kindCost), background: kindColor(k.kind) }} title={`${kindLabel(k.kind)}: ${usd(k.cost)}`} />
              ))}
            </div>
            <div class="mp-stats-comp__legend">
              {kinds.map((k) => (
                <span key={k.kind}>
                  <i style={{ background: kindColor(k.kind) }} />
                  {kindLabel(k.kind)}
                  <b class="num">{fmtPercent(k.cost / kindCost)}</b>
                </span>
              ))}
            </div>
          </div>
        ) : null}
      </Card>

      <ForecastCard summary={s} />

      <Card title={tr("Wann wird gearbeitet?", "When is work done?")} icon={CalendarClock} subtitle={heat.peak ? tr(`Spitze: ${weekdayShort(heat.peak.weekday)} ${heat.peak.hour}–${heat.peak.hour + 1} Uhr`, `Peak: ${weekdayShort(heat.peak.weekday)} ${heat.peak.hour}–${heat.peak.hour + 1} h`) : undefined}>
        <Heatmap rows={heat.rows} format={(total, cost, req) => `${fmtCompact(total)} Tokens · ${usd(cost)} · ${req} ${tr("Anfr.", "req.")}`} />
      </Card>

      <Rankings summary={s} filter={filter} onFilter={onFilter} />

      {s.top_requests.length > 0 ? (
        <Card
          span={2}
          title={tr("Teuerste Anfragen", "Most expensive requests")}
          icon={Flame}
          tint={COLORS.blocked}
          actions={
            <Button size="sm" variant="ghost" icon={List} onClick={() => onShowSection("requests")}>
              {tr("Alle Anfragen", "All requests")}
            </Button>
          }
        >
          <div class="mp-stats-toplist">
            {s.top_requests.map((r) => (
              <RequestRow key={r.id} request={r} onClick={() => onOpenRequest(r.id)} />
            ))}
          </div>
        </Card>
      ) : null}

      <Card title={tr("Auffälligkeiten", "Insights")} icon={Lightbulb} tint={COLORS.foam}>
        <div class="mp-stats-insights">
          {insights(s).map((it, i) => (
            <div key={i} class="mp-stats-insight" style={{ "--mp-stats-tint": it.tint }}>
              <span class="mp-stats-insight__icon">
                <it.icon size={14} strokeWidth={2.4} />
              </span>
              <div>
                <b>{it.title}</b>
                <small>{it.detail}</small>
              </div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

function ForecastCard({ summary }: { summary: Summary }) {
  const f = summary.forecast;
  const actualDays = f.days.filter((d) => !d.projected);
  const mean = actualDays.length ? actualDays.reduce((a, d) => a + d.total, 0) / actualDays.length : 0;
  const month = fmtDateTime(f.month_start, { month: "long" });
  return (
    <Card title={tr(`Prognose ${month}`, `Forecast ${month}`)} icon={Wand2} tint={COLORS.tide} subtitle={tr("Hochrechnung nach Wochentagsprofil der letzten 4 Wochen", "Projection by weekday profile of the last 4 weeks")}>
      <div class="mp-stats-kpis is-compact">
        <Kpi value={fmtCompact(f.projected.total)} caption={tr("Tokens bis Monatsende", "Tokens by month end")} tint={COLORS.tide} detail={<span class="muted">{tr(`bisher ${fmtCompact(f.actual.total)}`, `so far ${fmtCompact(f.actual.total)}`)}</span>} />
        <Kpi value={usd(f.projected.cost)} caption={tr("API-Gegenwert erwartet", "Expected API value")} tint={COLORS.foam} detail={<span class="muted">{tr(`bisher ${usd(f.actual.cost)}`, `so far ${usd(f.actual.cost)}`)}</span>} />
        <Kpi value={fmtCompact(f.daily_average.total)} caption={tr("Ø pro Tag (14 T)", "Avg. per day (14 d)")} detail={<TrendBadge trend={trend(f.last7.total, f.prev7.total)} suffix="7 T" />} />
      </div>
      <TimeBars
        height={150}
        x0={f.month_start}
        x1={f.month_end}
        bars={f.days.map((d) => ({
          start: d.day,
          end: d.day + DAY,
          value: d.total,
          color: COLORS.tide,
          opacity: d.projected ? 0.35 : 1,
          tip: (
            <>
              <div class="mp-stats-tip__title">{fmtDateTime(d.day, { weekday: "short", day: "numeric", month: "short" })}</div>
              <div class="mp-stats-tip__row">
                <span>{d.projected ? tr("Prognose", "Forecast") : "Tokens"}</span>
                <b class="num">{fmtCompact(d.total)}</b>
              </div>
              <div class="mp-stats-tip__row">
                <span>{tr("Kosten", "Cost")}</span>
                <b class="num">{usd(d.cost)}</b>
              </div>
            </>
          ),
        }))}
        lines={mean > 0 ? [{ y: mean, label: `Ø ${fmtCompact(mean)}`, color: COLORS.foam, dash: true }] : []}
        markers={[{ x: Date.now(), color: "rgba(230,244,255,0.35)", label: tr("heute", "today") }]}
        format={(v) => fmtCompact(v)}
        timeLabel={(t) => fmtDateTime(t, { day: "numeric", month: "short" })}
      />
      <div class="mp-stats-legend">
        <span class="mp-stats-legend__item is-static">
          <i style={{ background: COLORS.tide }} />
          {tr("bisher", "actual")}
        </span>
        <span class="mp-stats-legend__item is-static">
          <i style={{ background: COLORS.tide, opacity: 0.35 }} />
          {tr("Prognose", "forecast")}
        </span>
      </div>
    </Card>
  );
}

function Rankings({ summary: s, filter, onFilter }: { summary: Summary; filter: StatsFilter; onFilter: (f: StatsFilter) => void }) {
  const workspaces = s.by_workspace.filter((g) => g.total > 0);
  const projects = s.by_project.filter((g) => g.total > 0);
  const models = s.by_model.filter((g) => g.total > 0);
  const agents = s.by_agent.filter((g) => g.total > 0);
  const maxOf = (gs: Group[]): number => Math.max(0.0001, ...gs.map((g) => g.cost));
  const sub = (g: Group): string => `${g.requests} ${tr("Anfragen", "requests")} · ${fmtCompact(g.total)}`;
  return (
    <>
      {workspaces.length > 0 ? (
        <Card title="Workspaces" icon={Layers} subtitle={tr("Klick filtert", "Click filters")}>
          <div class="mp-stats-ranks">
            {workspaces.map((g) => (
              <RankRow
                key={`${g.herdr_session}|${g.workspace_id}`}
                title={g.workspace ?? tr("Ohne Workspace", "No workspace")}
                subtitle={sub(g)}
                value={g.cost}
                max={maxOf(workspaces)}
                primary={usd(g.cost)}
                color={COLORS.glow}
                active={!!g.workspace_id && filter.workspace_id === g.workspace_id}
                onClick={g.workspace_id && g.herdr_session ? () => onFilter({ ...filter, herdr_session: g.herdr_session ?? undefined, workspace_id: g.workspace_id ?? undefined, workspace_label: g.workspace ?? undefined, tab_id: undefined, tab_label: undefined }) : undefined}
              />
            ))}
          </div>
        </Card>
      ) : null}
      {projects.length > 0 ? (
        <Card title={tr("Projekte", "Projects")} icon={Folder} subtitle={tr("Repository des Arbeitsordners", "Repository of the working folder")} tint={COLORS.foam}>
          <div class="mp-stats-ranks">
            {projects.map((g) => (
              <RankRow
                key={g.project ?? "-"}
                title={g.name ?? tr("Ohne Projekt", "No project")}
                subtitle={sub(g)}
                value={g.cost}
                max={maxOf(projects)}
                primary={usd(g.cost)}
                color={COLORS.foam}
                active={!!g.project && filter.project === g.project}
                onClick={g.project ? () => onFilter({ ...filter, project: g.project ?? undefined }) : undefined}
              />
            ))}
          </div>
        </Card>
      ) : null}
      {models.length > 0 ? (
        <Card title={tr("Modelle", "Models")} icon={Cpu} tint={COLORS.tide}>
          <div class="mp-stats-ranks">
            {models.map((g) => (
              <RankRow
                key={`${g.provider}|${g.model}`}
                title={shortModel(g.model ?? "–")}
                subtitle={providerName(g.provider)}
                value={g.cost}
                max={maxOf(models)}
                primary={usd(g.cost)}
                secondary={`In ${fmtCompact(g.input + g.cache_read + g.cache_write)} · Out ${fmtCompact(g.output)}`}
                color={providerColor(g.provider)}
                active={!!g.model && filter.model === g.model}
                onClick={g.model ? () => onFilter({ ...filter, model: g.model ?? undefined }) : undefined}
              />
            ))}
          </div>
        </Card>
      ) : null}
      {agents.length > 0 ? (
        <Card title={tr("Agenten", "Agents")} icon={Users} subtitle={tr("Klick filtert", "Click filters")}>
          <div class="mp-stats-ranks">
            {agents.map((g) => (
              <RankRow key={g.agent ?? "-"} title={g.agent ?? "–"} subtitle={sub(g)} value={g.cost} max={maxOf(agents)} primary={usd(g.cost)} color={COLORS.glowSoft} active={!!g.agent && filter.agent === g.agent} onClick={g.agent ? () => onFilter({ ...filter, agent: g.agent ?? undefined }) : undefined} />
            ))}
          </div>
        </Card>
      ) : null}
    </>
  );
}
