// Autark mode (`/api/autark*`): the plan of a project, or the overview of all plans when no folder is selected.

import { CloudCheck, LayoutList, MoonStar, RefreshCw, Save } from "lucide-preact";
import { useEffect } from "preact/hooks";
import { tr } from "../../i18n.ts";
import type { DirParams } from "../../shell/actions.ts";
import { definePanel, type PanelProps } from "../../shell/panels.ts";
import { Button, EmptyState, ErrorBox, IconButton, Meter, PanelFrame, Pill, Section, Spacer, Spinner, Toolbar } from "../../ui/controls.tsx";
import { useNow } from "../../ui/hooks.ts";
import { baseName, DirBar, tildePath, useDir } from "../feedback/common.tsx";
import { agentName, AutarkView, clock, phaseIcon, phaseTone, statusText } from "./AutarkView.tsx";
import { useAutarkModel, useAutarkOverview } from "./model.ts";
import type { AutarkOverview } from "./types.ts";
import "./autark.css";

type Params = DirParams & { overview?: boolean };

function AutarkPanel({ ctx }: PanelProps<Params>) {
  const { dir, following } = useDir(ctx);
  const showOverview = !!ctx.params.overview || !dir;
  const model = useAutarkModel(showOverview ? null : dir, ctx.visible && !showOverview);
  const overview = useAutarkOverview(ctx.visible && showOverview);
  const now = useNow(15_000) + (model.clockOffset || 0);
  const plan = model.plan;

  useEffect(() => {
    ctx.setTitle(showOverview ? tr("Autark-Modus", "Autark mode") : `${tr("Autark", "Autark")} · ${plan?.repo?.split("/").pop() ?? (dir ? baseName(dir) : "")}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showOverview, plan?.repo, dir]);

  // Cmd/Ctrl+S saves pending edits at once.
  useEffect(() => {
    if (!ctx.active) return;
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s" && model.dirty) {
        e.preventDefault();
        void model.save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ctx.active, model]);

  const toolbar = (
    <Toolbar>
      <DirBar ctx={ctx} dir={dir} following={following} label={!showOverview && plan ? (plan.repo ?? tildePath(plan.dir)) : undefined} />
      <Button size="sm" variant={showOverview ? "primary" : "ghost"} icon={LayoutList} onClick={() => ctx.updateParams({ overview: !ctx.params.overview })} disabled={!dir} title={tr("Alle Pläne", "All plans")}>
        {tr("Alle Pläne", "All plans")}
      </Button>
      <Spacer />
      {!showOverview && plan ? (
        model.saving ? (
          <span class="mp-autark-save faint">
            <Spinner size={12} /> {tr("Sichert …", "Saving …")}
          </span>
        ) : model.dirty ? (
          <Button size="sm" variant="primary" icon={Save} onClick={() => void model.save()} title="⌘S">
            {tr("Sichern", "Save")}
          </Button>
        ) : (
          <span class="mp-autark-save faint" title={tr("Gesichert", "Saved")}>
            <CloudCheck size={14} />
          </span>
        )
      ) : null}
      <IconButton icon={RefreshCw} label={tr("Neu laden", "Reload")} onClick={showOverview ? overview.reload : model.reload} />
    </Toolbar>
  );

  let body;
  if (showOverview) {
    body = <Overview data={overview.data} error={overview.error} now={now} onOpen={(p) => ctx.updateParams({ path: p, overview: false })} onRetry={overview.reload} />;
  } else if (plan) {
    body = <AutarkView model={model} nowMs={now} />;
  } else if (model.loadError) {
    body = (
      <EmptyState icon={MoonStar} title={tr("Autark-Modus nicht verfügbar", "Autark mode unavailable")} action={<Button variant="primary" onClick={model.reload}>{tr("Erneut versuchen", "Try again")}</Button>}>
        {model.loadError}
      </EmptyState>
    );
  } else {
    body = (
      <div class="mp-autark-loading is-center">
        <Spinner /> <span class="muted">{tr("Plan wird geladen …", "Loading plan …")}</span>
      </div>
    );
  }

  return (
    <div class="mp-autark-root">
      <PanelFrame toolbar={toolbar}>{body}</PanelFrame>
    </div>
  );
}

function Overview({ data, error, now, onOpen, onRetry }: { data: AutarkOverview | null; error: string | null; now: number; onOpen: (dir: string) => void; onRetry: () => void }) {
  if (!data) return error ? <ErrorBox error={error} onRetry={onRetry} /> : <div class="mp-autark-loading is-center"><Spinner /></div>;
  const tz = data.timezone;
  const nowMs = data.now + (now - Date.now());
  return (
    <div class="mp-autark-overview">
      {error ? <ErrorBox error={error} onRetry={onRetry} /> : null}
      <Section title={tr("Pläne", "Plans")} icon={MoonStar}>
        {data.plans.length === 0 ? (
          <EmptyState icon={MoonStar} title={tr("Noch keine Pläne", "No plans yet")}>
            {tr("Wähle ein Pane in einem Git-Repository, um dessen Autark-Plan einzurichten.", "Pick a pane in a Git repository to set up its autark plan.")}
          </EmptyState>
        ) : (
          <table class="mp-table mp-autark-plans">
            <thead>
              <tr>
                <th>{tr("Projekt", "Project")}</th>
                <th>{tr("Status", "Status")}</th>
                <th class="num">{tr("Warteschlange", "Queue")}</th>
                <th>{tr("Agent", "Agent")}</th>
                <th>{tr("Zeitplan", "Schedule")}</th>
              </tr>
            </thead>
            <tbody>
              {data.plans.map((p) => {
                const Icon = phaseIcon(p.state.phase);
                const text = statusText(p, nowMs, tz);
                return (
                  <tr key={p.dir} class="is-link" onClick={() => onOpen(p.dir)}>
                    <td>
                      <div>{p.repo ?? baseName(p.dir)}</div>
                      <div class="faint mp-autark-plans__dir">{tildePath(p.dir)}</div>
                    </td>
                    <td>
                      <span class={`mp-autark-phase ${phaseTone(p.state.phase)}`}>
                        <Icon size={13} /> {text.title}
                      </span>
                      {text.detail ? <div class="faint mp-autark-plans__detail">{text.detail}</div> : null}
                    </td>
                    <td class="num">{p.queue.length}</td>
                    <td>{agentName(p.agent)}</td>
                    <td class="faint">
                      {p.mode === "all_in" ? "All in" : p.windows.map((w) => `${w.start}–${w.end}`).join(", ") || "–"}
                      {p.state.next_start ? <div>{tr("Start", "Start")} {clock(p.state.next_start, nowMs, tz)}</div> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Section>
      {data.quota.length > 0 ? (
        <Section title={tr("Kontingent", "Quota")}>
          <div class="mp-autark-quota">
            {data.quota.map((q) => (
              <div key={q.provider} class="mp-autark-quota__item">
                <strong>{q.name}</strong>
                {q.windows.map((w) => (
                  <div key={w.label} class="mp-autark-quota__row">
                    <span class="mp-autark-caprow__label">{w.label}</span>
                    <Meter value={w.used} label={w.used === null ? undefined : `${Math.round(w.used * 100)} %`} />
                    <span class="faint num">{w.used === null ? "–" : `${Math.round(w.used * 100)} %`}</span>
                    {typeof w.resets_at === "number" ? <Pill tone="neutral">{clock(w.resets_at, nowMs, tz)}</Pill> : null}
                  </div>
                ))}
              </div>
            ))}
          </div>
          <p class="mp-autark-hint faint">{tr(`Zeitzone des Gateways: ${tz}`, `Gateway time zone: ${tz}`)}</p>
        </Section>
      ) : null}
    </div>
  );
}

definePanel<Params>({
  kind: "autark",
  title: (p) => (p.path ? `${tr("Autark", "Autark")} · ${baseName(p.path)}` : tr("Autark-Modus", "Autark mode")),
  icon: MoonStar,
  component: AutarkPanel,
  placement: "center",
  instanceId: (p) => `autark:${p.path ?? ""}`,
  feature: "autark",
  minimumWidth: 320,
  menu: {
    group: "insight",
    order: 30,
    label: () => tr("Autark-Modus", "Autark mode"),
    description: () => tr("Issues autonom in Zeitfenstern abarbeiten lassen", "Let agents work through issues autonomously in time windows"),
  },
});
