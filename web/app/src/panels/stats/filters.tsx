// Filter bar: range presets (+ custom dates), comparison toggle, provider/model/project/workspace/agent filters
// and removable chips. Options come from the summaries loaded so far (the API has no separate option list).

import { Bot, Building2, Cpu, Folder, Layers, PanelTop, RotateCcw } from "lucide-preact";
import { useRef } from "preact/hooks";
import { tr } from "../../i18n.ts";
import { fromDateInput, shortModel, toDateInput, type RangePreset } from "../../lib/stats.ts";
import { Button, Segmented, Select, Toggle } from "../../ui/controls.tsx";
import { Chip } from "./parts.tsx";
import { basename, filterIsEmpty, providerColor, providerName } from "./style.ts";
import type { StatsFilter, Summary } from "./types.ts";

export interface FilterOptions {
  providers: Map<string, string>;
  models: Map<string, string>;
  projects: Map<string, string>;
  /** key `session|workspace_id` → label */
  workspaces: Map<string, string>;
  agents: Map<string, string>;
}

/** Accumulates the filter options of every summary seen (so narrowing a filter keeps the alternatives). */
export function useFilterOptions(summary: Summary | undefined): FilterOptions {
  const ref = useRef<FilterOptions>({ providers: new Map(), models: new Map(), projects: new Map(), workspaces: new Map(), agents: new Map() });
  const seen = useRef<Summary | undefined>(undefined);
  if (summary && seen.current !== summary) {
    seen.current = summary;
    const o = ref.current;
    for (const g of summary.by_provider) if (g.provider) o.providers.set(g.provider, g.name ?? providerName(g.provider));
    for (const g of summary.by_model) if (g.model) o.models.set(g.model, `${shortModel(g.model)} · ${providerName(g.provider)}`);
    for (const g of summary.by_project) if (g.project) o.projects.set(g.project, g.name ?? basename(g.project));
    for (const g of summary.by_workspace) if (g.workspace_id && g.herdr_session) o.workspaces.set(`${g.herdr_session}|${g.workspace_id}`, g.workspace ?? g.workspace_id);
    for (const g of summary.by_agent) if (g.agent) o.agents.set(g.agent, g.agent);
  }
  return ref.current;
}

export function rangeLabel(r: RangePreset): string {
  switch (r) {
    case "today":
      return tr("Heute", "Today");
    case "7d":
      return tr("7 Tage", "7 days");
    case "30d":
      return tr("30 Tage", "30 days");
    case "month":
      return tr("Monat", "Month");
    case "90d":
      return tr("90 Tage", "90 days");
    case "year":
      return tr("1 Jahr", "1 year");
    case "all":
      return tr("Alles", "All");
    case "custom":
      return tr("Zeitraum …", "Custom …");
  }
}

export function comparisonLabel(r: RangePreset): string {
  switch (r) {
    case "today":
      return tr("Vortag", "previous day");
    case "7d":
      return tr("Vorwoche", "previous week");
    case "month":
    case "30d":
      return tr("Vormonat", "previous month");
    case "90d":
      return tr("Vorquartal", "previous quarter");
    case "year":
      return tr("Vorjahr", "previous year");
    default:
      return tr("Vorperiode", "previous period");
  }
}

const PRESETS: RangePreset[] = ["today", "7d", "30d", "month", "90d", "year", "all", "custom"];

function sortedOptions(map: Map<string, string>, all: string, current: string | undefined): { value: string; label: string }[] {
  const entries = [...map.entries()];
  if (current && !map.has(current)) entries.push([current, current]);
  entries.sort((a, b) => a[1].localeCompare(b[1]));
  return [{ value: "", label: all }, ...entries.map(([value, label]) => ({ value, label }))];
}

