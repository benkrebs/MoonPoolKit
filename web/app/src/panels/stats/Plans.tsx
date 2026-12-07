// Abos/Pläne: month picker, per provider the detected/manual plan, API value vs. subscription price, demand per
// limit window with plan limit lines, comparison of all plans, recommendation and plan editing via
// `PUT /api/history/plans` (parity with iOS HistoryPlansView / PlanEditor).

import { ChevronLeft, ChevronRight, CreditCard, SlidersHorizontal, ThumbsUp, TrendingDown, TrendingUp } from "lucide-preact";
import { useState } from "preact/hooks";
import { put } from "../../api/http.ts";
import { fmtCompact, fmtDateTime, fmtNumber, tr } from "../../i18n.ts";
import { DAY, monthKey, monthStart, planLines, shiftMonth } from "../../lib/stats.ts";
import { Button, ErrorBox, IconButton, Pill, Select } from "../../ui/controls.tsx";
import { useAsync } from "../../ui/hooks.ts";
import { DialogFrame, attempt, openDialog } from "../../ui/overlay.tsx";
import { TimeBars } from "./charts.tsx";
import { Card, Loading, Placeholder } from "./parts.tsx";
import { COLORS, historyGet, price, providerColor, usd } from "./style.ts";
import type { PlanLimit, PlanProvider, PlanSim, Plans, ResolvedPlan } from "./types.ts";

function SourceBadge({ source }: { source: string }) {
  if (source === "auto") return <Pill tone="success">{tr("erkannt", "detected")}</Pill>;
  if (source === "manual") return <Pill tone="accent">{tr("manuell", "manual")}</Pill>;
  return <Pill tone="warning">{tr("angenommen – bitte prüfen", "assumed – please check")}</Pill>;
}

async function savePlan(provider: string, planId: string | null, priceValue?: number, capacity?: number): Promise<void> {
  const body: Record<string, unknown> = { provider, plan_id: planId };
  if (priceValue !== undefined) body.price = priceValue;
  if (capacity !== undefined) body.capacity = capacity;
  await put<{ ok: boolean; current: ResolvedPlan }>("/api/history/plans", body);
}

export function PlansSection({ reload }: { reload: number }) {
  const [month, setMonth] = useState(() => monthKey(Date.now()));
  const [local, setLocal] = useState(0);
  const isCurrent = month === monthKey(Date.now());
  const { data, error, loading, reload: retry } = useAsync((signal) => historyGet<Plans>("plans", null, undefined, { month }, signal), [month, reload, local]);
  const changed = (): void => setLocal((v) => v + 1);

  return (
    <div class={`mp-stats-plans ${loading ? "is-loading" : ""}`}>
      <div class="mp-stats-month">
        <IconButton icon={ChevronLeft} label={tr("Vormonat", "Previous month")} onClick={() => setMonth(shiftMonth(month, -1))} />
        <b>{fmtDateTime(monthStart(month), { month: "long", year: "numeric" })}</b>
        <IconButton icon={ChevronRight} label={tr("Nächster Monat", "Next month")} disabled={isCurrent} onClick={() => setMonth(shiftMonth(month, 1))} />
        {!isCurrent ? (
          <Button size="sm" variant="ghost" onClick={() => setMonth(monthKey(Date.now()))}>
            {tr("Aktueller Monat", "Current month")}
          </Button>
        ) : null}
      </div>
      {error && !data ? <ErrorBox error={error} onRetry={retry} /> : null}
      {!data && !error ? <Loading /> : null}
      {data && data.providers.length === 0 ? (
        <Card>
          <Placeholder icon={CreditCard} title={tr("Keine Abo-Daten", "No subscription data")}>
            {tr("In diesem Monat gab es keine Aufrufe über Abo-Anbieter.", "No calls through subscription providers this month.")}
          </Placeholder>
        </Card>
      ) : null}
      {data && data.providers.length > 0 ? (
        <>
          <div class="mp-stats-plangrid">
            {data.providers.map((p) => (
              <ProviderPlan key={p.provider} p={p} onChanged={changed} />
            ))}
          </div>
          <p class="mp-stats-footnote">
            {tr(
              "Preise sind US-Listenpreise pro Monat, API-Gegenwert = was dieselben Tokens über die API gekostet hätten. Die Simulation skaliert den gemessenen Bedarf jedes Fensters mit dem Kapazitätsverhältnis der Abos; Fenster am Limit sind mit Kosten hochgerechnet (gestrichelt umrandet = geschätzt).",
              "Prices are US list prices per month; API value = what the same tokens would have cost via the API. The simulation scales the measured demand of every window by the plans' capacity ratio; windows at the limit are extrapolated from cost (dashed outline = estimated).",
            )}
          </p>
        </>
      ) : null}
    </div>
  );
}

