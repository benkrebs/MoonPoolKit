// Setup assistant: steps with items and state, agent / tool selection, "install missing" per all / step / item with
// confirmation of the exact commands, terminal commands on the Mac, live log, mark complete.

import { useState } from "preact/hooks";
import { AlertTriangle, ArrowDownCircle, BadgeCheck, CheckCircle2, Circle, CircleDashed, ExternalLink, Globe, Info, KeyRound, ListChecks, Loader2, RefreshCw, Terminal, XCircle } from "lucide-preact";
import { get, post, put } from "../../api/http.ts";
import { tr } from "../../i18n.ts";
import { Button, Checkbox, EmptyState, ErrorBox, IconButton, Meter, Pill, Section, Spinner } from "../../ui/controls.tsx";
import { useAsync } from "../../ui/hooks.ts";
import { DialogFrame, confirmDialog, openDialog, toast } from "../../ui/overlay.tsx";
import { expectedCommands, installableMissing, isExclusive, isSelected, missingRequired, toggleSelection } from "../../lib/gatewayAdmin.ts";
import { CommandLine, errCode, errText, ExtLink, isRunning, JobLog, Notice, SectionShell, usePoll, type SectionProps } from "./common.tsx";
import type { Job, SetupItem, SetupSelect, SetupStatus, SetupStep, SoftwareStatus } from "./types.ts";

type Scope = { kind: "all" } | { kind: "step"; id: string } | { kind: "item"; id: string };

function stateIcon(state: string, size = 15) {
  switch (state) {
    case "done":
      return <CheckCircle2 size={size} class="mp-gateway-ok" />;
    case "running":
      return <Loader2 size={size} class="mp-gateway-spin mp-gateway-accent" />;
    case "error":
      return <XCircle size={size} class="mp-gateway-bad" />;
    case "optional":
      return <CircleDashed size={size} class="faint" />;
    default:
      return <Circle size={size} class="mp-gateway-warn" />;
  }
}

function stateLabel(state: string): string {
  switch (state) {
    case "done":
      return tr("erledigt", "done");
    case "running":
      return tr("läuft", "running");
    case "error":
      return tr("Fehler", "error");
    case "optional":
      return tr("optional", "optional");
    case "todo":
      return tr("offen", "to do");
    default:
      return state;
  }
}

function itemTerms(item: SetupItem, sw: SoftwareStatus | undefined): string | null {
  const action = item.action;
  const toolId = action?.kind === "tool" && "tool" in action && typeof action.tool === "string" ? action.tool : null;
  const tool = toolId ? sw?.tools.find((t) => t.id === toolId) : undefined;
  const license = tool?.license ? `${tr("Lizenz", "License")}: ${tool.license}${tool.license_url || tool.homepage ? ` – ${tool.license_url ?? tool.homepage}` : ""}` : null;
  const note = item.note || tool?.note || null;
  return [note, license].filter(Boolean).join("\n") || null;
}

