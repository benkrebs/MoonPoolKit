// Kontingent: live quota windows from `/api/quota` (the shared `quota` signal, force-refresh on demand) next to the
// recorded history from `/api/history/quota` (step chart with capped windows, reset markers, forecast and window
// peaks) – parity with iOS QuotaStrip/QuotaDetails and HistoryQuotaView.

import { AlertTriangle, Gauge, RefreshCw, RotateCcw } from "lucide-preact";
import { useEffect, useState } from "preact/hooks";
import { get } from "../../api/http.ts";
import type { QuotaLimit, QuotaProvider, QuotaReport } from "../../api/types.ts";
import { fmtDateTime, fmtPercent, fmtRelative, tr } from "../../i18n.ts";
import { DAY, countdown } from "../../lib/stats.ts";
import { features, quota } from "../../state/store.ts";
import { Button, ErrorBox, Meter, Pill, Segmented } from "../../ui/controls.tsx";
import { useAsync, useNow, useStoredState } from "../../ui/hooks.ts";
import { toast } from "../../ui/overlay.tsx";
import { LineChart, Ring, TimeBars } from "./charts.tsx";
import { Card, Loading, Placeholder } from "./parts.tsx";
import { COLORS, historyGet, providerColor, toEpoch } from "./style.ts";
import type { QuotaHistory, QuotaHistoryLimit, QuotaHistoryProvider } from "./types.ts";

type QuotaRange = "7d" | "30d" | "90d";
const RANGE_DAYS: Record<QuotaRange, number> = { "7d": 7, "30d": 30, "90d": 90 };

function exhausted(l: QuotaLimit): boolean {
  return (l.used_fraction ?? 0) >= 1 || l.status === "exhausted" || l.status === "blocked";
}

function usageColor(v: number, tint: string, isExhausted = false): string {
  return isExhausted || v >= 0.9 ? COLORS.blocked : v >= 0.7 ? COLORS.warning : tint;
}

export function QuotaSection({ reload, visible }: { reload: number; visible: boolean }) {
  const hasQuota = features.value.has("quota");
  const hasHistory = features.value.has("history");
  const report = quota.value;
  const [refreshing, setRefreshing] = useState(false);
  const [range, setRange] = useStoredState<QuotaRange>("stats.quotaRange", "7d");
  const now = useNow(10_000);

  const refresh = async (force: boolean): Promise<void> => {
    setRefreshing(true);
    try {
      quota.value = await get<QuotaReport>("/api/quota", force ? { refresh: 1 } : undefined);
    } catch (e) {
      if (force) toast(e, "error");
    } finally {
      setRefreshing(false);
    }
  };

  // The workbench polls `/api/quota` into the signal; fetch once if nothing arrived yet.
  useEffect(() => {
    if (visible && hasQuota && !quota.value) void refresh(false);
  }, [visible, hasQuota]);

  const history = useAsync(
    (signal) => {
      const to = Date.now();
      return historyGet<QuotaHistory>("quota", { from: to - RANGE_DAYS[range] * DAY, to }, undefined, {}, signal);
    },
    [range, reload],
    { enabled: hasHistory && visible },
  );

  const live = report?.providers ?? [];
  const hist = history.data?.providers ?? [];
  const ids = [...new Set([...live.map((p) => p.provider), ...hist.map((p) => p.provider)])];
  const fetched = toEpoch(report?.fetched_at);

  if (!hasQuota && !hasHistory) {
    return (
      <Placeholder icon={Gauge} title={tr("Keine Kontingente", "No quotas")}>
        {tr("Der Gateway liefert keine Kontingent-Daten (Feature „quota“ fehlt).", "The gateway provides no quota data (feature “quota” missing).")}
      </Placeholder>
    );
  }

  return (
    <div class="mp-stats-quota">
      <div class="mp-stats-quota__bar">
        {fetched ? (
          <span class="muted">
            {tr("Stand", "As of")} {fmtRelative(fetched, now)} · omp usage
          </span>
        ) : null}
        {report?.error ? (
          <Pill tone="warning" icon={AlertTriangle} title={report.error}>
            {report.error}
          </Pill>
        ) : null}
        <span class="grow" />
        {hasHistory ? (
          <Segmented
            size="sm"
            value={range}
            options={(["7d", "30d", "90d"] as QuotaRange[]).map((r) => ({ value: r, label: tr(`${RANGE_DAYS[r]} Tage`, `${RANGE_DAYS[r]} days`) }))}
            onValue={setRange}
          />
        ) : null}
        {hasQuota ? (
          <Button size="sm" icon={RefreshCw} busy={refreshing} onClick={() => void refresh(true)}>
            {tr("Aktualisieren", "Refresh")}
          </Button>
        ) : null}
      </div>
      {history.error ? <ErrorBox error={history.error} onRetry={history.reload} /> : null}
      {ids.length === 0 ? (
        history.loading || refreshing ? (
          <Loading />
        ) : (
          <Card>
            <Placeholder icon={Gauge} title={tr("Keine Limit-Daten", "No limit data")}>
              {tr("Der Gateway zeichnet die Kontingente aus `omp usage` alle 5 Minuten auf; ältere Werte übernimmt er aus omp.", "The gateway records quotas from `omp usage` every 5 minutes; older values are imported from omp.")}
            </Placeholder>
          </Card>
        )
      ) : (
        ids.map((id) => <ProviderCard key={id} live={live.find((p) => p.provider === id)} hist={hist.find((p) => p.provider === id)} now={now} rangeFrom={now - RANGE_DAYS[range] * DAY} />)
      )}
    </div>
  );
}

