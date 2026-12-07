// Software hub: catalog tools with versions, install / update with confirmation (exact command, terms, herdr
// restart flow), live job logs, "update all" queue and refresh.

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { AlertTriangle, ArrowDownCircle, Check, Clock, Globe, MinusCircle, MoreHorizontal, Package, RefreshCw, Search, XOctagon } from "lucide-preact";
import { get, post } from "../../api/http.ts";
import { fmtRelative, tr } from "../../i18n.ts";
import { features } from "../../state/store.ts";
import { Button, EmptyState, ErrorBox, IconButton, Input, Meter, Pill, Section, Spinner, Toggle } from "../../ui/controls.tsx";
import { useAsync } from "../../ui/hooks.ts";
import { DialogFrame, openDialog, openMenu, toast } from "../../ui/overlay.tsx";
import { CommandLine, errCode, errText, ExtLink, isRunning, JobLog, Notice, SectionShell, terminalHint, usePoll, type SectionProps } from "./common.tsx";
import type { Job, SoftwareQueue, SoftwareStatus, SoftwareTool } from "./types.ts";

const CATEGORIES: { title: () => string; cats: string[] }[] = [
  { title: () => tr("Kern", "Core"), cats: ["core"] },
  { title: () => tr("Agenten", "Agents"), cats: ["agent"] },
  { title: () => tr("Terminal", "Terminal"), cats: ["terminal"] },
  { title: () => tr("Container", "Container"), cats: ["container"] },
  { title: () => tr("Werkzeuge", "Tools"), cats: ["dev", "tool"] },
];

function grouped(tools: SoftwareTool[]): { title: string; tools: SoftwareTool[] }[] {
  const known = new Set(CATEGORIES.flatMap((c) => c.cats));
  const out = CATEGORIES.map((c) => ({ title: c.title(), tools: tools.filter((t) => c.cats.includes(t.category)) }));
  out.push({ title: tr("Weitere", "Other"), tools: tools.filter((t) => !known.has(t.category)) });
  return out.filter((g) => g.tools.length > 0);
}

type ToolAction = "running" | "install" | "update" | "reinstall" | "manual-update" | "manual-install" | "none";

function toolAction(t: SoftwareTool): ToolAction {
  if (isRunning(t.job)) return "running";
  if (!t.installed) return t.can_install ? "install" : "manual-install";
  if (t.update_available) return t.can_update ? "update" : "manual-update";
  return t.can_update ? "reinstall" : "none";
}

/** Installed tools with an update the gateway can run; herdr last (like the gateway's queue). */
function updatable(tools: SoftwareTool[]): SoftwareTool[] {
  const list = tools.filter((t) => t.installed && t.update_available && t.can_update);
  return [...list.filter((t) => t.id !== "herdr"), ...list.filter((t) => t.id === "herdr")];
}

function queueRunning(q: SoftwareQueue | null | undefined): boolean {
  return !!q && q.finished_at === null;
}

function methodLabel(m: string | null | undefined): string {
  switch (m) {
    case "npm":
      return "npm";
    case "brew":
      return "Homebrew";
    case "cask":
      return "Cask";
    case "self":
      return tr("selbst", "self");
    case "script":
      return "Script";
    case "system":
      return tr("System", "system");
    default:
      return m ?? "–";
  }
}

function terms(t: SoftwareTool): string | null {
  const parts: string[] = [];
  if (t.note) parts.push(t.note);
  if (t.license) parts.push(`${tr("Lizenz", "License")}: ${t.license}${t.license_url ? ` – ${t.license_url}` : t.homepage ? ` – ${t.homepage}` : ""}`);
  return parts.length ? parts.join("\n") : null;
}

type When = "now" | "idle";