function confirmRun(status: SetupStatus, scope: Scope, sw: SoftwareStatus | undefined, host: string, changed: boolean): Promise<{ items: string[]; expect: Record<string, string> } | undefined> {
  const filter = scope.kind === "all" ? {} : scope.kind === "step" ? { step: scope.id } : { items: [scope.id] };
  const items = installableMissing(status.steps, filter) as SetupItem[];
  const expect = expectedCommands(status.steps, filter);
  const first = items[0];
  const title =
    scope.kind === "all"
      ? tr("Fehlendes installieren?", "Install what is missing?")
      : scope.kind === "step"
        ? tr("Schritt installieren?", "Install step?")
        : first?.action?.kind === "kit" && first.action.op === "update"
          ? tr(`${first.label} aktualisieren?`, `Update ${first.label}?`)
          : tr(`${first?.label ?? ""} installieren?`, `Install ${first?.label ?? ""}?`);
  return openDialog<{ items: string[]; expect: Record<string, string> }>(
    (close) => (
      <DialogFrame
        title={title}
        icon={ArrowDownCircle}
        onClose={() => close(undefined)}
        footer={
          <>
            <Button variant="ghost" onClick={() => close(undefined)}>
              {tr("Abbrechen", "Cancel")}
            </Button>
            <Button variant="primary" autoFocus disabled={items.length === 0} onClick={() => close({ items: items.map((i) => i.id), expect })}>
              {tr("Installieren", "Install")}
            </Button>
          </>
        }
      >
        <div class="mp-gateway-confirm">
          {changed ? <Notice tone="warning">{tr("Der Befehl hat sich auf dem Mac geändert – bitte erneut prüfen.", "The command changed on the Mac – please check again.")}</Notice> : null}
          <p>{tr(`Nacheinander auf ${host}:`, `One after another on ${host}:`)}</p>
          {items.map((item) => {
            const terms = itemTerms(item, sw);
            return (
              <div key={item.id} class="mp-gateway-confirm__item">
                <strong>{item.label}</strong>
                {item.command ? <CommandLine command={item.command} /> : null}
                {terms ? <pre class="mp-gateway-terms">{terms}</pre> : null}
              </div>
            );
          })}
        </div>
      </DialogFrame>
    ),
    { wide: true },
  );
}