function ProviderCard({ live, hist, now, rangeFrom }: { live: QuotaProvider | undefined; hist: QuotaHistoryProvider | undefined; now: number; rangeFrom: number }) {
  const provider = live?.provider ?? hist?.provider ?? "";
  const tint = providerColor(provider);
  const savedResets = typeof live?.saved_resets === "number" ? live.saved_resets : 0;
  const limitIds = [...new Set([...(live?.limits ?? []).map((l) => l.id), ...(hist?.limits ?? []).map((l) => l.id)])];
  return (
    <Card
      class="mp-stats-qprovider"
      tint={tint}
      icon={Gauge}
      title={live?.name ?? hist?.name ?? provider}
      subtitle={[live?.account, live?.plan ?? hist?.plan].filter(Boolean).join(" · ") || undefined}
      actions={
        savedResets > 0 ? (
          <Pill tone="info" icon={RotateCcw} title={tr("Gespeicherte Resets", "Saved resets")}>
            {savedResets} {tr("Resets", "resets")}
          </Pill>
        ) : undefined
      }
    >
      {live?.models && live.models.length > 0 ? (
        <div class="mp-stats-qmodels">
          {live.models.map((m) => (
            <span key={m.model} class="mp-stats-qmodel">
              <b>{m.model}</b>
              {m.roles.map((r) => (
                <small key={r}>{r}</small>
              ))}
            </span>
          ))}
        </div>
      ) : null}
      <div class="mp-stats-qlimits">
        {limitIds.map((id) => (
          <LimitRow key={id} live={live?.limits.find((l) => l.id === id)} hist={hist?.limits.find((l) => l.id === id)} tint={tint} now={now} rangeFrom={rangeFrom} />
        ))}
      </div>
    </Card>
  );
}

function LimitRow({ live, hist, tint, now, rangeFrom }: { live: QuotaLimit | undefined; hist: QuotaHistoryLimit | undefined; tint: string; now: number; rangeFrom: number }) {
  const used = live?.used_fraction ?? hist?.current?.used_fraction ?? null;
  const reset = toEpoch(live?.resets_at) ?? hist?.current?.resets_at ?? null;
  const isEx = live ? exhausted(live) : (used ?? 0) >= 1;
  const color = usageColor(used ?? 0, tint, isEx);
  const forecast = hist?.forecast;
  let forecastText: { text: string; color: string } | null = null;
  if (forecast?.rate_per_hour && forecast.rate_per_hour > 0.0005) {
    if (forecast.exhaust_at) forecastText = { text: tr(`Limit voraussichtlich ${fmtDateTime(forecast.exhaust_at, { weekday: "short", hour: "2-digit", minute: "2-digit" })}`, `Limit expected ${fmtDateTime(forecast.exhaust_at, { weekday: "short", hour: "2-digit", minute: "2-digit" })}`), color: COLORS.blocked };
    else if (forecast.projected_at_reset !== null) forecastText = { text: tr(`Prognose zum Reset: ${fmtPercent(Math.min(forecast.projected_at_reset, 9.99))}`, `Forecast at reset: ${fmtPercent(Math.min(forecast.projected_at_reset, 9.99))}`), color: forecast.projected_at_reset > 0.85 ? COLORS.warning : COLORS.done };
  }
  return (
    <div class={`mp-stats-qlimit ${isEx ? "is-exhausted" : ""}`}>
      <div class="mp-stats-qlimit__live">
        <div class="mp-stats-qlimit__head">
          <Ring value={used ?? 0} color={color} />
          <div class="grow">
            <b>{live?.label ?? hist?.label ?? "–"}</b>
            <small class="muted">
              {used !== null ? `${fmtPercent(used)} ${tr("verbraucht", "used")} · ${fmtPercent(Math.max(0, 1 - used))} ${tr("frei", "free")}` : live?.used !== null && live?.used !== undefined && live.limit ? `${live.used} / ${live.limit} ${live.unit ?? ""}` : "–"}
            </small>
          </div>
          {hist ? (
            <div class="mp-stats-qlimit__hits">
              <b class="num" style={{ color: hist.hits > 0 ? COLORS.blocked : undefined }}>{hist.hits}×</b>
              <small>{tr("Limit erreicht", "limit hit")}</small>
            </div>
          ) : null}
        </div>
        {used !== null ? <Meter value={used} tone={isEx || used >= 0.9 ? "danger" : used >= 0.7 ? "warning" : "accent"} /> : null}
        <div class="mp-stats-qlimit__meta">
          {reset ? (
            <span>
              ↻ {tr("Reset in", "Reset in")} <b class="num">{countdown(reset - now, tr("T", "d"))}</b> · {fmtDateTime(reset, { weekday: "short", hour: "2-digit", minute: "2-digit" })}
            </span>
          ) : (
            <span class="faint">{tr("kein laufendes Fenster", "no running window")}</span>
          )}
          {hist?.average_peak !== null && hist?.average_peak !== undefined ? <span>Ø {tr("Spitze", "peak")} {fmtPercent(hist.average_peak)}</span> : null}
          {live?.used !== null && live?.used !== undefined && live.limit ? (
            <span class="num">
              {live.used} / {live.limit} {live.unit ?? ""}
            </span>
          ) : null}
        </div>
        {forecastText ? (
          <div class="mp-stats-qlimit__forecast" style={{ color: forecastText.color }}>
            {forecastText.text}
          </div>
        ) : null}
      </div>
      {hist ? <LimitHistory limit={hist} tint={tint} now={now} rangeFrom={rangeFrom} /> : null}
    </div>
  );
}