/** Confirmation: exact command, vendor terms, terminal hint; herdr gets the "when the last agent is done" choice. */
function confirmTool(tool: SoftwareTool, host: string, agentsWorking: number, changed: boolean): Promise<When | undefined> {
  return openDialog<When>((close) => {
    const restart = tool.installed && tool.restart_flow;
    const t = terms(tool);
    return (
      <DialogFrame
        title={tool.installed ? tr(`${tool.name} aktualisieren?`, `Update ${tool.name}?`) : tr(`${tool.name} installieren?`, `Install ${tool.name}?`)}
        icon={ArrowDownCircle}
        onClose={() => close(undefined)}
        footer={
          <>
            <Button variant="ghost" onClick={() => close(undefined)}>
              {tr("Abbrechen", "Cancel")}
            </Button>
            {restart ? (
              <>
                <Button onClick={() => close("idle")}>{tr("Wenn der letzte Agent fertig ist", "When the last agent is done")}</Button>
                <Button variant="danger" onClick={() => close("now")}>
                  {tr("Jetzt beenden und aktualisieren", "Quit and update now")}
                </Button>
              </>
            ) : (
              <Button variant="primary" autoFocus onClick={() => close("now")}>
                {tool.installed ? tr("Aktualisieren", "Update") : tr("Installieren", "Install")}
              </Button>
            )}
          </>
        }
      >
        <div class="mp-gateway-confirm">
          {changed ? <Notice tone="warning">{tr("Der Befehl hat sich inzwischen geändert – bitte erneut prüfen.", "The command has changed in the meantime – please check again.")}</Notice> : null}
          {restart ? (
            <>
              <p>
                {tr(
                  `herdr wird auf ${host} beendet – alle Sitzungen schließen, laufende Agents brechen ab. Danach öffnet sich ein Terminal, das herdr aktualisiert und neu startet.`,
                  `herdr will be stopped on ${host} – all sessions close, running agents are interrupted. Then a terminal opens that updates and restarts herdr.`,
                )}
              </p>
              <p class="muted">
                {agentsWorking === 0
                  ? tr("Gerade arbeitet kein Agent.", "No agent is working right now.")
                  : tr(`Gerade arbeiten ${agentsWorking} Agents.`, `${agentsWorking} agents are working right now.`)}
              </p>
            </>
          ) : (
            <>
              <p>{tr(`Auf ${host} wird ausgeführt:`, `Runs on ${host}:`)}</p>
              {tool.command ? <CommandLine command={tool.command} /> : null}
            </>
          )}
          {t ? <pre class="mp-gateway-terms">{t}</pre> : null}
          {tool.terminal ? <Notice tone="info">{terminalHint()}</Notice> : null}
        </div>
      </DialogFrame>
    );
  });
}

function confirmUpdateAll(list: SoftwareTool[], host: string): Promise<When | undefined> {
  const herdr = list.some((t) => t.restart_flow);
  return openDialog<When>((close) => (
    <DialogFrame
      title={list.length === 1 ? tr("1 Update installieren?", "Install 1 update?") : tr(`${list.length} Updates installieren?`, `Install ${list.length} updates?`)}
      icon={ArrowDownCircle}
      onClose={() => close(undefined)}
      footer={
        <>
          <Button variant="ghost" onClick={() => close(undefined)}>
            {tr("Abbrechen", "Cancel")}
          </Button>
          {herdr ? (
            <>
              <Button onClick={() => close("idle")}>{tr("herdr erst, wenn der letzte Agent fertig ist", "herdr once the last agent is done")}</Button>
              <Button variant="danger" onClick={() => close("now")}>
                {tr("Alles jetzt (herdr wird beendet)", "Everything now (herdr is stopped)")}
              </Button>
            </>
          ) : (
            <Button variant="primary" autoFocus onClick={() => close("now")}>
              {tr("Alle aktualisieren", "Update all")}
            </Button>
          )}
        </>
      }
    >
      <div class="mp-gateway-confirm">
        <p>{tr(`Nacheinander auf ${host}:`, `One after another on ${host}:`)}</p>
        <ul class="mp-gateway-plainlist">
          {list.map((t) => (
            <li key={t.id}>
              <span class="grow">{t.name}</span>
              <span class="num faint">
                {t.version ?? "?"} → {t.latest ?? "?"}
              </span>
            </li>
          ))}
        </ul>
        {herdr ? (
          <Notice tone="warning">
            {tr(
              "herdr kommt zuletzt: Es wird beendet (alle Sitzungen, laufende Agents brechen ab), im Terminal aktualisiert und neu gestartet.",
              "herdr comes last: it is stopped (all sessions, running agents are interrupted), updated in a terminal and restarted.",
            )}
          </Notice>
        ) : null}
      </div>
    </DialogFrame>
  ));
}