function ProviderPlan({ p, onChanged }: { p: PlanProvider; onChanged: () => void }) {
  const tint = providerColor(p.provider);
  const edit = (): void => {
    void openDialog<boolean>((close) => <PlanEditor provider={p} close={close} />).then((ok) => ok && onChanged());
  };
  return (
    <Card
      tint={tint}
      icon={CreditCard}
      title={p.name}
      subtitle={tr(`${fmtCompact(p.tokens)} Tokens im Monat`, `${fmtCompact(p.tokens)} tokens this month`)}
      actions={
        <Button size="sm" icon={SlidersHorizontal} onClick={edit}>
          {tr("Ändern", "Change")}
        </Button>
      }
    >
      <div class="mp-stats-plancur">
        <div>
          <b class="mp-stats-plancur__name">{p.current.name}</b>
          <div class="row">
            <span class="muted num">
              {price(p.current.price)} / {tr("Monat", "month")} · {tr("Kapazität", "capacity")} {fmtNumber(p.current.capacity, 1)}×
            </span>
            <SourceBadge source={p.current.source} />
          </div>
        </div>
      </div>
      <ValueGauge p={p} />
      {p.limits.map((l) => (
        <DemandChart key={l.id} limit={l} tint={tint} p={p} />
      ))}
      {p.combined.length > 0 ? <Comparison p={p} onChanged={onChanged} /> : null}
      <Recommendation p={p} />
    </Card>
  );
}

function ValueGauge({ p }: { p: PlanProvider }) {
  const value = p.is_current_month ? p.projected_api_cost : p.api_cost;
  const ratio = p.current.price > 0 ? value / p.current.price : 0;
  const scale = Math.max(value, p.current.price, 0.01) * 1.05;
  return (
    <div class="mp-stats-value">
      <div class="mp-stats-value__head">
        <b class="num">{usd(p.api_cost)}</b>
        <span class="muted">{p.is_current_month ? tr("API-Gegenwert bisher", "API value so far") : tr("API-Gegenwert", "API value")}</span>
        <span class="grow" />
        {p.current.price > 0 ? (
          <b class="num" style={{ color: ratio >= 1 ? COLORS.done : COLORS.warning }}>
            {fmtNumber(ratio, 1)}× {tr("Abo-Preis", "plan price")}
          </b>
        ) : null}
      </div>
      {p.current.price > 0 ? (
        <>
          <div class="mp-stats-value__track">
            <span class="is-projected" style={{ width: `${(value / scale) * 100}%` }} />
            <span style={{ width: `${(p.api_cost / scale) * 100}%` }} />
            <i style={{ left: `${(p.current.price / scale) * 100}%` }} title={`${tr("Abo", "Plan")} ${price(p.current.price)}`} />
          </div>
          <small class="muted">
            {p.is_current_month ? tr(`Hochrechnung Monatsende ${usd(p.projected_api_cost)} · `, `Projected month end ${usd(p.projected_api_cost)} · `) : ""}
            {tr(`Strich = Abo ${price(p.current.price)} · Vormonat ${usd(p.api_cost_previous_month)}`, `Mark = plan ${price(p.current.price)} · previous month ${usd(p.api_cost_previous_month)}`)}
          </small>
        </>
      ) : null}
    </div>
  );
}