export function FilterBar({
  preset,
  from,
  to,
  compare,
  filter,
  options,
  showCompare = true,
  onRange,
  onCompare,
  onFilter,
}: {
  preset: RangePreset;
  from: number;
  to: number;
  compare: boolean;
  filter: StatsFilter;
  options: FilterOptions;
  showCompare?: boolean;
  onRange: (preset: RangePreset, from?: number, to?: number) => void;
  onCompare: (v: boolean) => void;
  onFilter: (f: StatsFilter) => void;
}) {
  const wsKey = filter.workspace_id && filter.herdr_session ? `${filter.herdr_session}|${filter.workspace_id}` : "";
  const set = (patch: Partial<StatsFilter>): void => {
    const next: StatsFilter = { ...filter, ...patch };
    for (const k of Object.keys(next) as (keyof StatsFilter)[]) if (next[k] === undefined || next[k] === "") delete next[k];
    onFilter(next);
  };
  return (
    <div class="mp-stats-filters">
      <div class="mp-stats-filters__row">
        <div class="mp-stats-filters__presets">
          <Segmented size="sm" value={preset} options={PRESETS.map((r) => ({ value: r, label: rangeLabel(r) }))} onValue={(r) => onRange(r, r === "custom" ? from : undefined, r === "custom" ? to : undefined)} />
        </div>
        {preset === "custom" ? (
          <div class="mp-stats-filters__dates">
            <input
              type="date"
              class="mp-stats-date"
              value={toDateInput(from)}
              max={toDateInput(to)}
              aria-label={tr("Von", "From")}
              onChange={(e) => {
                const v = fromDateInput((e.currentTarget as HTMLInputElement).value);
                if (v !== null) onRange("custom", v, to);
              }}
            />
            <span class="faint">–</span>
            <input
              type="date"
              class="mp-stats-date"
              value={toDateInput(to - 1)}
              min={toDateInput(from)}
              max={toDateInput(Date.now())}
              aria-label={tr("Bis", "To")}
              onChange={(e) => {
                const v = fromDateInput((e.currentTarget as HTMLInputElement).value, true);
                if (v !== null) onRange("custom", from, v);
              }}
            />
          </div>
        ) : null}
        {showCompare ? <Toggle checked={compare} onChange={onCompare} label={tr("Vergleich", "Compare")} /> : null}
      </div>
      <div class="mp-stats-filters__row">
        <Select label={tr("Anbieter", "Provider")} class={filter.provider ? "is-set" : ""} value={filter.provider ?? ""} options={sortedOptions(options.providers, tr("Alle Anbieter", "All providers"), filter.provider)} onValue={(v) => set({ provider: v || undefined })} />
        <Select label={tr("Modell", "Model")} class={filter.model ? "is-set" : ""} value={filter.model ?? ""} options={sortedOptions(options.models, tr("Alle Modelle", "All models"), filter.model)} onValue={(v) => set({ model: v || undefined })} />
        <Select label={tr("Projekt", "Project")} class={filter.project ? "is-set" : ""} value={filter.project ?? ""} options={sortedOptions(options.projects, tr("Alle Projekte", "All projects"), filter.project)} onValue={(v) => set({ project: v || undefined })} />
        <Select
          label="Workspace"
          class={wsKey ? "is-set" : ""}
          value={wsKey}
          options={sortedOptions(options.workspaces, tr("Alle Workspaces", "All workspaces"), wsKey || undefined)}
          onValue={(v) => {
            if (!v) return set({ workspace_id: undefined, herdr_session: filter.tab_id ? filter.herdr_session : undefined, workspace_label: undefined });
            const [session, id] = v.split("|");
            set({ herdr_session: session, workspace_id: id, workspace_label: options.workspaces.get(v), tab_id: undefined, tab_label: undefined });
          }}
        />
        <Select label="Agent" class={filter.agent ? "is-set" : ""} value={filter.agent ?? ""} options={sortedOptions(options.agents, tr("Alle Agenten", "All agents"), filter.agent)} onValue={(v) => set({ agent: v || undefined })} />
        {!filterIsEmpty(filter) ? (
          <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => onFilter({})}>
            {tr("Filter zurücksetzen", "Reset filters")}
          </Button>
        ) : null}
      </div>
      {!filterIsEmpty(filter) ? <FilterChips filter={filter} onFilter={onFilter} /> : null}
    </div>
  );
}

export function FilterChips({ filter, onFilter }: { filter: StatsFilter; onFilter: (f: StatsFilter) => void }) {
  const drop = (...keys: (keyof StatsFilter)[]): void => {
    const next = { ...filter };
    for (const k of keys) delete next[k];
    if (!next.workspace_id && !next.tab_id) delete next.herdr_session;
    onFilter(next);
  };
  return (
    <div class="mp-stats-chips">
      {filter.workspace_id || filter.workspace ? <Chip icon={Layers} text={filter.workspace_label ?? filter.workspace ?? "Workspace"} onRemove={() => drop("workspace_id", "workspace", "workspace_label")} /> : null}
      {filter.tab_id ? <Chip icon={PanelTop} text={[filter.workspace_label, filter.tab_label].filter(Boolean).join(" › ") || "Tab"} onRemove={() => drop("tab_id", "tab_label")} /> : null}
      {filter.project ? <Chip icon={Folder} text={basename(filter.project)} color="var(--foam)" onRemove={() => drop("project")} /> : null}
      {filter.provider ? <Chip icon={Building2} text={providerName(filter.provider)} color={providerColor(filter.provider)} onRemove={() => drop("provider")} /> : null}
      {filter.model ? <Chip icon={Cpu} text={shortModel(filter.model)} color="var(--tide)" onRemove={() => drop("model")} /> : null}
      {filter.agent ? <Chip icon={Bot} text={filter.agent} color="var(--muted)" onRemove={() => drop("agent")} /> : null}
    </div>
  );
}