export function SoftwareSection({ visible, focus }: SectionProps) {
  const sw = useAsync((signal) => get<SoftwareStatus>("/api/software", undefined, signal), []);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState("");
  const [onlyUpdates, setOnlyUpdates] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const highlight = useRef<HTMLTableRowElement | null>(null);
  const data = sw.data;
  const tools = data?.tools ?? [];
  const host = data?.hostname ?? tr("dem Rechner", "the machine");
  const canUpdateAll = features.value.has("software-update-all");

  const runningTools = tools.filter((t) => isRunning(t.job));
  const anyRunning = runningTools.length > 0 || queueRunning(data?.queue);

  // Live job logs of running tools (light route), full status less often (versions, queue).
  usePoll(
    () => {
      if (!data) return;
      for (const t of runningTools) {
        void get<{ job: Job | null }>("/api/software/job", { tool: t.id }).then(
          (r) => {
            if (!r.job) return;
            const finished = r.job.state !== "running";
            sw.setData({ ...data, tools: data.tools.map((x) => (x.id === t.id ? { ...x, job: r.job } : x)) });
            if (finished) sw.reload();
          },
          () => {},
        );
      }
    },
    visible && runningTools.length > 0,
    1200,
  );
  usePoll(() => sw.reload(), visible && anyRunning, 5000);

  useEffect(() => {
    if (focus && highlight.current) highlight.current.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focus, data !== undefined]);

  const refresh = async (): Promise<void> => {
    setRefreshing(true);
    try {
      sw.setData(await get<SoftwareStatus>("/api/software", { refresh: 1 }));
    } catch (e) {
      toast(e, "error");
    } finally {
      setRefreshing(false);
    }
  };

  const start = async (tool: SoftwareTool, changed = false): Promise<void> => {
    const when = await confirmTool(tool, host, data?.agents_working ?? 0, changed);
    if (!when) return;
    try {
      const r = await post<{ job: Job }>("/api/software/install", { tool: tool.id, when, expect_command: tool.command ?? undefined });
      setExpanded((e) => ({ ...e, [tool.id]: true }));
      if (data) sw.setData({ ...data, busy: true, tools: data.tools.map((x) => (x.id === tool.id ? { ...x, job: r.job } : x)) });
      sw.reload();
    } catch (e) {
      if (errCode(e) === "command_changed") {
        const fresh = await get<SoftwareStatus>("/api/software").catch(() => null);
        if (fresh) sw.setData(fresh);
        const next = fresh?.tools.find((t) => t.id === tool.id);
        if (next && (next.command || next.restart_flow)) return start(next, true);
      }
      toast(errText(e), "error");
      sw.reload();
    }
  };

  const cancel = async (tool: SoftwareTool): Promise<void> => {
    try {
      await post("/api/software/cancel", { tool: tool.id });
    } catch (e) {
      toast(e, "error");
    }
    sw.reload();
  };

  const updateAll = async (): Promise<void> => {
    const list = updatable(tools);
    const when = await confirmUpdateAll(list, host);
    if (!when) return;
    try {
      await post("/api/software/update-all", { when });
    } catch (e) {
      toast(e, "error");
    }
    sw.reload();
  };

  const cancelAll = async (): Promise<void> => {
    try {
      await post("/api/software/cancel-all", {});
    } catch (e) {
      toast(e, "error");
    }
    sw.reload();
  };

  const visibleTools = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return tools.filter((t) => (!onlyUpdates || t.update_available) && (!q || t.name.toLowerCase().includes(q) || t.id.includes(q) || (t.description ?? "").toLowerCase().includes(q)));
  }, [tools, filter, onlyUpdates]);

  const ups = updatable(tools);
  const updateCount = tools.filter((t) => t.update_available && t.can_update).length;

  return (
    <SectionShell
      icon={Package}
      title={tr("Software", "Software")}
      subtitle={
        data ? (
          <>
            {updateCount > 0 ? <span class="mp-gateway-new">{tr(`${updateCount} Updates`, `${updateCount} updates`)}</span> : tr("alles aktuell", "all up to date")}
            {" · "}
            {tr("geprüft", "checked")} {data.checked_at ? fmtRelative(data.checked_at) : "–"}
            {data.gateway ? ` · Gateway ${data.gateway.version} · Node ${data.gateway.node}` : ""}
          </>
        ) : null
      }
      actions={
        <>
          {canUpdateAll && ups.length > 0 && !queueRunning(data?.queue) ? (
            <Button variant="primary" icon={ArrowDownCircle} disabled={data?.busy} onClick={() => void updateAll()}>
              {ups.length === 1 ? tr("Update installieren", "Install update") : tr(`Alle aktualisieren (${ups.length})`, `Update all (${ups.length})`)}
            </Button>
          ) : null}
          <Button icon={RefreshCw} busy={refreshing} onClick={() => void refresh()}>
            {tr("Auf Updates prüfen", "Check for updates")}
          </Button>
        </>
      }
    >
      {sw.error && !data ? <ErrorBox error={sw.error} onRetry={sw.reload} /> : null}
      {!data && sw.loading ? <EmptyState icon={Package} title={<Spinner />} /> : null}
      {data?.catalog?.error ? (
        <Notice tone="warning" icon={AlertTriangle}>
          {tr("Katalog", "Catalog")}: {data.catalog.error}
        </Notice>
      ) : null}
      {data?.queue ? <QueueCard queue={data.queue} tools={tools} onCancelAll={() => void cancelAll()} /> : null}
      {data ? (
        <>
          <div class="row mp-gateway-gap mp-gateway-filters">
            <Input icon={Search} value={filter} onValue={setFilter} placeholder={tr("Filtern …", "Filter …")} />
            <Toggle checked={onlyUpdates} onChange={setOnlyUpdates} label={tr("Nur Updates", "Updates only")} />
            <span class="mp-spacer" />
            {data.catalog ? (
              <span class="faint" title={data.catalog.path}>
                {tr("Katalog", "Catalog")}: {data.catalog.source === "kit" ? "MoonPoolKit" : tr("eingebaut", "built-in")}
              </span>
            ) : null}
          </div>
          <div class="mp-gateway-tablewrap">
            <table class="mp-table mp-gateway-tools">
              <thead>
                <tr>
                  <th>{tr("Werkzeug", "Tool")}</th>
                  <th>{tr("Installiert", "Installed")}</th>
                  <th>{tr("Neueste", "Latest")}</th>
                  <th class="mp-gateway-col-method">{tr("Methode", "Method")}</th>
                  <th class="mp-gateway-col-note">{tr("Hinweis", "Note")}</th>
                  <th class="mp-gateway-col-action" />
                </tr>
              </thead>
              {grouped(visibleTools).map((g) => (
                <tbody key={g.title}>
                  <tr class="mp-gateway-grouprow">
                    <td colSpan={6}>{g.title}</td>
                  </tr>
                  {g.tools.map((t) => {
                    const action = toolAction(t);
                    const showJob = t.job && (isRunning(t.job) || expanded[t.id] || t.job.state === "failed");
                    return [
                      <tr key={t.id} ref={focus === t.id ? highlight : undefined} class={`${focus === t.id ? "is-focus" : ""} ${t.installed ? "" : "is-missing"}`}>
                        <td>
                          <div class="mp-gateway-tool">
                            <span class={`mp-gateway-tool__icon ${t.installed ? (t.update_available ? "is-update" : "is-ok") : ""}`}>
                              <Package size={14} />
                            </span>
                            <div class="mp-gateway-tool__main">
                              <div class="row mp-gateway-gap-sm">
                                <strong>{t.name}</strong>
                                {t.required ? <Pill tone="accent">{tr("Pflicht", "required")}</Pill> : null}
                                {t.upstream?.newer === "release" ? <Pill tone="new">{t.upstream.release?.tag ?? "Release"}</Pill> : null}
                                {t.upstream?.newer === "main" ? (
                                  <Pill tone="info" title={tr("Nur Zwischenstände auf main", "Only in-between states on main")}>
                                    main{t.upstream.main?.commits_since_release ? ` +${t.upstream.main.commits_since_release}` : ""}
                                  </Pill>
                                ) : null}
                                {t.license ? (
                                  <ExtLink href={t.license_url} title={tr("Lizenz", "License")}>
                                    <Pill tone="neutral">{t.license}</Pill>
                                  </ExtLink>
                                ) : null}
                                {t.homepage ? (
                                  <ExtLink href={t.homepage} title={tr(`Homepage von ${t.name}`, `${t.name} homepage`)}>
                                    <Globe size={12} />
                                  </ExtLink>
                                ) : null}
                              </div>
                              <div class="faint truncate" title={t.path ?? t.description}>
                                {t.installed ? (t.path ?? t.description) : `${tr("nicht installiert", "not installed")} · ${t.description ?? ""}`}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td class="num">{t.installed ? (t.version ?? "?") : <span class="faint">–</span>}</td>
                        <td class="num">
                          {t.latest ? <span class={t.update_available ? "mp-gateway-new" : "muted"}>{t.latest}</span> : <span class="faint">–</span>}
                        </td>
                        <td class="mp-gateway-col-method muted">{methodLabel(t.method)}</td>
                        <td class="mp-gateway-col-note">
                          {action === "manual-update" ? (
                            <span class="muted mp-gateway-small">
                              {t.update_hint ?? tr(`MoonPool kann ${t.name} nicht selbst aktualisieren.`, `MoonPool cannot update ${t.name} itself.`)}
                            </span>
                          ) : t.note ? (
                            <span class="faint mp-gateway-small">{t.note}</span>
                          ) : null}
                          {t.terminal ? <Pill tone="info" title={terminalHint()}>Terminal</Pill> : null}
                        </td>
                        <td class="mp-gateway-col-action">
                          <div class="row mp-gateway-gap-sm mp-gateway-end">
                            {t.job && !isRunning(t.job) ? (
                              <IconButton
                                size="sm"
                                icon={t.job.state === "failed" ? XOctagon : Check}
                                label={tr("Protokoll", "Log")}
                                active={!!expanded[t.id]}
                                onClick={() => setExpanded((e) => ({ ...e, [t.id]: !e[t.id] }))}
                              />
                            ) : null}
                            {action === "running" ? <Spinner size={14} /> : null}
                            {action === "install" ? (
                              <Button size="sm" variant="primary" disabled={data.busy} onClick={() => void start(t)}>
                                {t.job?.state === "failed" ? tr("Erneut", "Retry") : tr("Installieren", "Install")}
                              </Button>
                            ) : null}
                            {action === "update" ? (
                              <Button size="sm" variant="primary" disabled={data.busy} onClick={() => void start(t)}>
                                {t.job?.state === "failed" ? tr("Erneut", "Retry") : tr("Update", "Update")}
                              </Button>
                            ) : null}
                            {action === "reinstall" ? (
                              <IconButton
                                size="sm"
                                icon={MoreHorizontal}
                                label={tr("Weitere Aktionen", "More actions")}
                                disabled={data.busy}
                                onClick={(e) => openMenu(e.currentTarget as HTMLElement, [{ label: tr("Neu installieren / aktualisieren", "Reinstall / update"), icon: ArrowDownCircle, onSelect: () => void start(t) }], { alignRight: true })}
                              />
                            ) : null}
                            {action === "manual-update" || action === "manual-install" ? <Pill tone="neutral">{tr("manuell", "manual")}</Pill> : null}
                          </div>
                        </td>
                      </tr>,
                      showJob && t.job ? (
                        <tr key={`${t.id}-job`} class="mp-gateway-jobrow">
                          <td colSpan={6}>
                            <JobLog
                              job={t.job}
                              compact
                              note={t.note}
                              terminal={t.terminal}
                              doneText={t.job.action === "install" ? tr("Installiert", "Installed") : tr("Aktualisiert", "Updated")}
                              onCancel={() => void cancel(t)}
                            />
                          </td>
                        </tr>
                      ) : null,
                    ];
                  })}
                </tbody>
              ))}
            </table>
          </div>
          {visibleTools.length === 0 ? <EmptyState icon={Search} title={tr("Keine Treffer", "No matches")} /> : null}
        </>
      ) : null}
    </SectionShell>
  );
}