export function SetupSection({ visible, go }: SectionProps) {
  const setup = useAsync((signal) => get<SetupStatus>("/api/setup", undefined, signal), []);
  const sw = useAsync((signal) => get<SoftwareStatus>("/api/software", undefined, signal), []);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const status = setup.data;
  const shownJob = job ?? status?.job ?? null;
  const running = isRunning(shownJob);
  const host = sw.data?.hostname ?? tr("dem Mac", "the Mac");

  // A running setup lives in `job` of GET /api/setup (no own job route).
  usePoll(
    () => {
      void get<SetupStatus>("/api/setup").then(
        (next) => {
          setup.setData(next);
          if (next.job && (!job || next.job.id === job.id)) setJob(next.job);
          else if (job && isRunning(job)) setJob({ ...job, state: "done" });
        },
        () => {},
      );
    },
    visible && running,
    1500,
  );

  const refresh = async (): Promise<void> => {
    setRefreshing(true);
    try {
      setup.setData(await get<SetupStatus>("/api/setup", { refresh: 1 }));
    } catch (e) {
      toast(e, "error");
    } finally {
      setRefreshing(false);
    }
  };

  const run = async (scope: Scope, changed = false): Promise<void> => {
    if (!status) return;
    const confirmed = await confirmRun(status, scope, sw.data, host, changed);
    if (!confirmed) return;
    setBusy(true);
    try {
      const body = { ...(scope.kind === "step" ? { step: scope.id } : {}), items: confirmed.items, expect: confirmed.expect };
      const r = await post<{ job: Job }>("/api/setup/run", body);
      setJob(r.job);
    } catch (e) {
      if (errCode(e) === "command_changed") {
        const fresh = await get<SetupStatus>("/api/setup").catch(() => null);
        if (fresh) {
          setup.setData(fresh);
          setBusy(false);
          // Re-ask with the fresh commands.
          const next = await confirmRun(fresh, scope, sw.data, host, true);
          if (next) {
            try {
              const r = await post<{ job: Job }>("/api/setup/run", { ...(scope.kind === "step" ? { step: scope.id } : {}), items: next.items, expect: next.expect });
              setJob(r.job);
            } catch (e2) {
              toast(errText(e2), "error");
            }
          }
          return;
        }
      }
      toast(errText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const openTerminal = async (command: string): Promise<void> => {
    const ok = await confirmDialog({
      title: tr("Terminal auf dem Mac öffnen?", "Open a terminal on the Mac?"),
      message: (
        <div class="mp-gateway-confirm">
          <p>{tr(`Auf ${host} öffnet sich ein Terminal mit:`, `A terminal opens on ${host} with:`)}</p>
          <CommandLine command={command} />
          <p class="muted">{tr("Dort ggf. die Anmeldung abschließen.", "Finish signing in there if needed.")}</p>
        </div>
      ),
      confirm: tr("Auf dem Mac öffnen", "Open on the Mac"),
    });
    if (!ok) return;
    try {
      await post("/api/setup/terminal", { command });
      toast(tr("Das Terminal ist auf dem Mac geöffnet. Danach hier aktualisieren.", "The terminal is open on the Mac. Refresh here afterwards."), "success", 6000);
    } catch (e) {
      toast(e, "error");
    }
  };

  const toggle = async (select: SetupSelect, tool: string): Promise<void> => {
    if (!status) return;
    setBusy(true);
    try {
      const next = toggleSelection(status.selection, select, tool);
      setup.setData(await put<SetupStatus>("/api/setup/selection", select.group === "agents" ? { agents: next.agents } : { tools: next.tools }));
    } catch (e) {
      toast(e, "error");
    } finally {
      setBusy(false);
    }
  };

  const setComplete = async (complete: boolean): Promise<void> => {
    setBusy(true);
    try {
      setup.setData(await post<SetupStatus>("/api/setup/complete", { complete }));
      if (complete) toast(tr("Einrichtung abgeschlossen", "Setup complete"), "success");
    } catch (e) {
      toast(e, "error");
    } finally {
      setBusy(false);
    }
  };

  const doneCount = status?.steps.filter((s) => s.state === "done").length ?? 0;
  const total = status?.steps.length ?? 0;
  const missing = status ? installableMissing(status.steps) : [];
  const required = status ? missingRequired(status.steps) : 0;

  return (
    <SectionShell
      icon={ListChecks}
      title={tr("Einrichtung", "Setup")}
      subtitle={status ? (status.complete ? tr("Einrichtung abgeschlossen", "Setup complete") : tr(`${doneCount} von ${total} Schritten erledigt`, `${doneCount} of ${total} steps done`)) : null}
      actions={<IconButton icon={RefreshCw} label={tr("Neu prüfen", "Check again")} busy={refreshing} onClick={() => void refresh()} />}
    >
      {setup.error && !status ? <ErrorBox error={setup.error} onRetry={setup.reload} /> : null}
      {!status && setup.loading ? <EmptyState icon={ListChecks} title={<Spinner />} /> : null}
      {status ? (
        <>
          {(status.warnings ?? []).map((w) => (
            <Notice key={w} tone="warning" icon={AlertTriangle}>
              {w}
            </Notice>
          ))}
          <div class="mp-gateway-setuphead">
            <div class="mp-gateway-setuphead__progress">
              <div class="row mp-gateway-gap">
                {status.complete ? <BadgeCheck size={18} class="mp-gateway-ok" /> : null}
                <strong>{status.complete ? tr("Einrichtung abgeschlossen", "Setup complete") : tr(`${doneCount} von ${total} Schritten erledigt`, `${doneCount} of ${total} steps done`)}</strong>
              </div>
              <Meter value={doneCount / Math.max(total, 1)} tone={status.complete ? "success" : "accent"} />
              <div class="mp-gateway-steps">
                {status.steps.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    class={`mp-gateway-stepchip is-${s.state}`}
                    title={stateLabel(s.state)}
                    onClick={() => document.getElementById(`mp-gateway-step-${s.id}`)?.scrollIntoView({ block: "start", behavior: "smooth" })}
                  >
                    {stateIcon(s.state, 12)} {s.title}
                  </button>
                ))}
              </div>
            </div>
            <div class="mp-gateway-setuphead__actions">
              {missing.length > 0 ? (
                <Button variant="primary" icon={ArrowDownCircle} disabled={busy || running} onClick={() => void run({ kind: "all" })}>
                  {tr(`Fehlendes installieren (${missing.length})`, `Install missing (${missing.length})`)}
                </Button>
              ) : null}
              {status.complete ? (
                <Button variant="ghost" disabled={busy} onClick={() => void setComplete(false)}>
                  {tr("Als nicht abgeschlossen markieren", "Mark as not complete")}
                </Button>
              ) : (
                <Button icon={BadgeCheck} disabled={busy} onClick={() => void setComplete(true)}>
                  {tr("Einrichtung abschließen", "Mark setup complete")}
                </Button>
              )}
            </div>
          </div>
          {!status.complete && required > 0 ? (
            <p class="faint mp-gateway-foot">
              {tr(
                "Es fehlen noch Pflicht-Bausteine. Du kannst die Einrichtung trotzdem abschließen und später hier fortsetzen.",
                "Required components are still missing. You can still mark setup complete and continue here later.",
              )}
            </p>
          ) : null}
          {shownJob ? <JobLog job={shownJob} title={tr("Installation", "Installation")} doneText={tr("Installation abgeschlossen", "Installation finished")} /> : null}
          <div class="mp-gateway-grid is-wide">
            {status.steps.map((step) => (
              <StepCard
                key={step.id}
                step={step}
                status={status}
                busy={busy || running}
                onToggle={(select, tool) => void toggle(select, tool)}
                onRun={(scope) => void run(scope)}
                onTerminal={(cmd) => void openTerminal(cmd)}
                onSecrets={(keys) => go("secrets", keys.join(","))}
              />
            ))}
          </div>
          <p class="faint mp-gateway-foot">
            {tr(
              "Der Mac installiert fehlende Werkzeuge nacheinander und richtet das MoonPoolKit ein. Befehle, die eine Anmeldung brauchen, öffnen ein Terminal auf dem Mac.",
              "The Mac installs missing tools one after another and sets up MoonPoolKit. Commands that need a sign-in open a terminal on the Mac.",
            )}
          </p>
        </>
      ) : null}
    </SectionShell>
  );
}

function StepCard({
  step,
  status,
  busy,
  onToggle,
  onRun,
  onTerminal,
  onSecrets,
}: {
  step: SetupStep;
  status: SetupStatus;
  busy: boolean;
  onToggle: (select: SetupSelect, tool: string) => void;
  onRun: (scope: Scope) => void;
  onTerminal: (command: string) => void;
  onSecrets: (keys: string[]) => void;
}) {
  const missing = installableMissing([step]);
  const select = step.select;
  return (
    <div id={`mp-gateway-step-${step.id}`} class={`mp-gateway-step is-${step.state}`}>
      <Section
        title={
          <span class="row mp-gateway-gap-sm">
            {stateIcon(step.state)} {step.title}
          </span>
        }
        actions={
          <>
            <Pill tone={step.state === "done" ? "success" : step.state === "error" ? "danger" : step.state === "running" ? "accent" : step.state === "optional" ? "neutral" : "warning"}>{stateLabel(step.state)}</Pill>
            {missing.length > 1 ? (
              <Button size="sm" icon={ArrowDownCircle} disabled={busy} onClick={() => onRun({ kind: "step", id: step.id })}>
                {tr("Schritt installieren", "Install step")}
              </Button>
            ) : null}
          </>
        }
      >
        {step.summary ? <p class="muted mp-gateway-small mp-gateway-stepsum">{step.summary}</p> : null}
        {select && select.options.length > 0 ? (
          <div class="mp-gateway-options">
            {select.options.map((o) => {
              const selected = isSelected(status.selection, select, o.tool);
              const exclusive = isExclusive(select, o.tool);
              return (
                <div key={o.tool} class={`mp-gateway-option ${selected ? "is-selected" : ""}`}>
                  {exclusive ? (
                    <label class="mp-gateway-radio">
                      <input type="radio" checked={selected} disabled={busy} onClick={() => onToggle(select, o.tool)} name={`${step.id}-${o.group ?? "one"}`} />
                    </label>
                  ) : (
                    <Checkbox checked={selected} disabled={busy} onChange={() => onToggle(select, o.tool)} />
                  )}
                  <div class="mp-gateway-option__main">
                    <div class="row mp-gateway-gap-sm">
                      <strong>{o.name}</strong>
                      {o.installed ? <Pill tone="success">{tr("installiert", "installed")}</Pill> : null}
                      {o.license ? (
                        <ExtLink href={o.license_url}>
                          <Pill tone="neutral">{o.license}</Pill>
                        </ExtLink>
                      ) : null}
                      {exclusive && o.group && o.group !== select.group ? <span class="faint mp-gateway-small">{tr(`${o.group} – nur eins`, `${o.group} – only one`)}</span> : null}
                      {o.homepage ? (
                        <ExtLink href={o.homepage} title={tr(`Homepage von ${o.name}`, `${o.name} homepage`)}>
                          <Globe size={12} />
                        </ExtLink>
                      ) : null}
                    </div>
                    {o.description ? <div class="muted mp-gateway-small">{o.description}</div> : null}
                    {o.note ? (
                      <div class="mp-gateway-note mp-gateway-small">
                        <Info size={11} /> {o.note}
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
        <ul class="mp-gateway-items">
          {step.items.map((item) => (
            <li key={item.id} class={item.ok ? "is-ok" : ""}>
              {stateIcon(item.ok ? "done" : item.optional ? "optional" : "todo", 14)}
              <div class="mp-gateway-items__main">
                <div>{item.label}</div>
                {item.detail ? <div class="muted mp-gateway-small">{item.detail}</div> : null}
                {!item.ok && item.note ? (
                  <div class="mp-gateway-note mp-gateway-small">
                    <Info size={11} /> {item.note}
                  </div>
                ) : null}
                {!item.ok && item.command ? <code class="faint mp-gateway-small mp-gateway-items__cmd">{item.command}</code> : null}
              </div>
              <ItemAction item={item} busy={busy} onRun={onRun} onTerminal={onTerminal} onSecrets={onSecrets} />
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

function ItemAction({ item, busy, onRun, onTerminal, onSecrets }: { item: SetupItem; busy: boolean; onRun: (scope: Scope) => void; onTerminal: (command: string) => void; onSecrets: (keys: string[]) => void }) {
  const a = item.action;
  if (!a) return null;
  switch (a.kind) {
    case "tool":
      return item.ok ? null : (
        <Button size="sm" variant="primary" disabled={busy} onClick={() => onRun({ kind: "item", id: item.id })}>
          {tr("Installieren", "Install")}
        </Button>
      );
    case "kit":
      return item.ok ? null : (
        <Button size="sm" variant="primary" disabled={busy} onClick={() => onRun({ kind: "item", id: item.id })}>
          {a.op === "update" ? tr("Aktualisieren", "Update") : tr("Installieren", "Install")}
        </Button>
      );
    case "terminal":
      return item.ok || typeof a.command !== "string" ? null : (
        <Button size="sm" icon={Terminal} onClick={() => onTerminal(String(a.command))}>
          {tr("Terminal öffnen", "Open terminal")}
        </Button>
      );
    case "open":
      return typeof a.url === "string" ? (
        <ExtLink href={a.url} title={tr(`${item.label} öffnen`, `Open ${item.label}`)}>
          <ExternalLink size={14} />
        </ExtLink>
      ) : null;
    case "secret": {
      const keys = Array.isArray(a.keys) ? a.keys.filter((k): k is string => typeof k === "string") : [];
      return (
        <Button size="sm" variant="ghost" icon={KeyRound} onClick={() => onSecrets(keys)}>
          {item.ok ? tr("Ändern", "Change") : tr("Eintragen", "Enter")}
        </Button>
      );
    }
    case "pair":
      return item.ok ? null : <span class="faint mp-gateway-small">{tr("Menüleiste → Koppeln …", "Menu bar → Pair …")}</span>;
    default:
      return null;
  }
}