function LimitHistory({ limit, tint, now, rangeFrom }: { limit: QuotaHistoryLimit; tint: string; now: number; rangeFrom: number }) {
  const samples = limit.samples.filter((s) => s.length >= 2);
  const f = limit.forecast;
  const cur = limit.current;
  const forecastLine: [number, number][] =
    cur && cur.resets_at && f && f.projected_at_reset !== null && (f.rate_per_hour ?? 0) > 0.0005
      ? [
          [cur.ts, cur.used_fraction],
          [f.exhaust_at ?? cur.resets_at, f.exhaust_at ? 1 : f.projected_at_reset],
        ]
      : [];
  const x0 = Math.min(rangeFrom, samples[0]?.[0] ?? rangeFrom);
  const x1 = Math.max(now, forecastLine[1]?.[0] ?? now, cur?.resets_at ?? now);
  const yMax = Math.max(1.1, ...samples.map((s) => s[1] * 1.05), ...forecastLine.map((p) => p[1] * 1.05));
  const daily = (limit.window_ms ?? 0) >= DAY;
  const pct = (v: number): string => `${Math.round(v * 100)} %`;
  return (
    <div class="mp-stats-qlimit__history">
      <LineChart
        height={150}
        x0={x0}
        x1={x1}
        yMax={Math.min(yMax, 3)}
        yTicks={[0, 0.5, 1]}
        format={pct}
        timeLabel={(t) => fmtDateTime(t, x1 - x0 > 3 * DAY ? { day: "numeric", month: "short" } : { weekday: "short", hour: "2-digit" })}
        tipTime={(t) => fmtDateTime(t, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
        bands={limit.windows.filter((w) => w.capped).map((w) => ({ start: w.start, end: w.end, color: "rgba(255, 107, 138, 0.12)" }))}
        vlines={[
          // Reset markers: end of every recorded window (skip when they would crowd the chart).
          ...(limit.windows.length <= 60 ? limit.windows.map((w) => ({ x: w.end, color: "rgba(143, 166, 207, 0.28)", dash: true })) : []),
          ...(cur?.resets_at ? [{ x: cur.resets_at, color: COLORS.foam, dash: true, label: "Reset" }] : []),
          { x: now, color: "rgba(230, 244, 255, 0.4)", label: tr("jetzt", "now") },
        ]}
        hlines={[{ y: 1, color: COLORS.blocked, dash: true, label: "Limit" }]}
        series={[
          { points: samples, color: tint, step: true, area: true, extendTo: now },
          ...(forecastLine.length ? [{ points: forecastLine, color: COLORS.foam, dash: true }] : []),
        ]}
      />
      {limit.windows.length > 1 ? (
        <div class="mp-stats-qpeaks">
          <small class="muted">{tr("Spitze je Fenster", "Peak per window")}</small>
          <TimeBars
            height={64}
            hideYAxis
            x0={x0}
            x1={x1}
            yMax={1}
            minBarWidth={daily ? 6 : 2}
            bars={limit.windows.map((w) => ({
              start: w.start,
              end: w.end,
              value: Math.min(1, w.peak),
              color: w.capped ? COLORS.blocked : tint,
              opacity: w.capped ? 1 : 0.7,
              tip: (
                <>
                  <div class="mp-stats-tip__title">
                    {fmtDateTime(w.start, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} – {fmtDateTime(w.end, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                  </div>
                  <div class="mp-stats-tip__row">
                    <span>{tr("Spitze", "Peak")}</span>
                    <b class="num">{pct(w.peak)}</b>
                  </div>
                  {w.capped ? <div class="mp-stats-tip__text" style={{ color: COLORS.blocked }}>{tr("Limit erreicht", "Limit hit")}</div> : null}
                </>
              ),
            }))}
            format={pct}
            timeLabel={(t) => fmtDateTime(t, { day: "numeric", month: "short" })}
          />
        </div>
      ) : null}
    </div>
  );
}
