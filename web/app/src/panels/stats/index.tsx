// Statistics dashboard (kind `stats`): usage history, quotas, requests, commits and plans of the gateway's
// machine. Sections switch via the sidebar (wide) or a tab row (narrow); section, range and filters persist in the
// panel params. History parts need gateway feature `history`; the quota section works with `quota` alone.

import "./stats.css";
import { BarChart3, ChartNoAxesCombined, CreditCard, Gauge, GitCommitHorizontal, History, MessageSquareText, RefreshCw } from "lucide-preact";
import type { LucideIcon } from "lucide-preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { fmtDateTime, fmtNumber, fmtPercent, fmtRelative, tr } from "../../i18n.ts";
import { previousRange, rangeBounds, type RangePreset } from "../../lib/stats.ts";
import { definePanel, type PanelProps } from "../../shell/panels.ts";
import { features } from "../../state/store.ts";
import { Button, EmptyState, ErrorBox, IconButton, Kbd } from "../../ui/controls.tsx";
import { useAsync, useInterval, useNow } from "../../ui/hooks.ts";
import { CommitsSection } from "./Commits.tsx";
import { FilterBar, useFilterOptions } from "./filters.tsx";
import { IngestBanner, Overview } from "./Overview.tsx";
import { Loading } from "./parts.tsx";
import { PlansSection } from "./Plans.tsx";
import { QuotaSection } from "./Quota.tsx";
import { RequestsSection } from "./Requests.tsx";
import { historyGet } from "./style.ts";
import type { HistoryStatus, Ingest, Section, StatsFilter, StatsParams, Summary } from "./types.ts";

const SECTIONS: { value: Section; icon: LucideIcon; label: () => string; history: boolean }[] = [
  { value: "overview", icon: BarChart3, label: () => tr("Überblick", "Overview"), history: true },
  { value: "quota", icon: Gauge, label: () => tr("Kontingent", "Quota"), history: false },
  { value: "requests", icon: MessageSquareText, label: () => tr("Anfragen", "Requests"), history: true },
  { value: "commits", icon: GitCommitHorizontal, label: () => "Commits", history: true },
  { value: "plans", icon: CreditCard, label: () => tr("Abos", "Plans"), history: true },
];

function isBuilding(ingest: Ingest | undefined): boolean {
  return !!ingest && (ingest.last_scan_at === null || ingest.pending_files > 0);
}