function DemandChart({ limit, tint, p }: { limit: PlanLimit; tint: string; p: PlanProvider }) {
  const maxDemand = Math.max(0, ...limit.windows.map((w) => w.demand));
  const top = Math.max(1.1, maxDemand * 1.15);
  const { lines, hidden } = planLines(limit.plans, top);
  const pct = (v: number): string => `${Math.round(v * 100)} %`;
  const daily = limit.window_ms >= DAY;
  return (
    <div class="mp-stats-demand">
      <div class="row">
        <b class="grow">{tr(`Bedarf je ${limit.short_label}-Fenster`, `Demand per ${limit.short_label} window`)}</b>
        <small class="muted">
          {limit.windows.length} {tr("Fenster", "windows")}
        </small>
      </div>
      {limit.windows.length === 0 ? (
        <small class="muted">{tr("Keine Fenster mit Nutzung in diesem Monat.", "No windows with usage this month.")}</small>
      ) : (
        <>
          <TimeBars
            height={180}
            x0={p.month_start}
            x1={p.month_end}
            yMax={top}
            minBarWidth={daily ? 8 : 3}
            bars={limit.windows.map((w) => ({
              start: w.start,
              end: w.end,
              value: w.demand,
              color: w.demand >= 1 ? COLORS.blocked : tint,
              opacity: w.estimated && w.demand < 1 ? 0.5 : 1,
              outline: w.estimated && w.demand < 1,
              tip: (
                <>
                  <div class="mp-stats-tip__title">
                    {fmtDateTime(w.start, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                  </div>
                  <div class="mp-stats-tip__row">
                    <span>{tr("Bedarf", "Demand")}</span>
                    <b class="num">{pct(w.demand)}</b>
                  </div>
                  {w.capped ? <div class="mp-stats-tip__text">{tr("am Limit", "at the limit")}</div> : null}
                  {w.estimated ? <div class="mp-stats-tip__text">{tr("geschätzt", "estimated")}</div> : null}
                </>
              ),
            }))}
            lines={lines.map((l) => ({ y: l.threshold, label: `${l.name} · ${l.hits}×`, color: l.current ? "rgba(230,244,255,0.85)" : l.threshold < 1 ? COLORS.warning : COLORS.done, dash: !l.current, strong: l.current }))}
            format={pct}
            timeLabel={(t) => fmtDateTime(t, { day: "numeric", month: "short" })}
          />
          {hidden.length > 0 ? (
            <small class="muted">
              {hidden.map((h) => tr(`${h.name}: Limit bei ${Math.round(h.threshold * 100)} % – nie erreicht`, `${h.name}: limit at ${Math.round(h.threshold * 100)} % – never reached`)).join(" · ")}
            </small>
          ) : null}
        </>
      )}
    </div>
  );
}

function hitText(sim: PlanSim | undefined): string {
  if (!sim) return "–";
  if (sim.hits === 0) return "0";
  return sim.uncertain_hits > 0 ? `≤${sim.hits}` : String(sim.hits);
}

function Comparison({ p, onChanged }: { p: PlanProvider; onChanged: () => void }) {
  const choose = async (s: PlanSim): Promise<void> => {
    const opt = p.catalog.find((c) => c.id === s.plan_id);
    const ok = await attempt(async () => {
      await savePlan(p.provider, s.plan_id, opt?.price ?? s.price, opt?.capacity ?? s.capacity);
      return true;
    }, tr(`${s.name} gesetzt`, `${s.name} set`));
    if (ok) onChanged();
  };
  return (
    <div class="mp-stats-compare-table">
      <small class="muted">{tr("Alle Abos im Vergleich · Zahl = wie oft das Limit im Monat erreicht worden wäre", "All plans compared · number = how often the limit would have been hit this month")}</small>
      <table class="mp-table mp-stats-table is-dense">
        <thead>
          <tr>
            <th>{tr("Abo", "Plan")}</th>
            <th class="num">{tr("Preis", "Price")}</th>
            {p.limits.map((l) => (
              <th key={l.id} class="num">
                {l.short_label}
              </th>
            ))}
            <th class="num">{tr("Gesamt", "Total")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {p.combined.map((s) => (
            <tr key={s.plan_id} class={s.current ? "is-selected" : ""}>
              <td>
                {s.name}
                {s.estimate ? <span class="faint" title={tr("Kapazität geschätzt", "Capacity estimated")}> ≈</span> : null}
                {s.current ? <span class="mp-stats-current"> ✓</span> : null}
              </td>
              <td class="num">{price(s.price)}</td>
              {p.limits.map((l) => {
                const sim = l.plans.find((x) => x.plan_id === s.plan_id);
                return (
                  <td key={l.id} class="num" style={{ color: (sim?.hits ?? 0) > 0 ? COLORS.blocked : COLORS.done }}>
                    {hitText(sim)}
                  </td>
                );
              })}
              <td class="num" style={{ color: s.hits > 0 ? COLORS.blocked : COLORS.done }}>
                {hitText(s)}
              </td>
              <td class="mp-stats-actions-cell">
                {!s.current ? (
                  <button type="button" class="mp-link" onClick={() => void choose(s)}>
                    {tr("wählen", "choose")}
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Recommendation({ p }: { p: PlanProvider }) {
  const r = p.recommendation;
  if (!r) return null;
  const same = r.plan_id === p.current.id;
  const Icon = same ? ThumbsUp : r.saving > 0 ? TrendingDown : TrendingUp;
  const color = same || r.saving > 0 ? COLORS.done : COLORS.warning;
  const title = same ? tr(`${p.current.name} passt`, `${p.current.name} fits`) : tr(`${r.name} hätte gereicht`, `${r.name} would have been enough`) + (r.saving > 0 ? tr(` – ${price(r.saving)} weniger`, ` – ${price(r.saving)} less`) : "");
  const detail = same
    ? r.hits === 0
      ? tr("Kein Limit erreicht; ein kleineres Abo hätte öfter gebremst.", "No limit hit; a smaller plan would have throttled more often.")
      : tr(`${r.hits}× Limit im Monat – selten genug für das günstigere Abo.`, `${r.hits}× limit this month – rare enough for the cheaper plan.`)
    : r.saving > 0
      ? tr(`Mit ${r.name} wäre das Limit ${r.hits}× erreicht worden.`, `With ${r.name} the limit would have been hit ${r.hits}×.`)
      : tr(`${p.current.name} war zu knapp; ${r.name} kostet ${price(-r.saving)} mehr im Monat.`, `${p.current.name} was too tight; ${r.name} costs ${price(-r.saving)} more per month.`);
  const free = p.without_limits;
  return (
    <div class="mp-stats-insight mp-stats-reco" style={{ "--mp-stats-tint": color }}>
      <span class="mp-stats-insight__icon">
        <Icon size={14} strokeWidth={2.4} />
      </span>
      <div>
        <b>{title}</b>
        <small>{detail}</small>
        {free && free.plan_id !== r.plan_id ? (
          <small class="faint">
            {tr("Ganz ohne Limit", "Without any limit")}: {free.name} ({free.saving >= 0 ? "−" : "+"}
            {price(Math.abs(free.saving))} / {tr("Monat", "month")})
          </small>
        ) : null}
      </div>
    </div>
  );
}

const AUTO = "__auto__";

function PlanEditor({ provider, close }: { provider: PlanProvider; close: (v: boolean | undefined) => void }) {
  const [planId, setPlanId] = useState(provider.current.source === "manual" ? provider.current.id : AUTO);
  const [priceText, setPriceText] = useState(String(provider.current.price));
  const [capacity, setCapacity] = useState(provider.current.capacity);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const priceValue = Number(priceText.replace(",", "."));
  const valid = planId === AUTO || (Number.isFinite(priceValue) && priceValue >= 0 && capacity >= 0.5 && capacity <= 100);

  const save = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      if (planId === AUTO) await savePlan(provider.provider, null);
      else await savePlan(provider.provider, planId, priceValue, capacity);
      close(true);
    } catch (e) {
      setError(e);
      setSaving(false);
    }
  };

  return (
    <DialogFrame
      title={provider.name}
      icon={CreditCard}
      onClose={() => close(undefined)}
      footer={
        <>
          <Button variant="ghost" onClick={() => close(undefined)}>
            {tr("Abbrechen", "Cancel")}
          </Button>
          <Button variant="primary" busy={saving} disabled={!valid} onClick={() => void save()}>
            {tr("Sichern", "Save")}
          </Button>
        </>
      }
    >
      <form
        class="mp-stats-editor"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) void save();
        }}
      >
        <label>
          <span>{tr("Abo", "Plan")}</span>
          <Select
            value={planId}
            options={[{ value: AUTO, label: tr("Automatisch", "Automatic") }, ...provider.catalog.map((c) => ({ value: c.id, label: `${c.name} · ${price(c.price)}${c.estimate ? " ≈" : ""}` }))]}
            onValue={(id) => {
              setPlanId(id);
              const opt = provider.catalog.find((c) => c.id === id);
              if (opt) {
                setPriceText(String(opt.price));
                setCapacity(opt.capacity);
              }
            }}
          />
        </label>
        <small class="muted">
          {planId === AUTO
            ? tr("Erkennung: Claude über das Konto von Claude Code (~/.claude.json), Codex über `omp usage`. Ohne Erkennung wird ein übliches Abo angenommen.", "Detection: Claude via the Claude Code account (~/.claude.json), Codex via `omp usage`. Without detection a common plan is assumed.")
            : tr("Preis und Kapazität lassen sich anpassen, z. B. für Preise in Euro oder Team-Tarife.", "Price and capacity can be adjusted, e.g. for prices in euro or team plans.")}
        </small>
        {planId !== AUTO ? (
          <>
            <label>
              <span>{tr("Preis / Monat (USD)", "Price / month (USD)")}</span>
              <label class="mp-input">
                <input inputMode="decimal" value={priceText} onInput={(e) => setPriceText((e.currentTarget as HTMLInputElement).value)} />
              </label>
            </label>
            <label>
              <span>
                {tr("Kapazität", "Capacity")} <b class="num">{fmtNumber(capacity, 1)}×</b>
              </span>
              <div class="row">
                <input type="range" class="grow mp-stats-range" min={0.5} max={40} step={0.5} value={capacity} onInput={(e) => setCapacity(Number((e.currentTarget as HTMLInputElement).value))} />
                <label class="mp-input mp-stats-capinput">
                  <input type="number" min={0.5} max={100} step={0.5} value={capacity} onInput={(e) => setCapacity(Number((e.currentTarget as HTMLInputElement).value))} />
                </label>
              </div>
              <small class="faint">{tr("relativ zum Basis-Abo des Anbieters", "relative to the provider's base plan")}</small>
            </label>
          </>
        ) : null}
        {error ? <ErrorBox error={error} /> : null}
      </form>
    </DialogFrame>
  );
}