function QueueCard({ queue, tools, onCancelAll }: { queue: SoftwareQueue; tools: SoftwareTool[]; onCancelAll: () => void }) {
  const running = queueRunning(queue);
  const recent = queue.finished_at !== null && Date.now() - queue.finished_at < 10 * 60_000;
  if (!running && !recent) return null;
  const name = (id: string): string => tools.find((t) => t.id === id)?.name ?? id;
  const finished = queue.done.length + queue.failed.length + queue.cancelled.length;
  const pending = queue.tools.some((id) => id !== queue.current && !queue.done.includes(id) && !queue.failed.includes(id) && !queue.cancelled.includes(id));
  const currentJob = tools.find((t) => t.id === queue.current)?.job;
  return (
    <Section
      title={tr("Updates", "Updates")}
      icon={ArrowDownCircle}
      actions={
        running ? (
          <Button size="sm" variant="danger" disabled={!pending && currentJob?.cancellable !== true} onClick={onCancelAll}>
            {tr("Rest abbrechen", "Cancel remaining")}
          </Button>
        ) : null
      }
    >
      {running ? (
        <>
          <div class="mp-gateway-queuehead">
            <strong>
              {queue.current
                ? tr(`${Math.min(finished + 1, queue.tools.length)} von ${queue.tools.length}: ${name(queue.current)}`, `${Math.min(finished + 1, queue.tools.length)} of ${queue.tools.length}: ${name(queue.current)}`)
                : tr("Warte auf laufendes Update …", "Waiting for the running update …")}
            </strong>
            <Meter value={finished / Math.max(queue.tools.length, 1)} tone="accent" />
          </div>
          <ul class="mp-gateway-plainlist">
            {queue.tools.map((id) => {
              const done = queue.done.includes(id);
              const failed = queue.failed.includes(id);
              const cancelled = queue.cancelled.includes(id);
              const current = queue.current === id;
              return (
                <li key={id} class={current ? "is-current" : ""}>
                  {done ? <Check size={13} class="mp-gateway-ok" /> : failed ? <XOctagon size={13} class="mp-gateway-bad" /> : cancelled ? <MinusCircle size={13} class="faint" /> : current ? <Spinner size={12} /> : <Clock size={13} class="faint" />}
                  <span class="grow">{name(id)}</span>
                  {current && currentJob?.phase === "waiting" ? <span class="faint">{tr("wartet auf Agents", "waiting for agents")}</span> : null}
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <Notice tone={queue.failed.length ? "warning" : "success"}>
          {[
            tr(`${queue.done.length} aktualisiert`, `${queue.done.length} updated`),
            queue.failed.length ? tr(`${queue.failed.length} fehlgeschlagen`, `${queue.failed.length} failed`) : null,
            queue.cancelled.length ? tr(`${queue.cancelled.length} abgebrochen`, `${queue.cancelled.length} cancelled`) : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Notice>
      )}
    </Section>
  );
}