function StatusInfo({ status }: { status: HistoryStatus | undefined }) {
  const now = useNow(30_000);
  if (!status) return null;
  const ing = status.ingest;
  const progress = ing.total_bytes > 0 ? 1 - ing.pending_bytes / ing.total_bytes : 0;
  return (
    <div class="mp-stats-status" title={tr(`${fmtNumber(ing.files)} Transkripte · ${fmtNumber(status.quota_samples)} Kontingent-Messpunkte`, `${fmtNumber(ing.files)} transcripts · ${fmtNumber(status.quota_samples)} quota samples`)}>
      <History size={12} />
      <div class="mp-stats-status__text">
        {isBuilding(ing) ? (
          <>
            <span>
              {tr("Historie wird aufgebaut", "Building history")} · {fmtPercent(progress)}
            </span>
            <span class="mp-stats-ingest__bar">
              <span style={{ width: `${Math.max(2, progress * 100)}%` }} />
            </span>
          </>
        ) : null}
        <span>
          {fmtNumber(status.messages)} {tr("Aufrufe", "calls")} · {fmtNumber(status.requests)} {tr("Anfragen", "requests")}
        </span>
        {status.first_message_at ? (
          <span>
            {tr("seit", "since")} {fmtDateTime(status.first_message_at, { dateStyle: "medium" })}
          </span>
        ) : null}
        {ing.last_scan_at ? (
          <span>
            {tr("Scan", "Scan")} {fmtRelative(ing.last_scan_at, now)}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function Panel({ ctx }: PanelProps<StatsParams>) {
  const p = ctx.params;
  const section: Section = p.section ?? "overview";
  const preset: RangePreset = p.range ?? "30d";
  const compare = p.compare ?? true;
  const filter: StatsFilter = p.filter ?? {};
  const hasHistory = features.value.has("history");
  const [reload, setReload] = useState(0);
  const [ingestTick, setIngestTick] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const current = SECTIONS.find((s) => s.value === section) ?? SECTIONS[0]!;

  // Fresh data whenever the tab becomes visible again.
  const wasVisible = useRef(ctx.visible);
  useEffect(() => {
    if (ctx.visible && !wasVisible.current) setReload((r) => r + 1);
    wasVisible.current = ctx.visible;
  }, [ctx.visible]);

  useEffect(() => {
    ctx.setTitle(`${tr("Statistiken", "Statistics")} · ${current.label()}`);
  }, [section, current.label()]);

  const status = useAsync((signal) => historyGet<HistoryStatus>("status", null, undefined, {}, signal), [reload], { enabled: hasHistory && ctx.visible });
  const building = isBuilding(status.data?.ingest);
  // While the gateway backfills transcripts: refresh status and overview every few seconds.
  useInterval(
    () => {
      if (!ctx.visible || !hasHistory) return;
      status.reload();
      if (building) setIngestTick((t) => t + 1);
    },
    building ? 5_000 : 60_000,
  );
  const wasBuilding = useRef(building);
  useEffect(() => {
    if (wasBuilding.current && !building) setIngestTick((t) => t + 1);
    wasBuilding.current = building;
  }, [building]);

  const anchor = useMemo(() => Date.now(), [reload, preset, p.from, p.to]);
  const firstAt = status.data?.first_message_at ?? null;
  const range = useMemo(() => rangeBounds(preset, anchor, { from: p.from, to: p.to }, firstAt), [anchor, preset, p.from, p.to, firstAt]);
  const filterKey = JSON.stringify(filter);
  const seenSummary = useRef(false);
  const wantSummary = hasHistory && ctx.visible && (section === "overview" || ((section === "requests" || section === "commits") && !seenSummary.current));
  const summary = useAsync((signal) => historyGet<Summary>("summary", range, filter, {}, signal), [range.from, range.to, filterKey, ingestTick], { enabled: wantSummary });
  if (summary.data) seenSummary.current = true;
  const wantPrevious = hasHistory && ctx.visible && section === "overview" && compare && preset !== "all";
  const prevRange = previousRange(range);
  const previous = useAsync((signal) => historyGet<Summary>("summary", prevRange, filter, {}, signal), [prevRange.from, prevRange.to, filterKey], { enabled: wantPrevious });
  const options = useFilterOptions(summary.data);

  const setSection = (s: Section): void => ctx.updateParams({ section: s });
  const setFilter = (f: StatsFilter): void => ctx.updateParams({ filter: f });
  const setRange = (r: RangePreset, from?: number, to?: number): void => ctx.updateParams({ range: r, from: r === "custom" ? from : undefined, to: r === "custom" ? to : undefined });
  const openRequest = (id: number): void => {
    setSelected(id);
    setSection("requests");
  };

  // Keyboard: 1–5 switch sections, R reloads (only while this panel is the active one).
  useEffect(() => {
    if (!ctx.active) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      const n = Number(e.key);
      if (n >= 1 && n <= SECTIONS.length) {
        setSection(SECTIONS[n - 1]!.value);
        e.preventDefault();
      } else if (e.key === "r" || e.key === "R") {
        setReload((r) => r + 1);
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ctx.active]);

  const showFilters = hasHistory && (section === "overview" || section === "requests" || section === "commits");
  const busy = summary.loading || status.loading;

  let body;
  if (current.history && !hasHistory) {
    body = (
      <EmptyState
        icon={ChartNoAxesCombined}
        title={tr("Keine Verbrauchshistorie", "No usage history")}
        action={
          <Button icon={Gauge} onClick={() => setSection("quota")}>
            {tr("Zum Kontingent", "Show quota")}
          </Button>
        }
      >
        {tr("Dieser Gateway zeichnet keine Historie auf (zu alt oder mit --no-history gestartet). Aktualisiere MoonPool auf dem Rechner.", "This gateway records no history (too old or started with --no-history). Update MoonPool on the machine.")}
      </EmptyState>
    );
  } else if (section === "overview") {
    body = (
      <>
        {summary.data && isBuilding(summary.data.data.ingest) ? <IngestBanner ingest={summary.data.data.ingest} /> : null}
        {summary.error && !summary.data ? <ErrorBox error={summary.error} onRetry={summary.reload} /> : null}
        {!summary.data && !summary.error ? <Loading label={tr("Historie wird geladen …", "Loading history …")} /> : null}
        {summary.data ? (
          <div class={summary.loading ? "mp-stats-dim" : ""}>
            <Overview
              summary={summary.data}
              previous={previous.data}
              preset={preset}
              compare={compare}
              filter={filter}
              onFilter={setFilter}
              onZoom={(from, to) => setRange("custom", from, to)}
              onOpenRequest={openRequest}
              onShowSection={setSection}
            />
          </div>
        ) : null}
      </>
    );
  } else if (section === "quota") {
    body = <QuotaSection reload={reload} visible={ctx.visible} />;
  } else if (section === "requests") {
    body = <RequestsSection range={range} filter={filter} reload={reload} selected={selected} onSelect={setSelected} />;
  } else if (section === "commits") {
    body = <CommitsSection range={range} filter={filter} reload={reload} />;
  } else {
    body = <PlansSection reload={reload} />;
  }

  return (
    <div class="mp-stats">
      <div class="mp-stats-layout">
      <nav class="mp-stats-nav" aria-label={tr("Bereiche", "Sections")}>
        <div class="mp-stats-nav__items" role="tablist">
          {SECTIONS.map((s, i) => (
            <button key={s.value} type="button" role="tab" aria-selected={s.value === section} class={`mp-stats-nav__item ${s.value === section ? "is-on" : ""} ${s.history && !hasHistory ? "is-unavailable" : ""}`} onClick={() => setSection(s.value)} title={`${s.label()} (${i + 1})`}>
              <s.icon size={15} strokeWidth={2.1} />
              <span class="mp-stats-nav__label">{s.label()}</span>
              <span class="mp-stats-nav__kbd">
                <Kbd>{i + 1}</Kbd>
              </span>
            </button>
          ))}
        </div>
        <div class="mp-stats-nav__foot">
          <StatusInfo status={status.data} />
        </div>
      </nav>
      <main class="mp-stats-main">
        <header class="mp-stats-head">
          <div class="grow">
            {showFilters ? (
              <FilterBar preset={preset} from={range.from} to={range.to} compare={compare} filter={filter} options={options} showCompare={section === "overview"} onRange={setRange} onCompare={(v) => ctx.updateParams({ compare: v })} onFilter={setFilter} />
            ) : (
              <h2 class="mp-stats-title">
                <current.icon size={16} />
                {current.label()}
              </h2>
            )}
          </div>
          <IconButton icon={RefreshCw} label={tr("Neu laden (R)", "Reload (R)")} busy={busy && section === "overview"} onClick={() => setReload((r) => r + 1)} />
        </header>
        <div class={`mp-stats-body ${section === "requests" && hasHistory ? "is-fixed" : ""}`}>{body}</div>
      </main>
      </div>
    </div>
  );
}

definePanel<StatsParams>({
  kind: "stats",
  title: () => tr("Statistiken", "Statistics"),
  icon: ChartNoAxesCombined,
  component: Panel,
  placement: "center",
  singleton: true,
  minimumWidth: 300,
  menu: { group: "insight", order: 10, label: () => tr("Statistiken", "Statistics"), description: () => tr("Verbrauch, Kontingente, Anfragen, Commits und Abos", "Usage, quotas, requests, commits and plans") },
  defaults: () => ({ section: "overview" }),
});
