// Autark mode of one project: status card, queue (drag & drop), schedule with 24h timeline, agent/provider, caps,
// question policy and history (parity with iOS AutarkSheet).

import {
  ArrowDown,
  ArrowUp,
  BadgeCheck,
  CalendarClock,
  ChevronRight,
  CircleDot,
  CirclePause,
  CircleX,
  Clock,
  Cpu,
  FastForward,
  Gauge,
  GripVertical,
  History,
  Infinity as InfinityIcon,
  ListOrdered,
  MessageCircleQuestion,
  Moon,
  MoonStar,
  OctagonX,
  Plus,
  SkipForward,
  Sun,
  Trash2,
  X,
  Zap,
} from "lucide-preact";
import type { LucideIcon } from "lucide-preact";
import { useState } from "preact/hooks";
import { lang, tr } from "../../i18n.ts";
import {
  addToQueue,
  derivedProvider,
  formatLength,
  isOvernight,
  moveItem,
  parseHHMM,
  relativeClock,
  suggestWindow,
  windowLength,
  type CapSetting,
  type PlanSettings,
  type TimeWindow,
} from "../../lib/autarkTime.ts";
import { openIssues, openPane } from "../../shell/actions.ts";
import { findPane } from "../../state/store.ts";
import { Button, IconButton, Pill, Section, Segmented, Select, Toggle } from "../../ui/controls.tsx";
import { confirmDialog, openMenu } from "../../ui/overlay.tsx";
import { pickBacklog } from "./Backlog.tsx";
import type { AutarkModel } from "./model.ts";
import { Timeline } from "./Timeline.tsx";
import type { AutarkHistoryEntry, AutarkPlan, GatewayText, QuotaProvider } from "./types.ts";

export const AGENTS = ["omp", "claude", "codex", "pi"];

export function agentName(kind: string): string {
  return ({ claude: "Claude Code", codex: "Codex", omp: "omp", pi: "pi" } as Record<string, string>)[kind] ?? kind;
}

export function gatewayText(t: GatewayText | undefined): string | null {
  if (!t) return null;
  if (typeof t === "string") return t;
  return (lang.value === "en" ? t.en : t.de) ?? t.de ?? t.en ?? null;
}

export function clock(ms: number, nowMs: number, timezone: string): string {
  return relativeClock(ms, nowMs, timezone, { tomorrow: tr("morgen", "tomorrow"), yesterday: tr("gestern", "yesterday"), locale: lang.value === "en" ? "en-US" : "de-DE" });
}

export function phaseIcon(phase: string): LucideIcon {
  switch (phase) {
    case "off":
      return Moon;
    case "idle":
      return MoonStar;
    case "waiting_window":
      return Clock;
    case "waiting_quota":
      return Gauge;
    case "running":
      return Zap;
    case "paused":
      return CirclePause;
    case "waiting_input":
      return MessageCircleQuestion;
    case "finished":
      return BadgeCheck;
    default:
      return CircleDot;
  }
}

/** CSS tone class of a phase. */
export function phaseTone(phase: string): string {
  switch (phase) {
    case "running":
      return "is-running";
    case "waiting_input":
      return "is-blocked";
    case "paused":
    case "waiting_quota":
      return "is-warn";
    case "finished":
      return "is-done";
    case "waiting_window":
    case "idle":
      return "is-steel";
    default:
      return "is-muted";
  }
}

function queueCount(n: number): string {
  return n === 1 ? tr("1 Issue in der Warteschlange", "1 issue in the queue") : tr(`${n} Issues in der Warteschlange`, `${n} issues in the queue`);
}

/** Headline + detail of the status card (iOS AutarkWording.status). */
export function statusText(plan: AutarkPlan, nowMs: number, timezone: string): { title: string; detail: string | null } {
  const s = plan.state;
  const next = s.next_start ? clock(s.next_start, nowMs, timezone) : null;
  const reason = gatewayText(s.reason);
  switch (s.phase) {
    case "off":
      return { title: tr("Aus", "Off"), detail: plan.queue.length === 0 ? tr("Wähle Issues für die Warteschlange.", "Pick issues for the queue.") : queueCount(plan.queue.length) };
    case "idle":
      return { title: tr("Bereit", "Ready"), detail: plan.queue.length === 0 ? tr("Warteschlange leer", "Queue empty") : queueCount(plan.queue.length) };
    case "waiting_window":
      return { title: next ? tr(`Wartet auf Zeitfenster – Start ${next}`, `Waiting for time window – start ${next}`) : tr("Wartet auf Zeitfenster", "Waiting for time window"), detail: reason };
    case "waiting_quota":
      return { title: next ? tr(`Wartet auf Kontingent – Start ${next}`, `Waiting for quota – start ${next}`) : tr("Wartet auf Kontingent", "Waiting for quota"), detail: reason };
    case "running":
      return {
        title: s.current ? tr(`Arbeitet an #${s.current.number} ${s.current.title}`, `Working on #${s.current.number} ${s.current.title}`) : tr("Arbeitet …", "Working …"),
        detail: s.current ? tr(`seit ${clock(s.current.started_at, nowMs, timezone)}`, `since ${clock(s.current.started_at, nowMs, timezone)}`) : null,
      };
    case "paused":
      return { title: reason ? tr(`Pausiert: ${reason}`, `Paused: ${reason}`) : tr("Pausiert", "Paused"), detail: next ? tr(`Weiter ab ${next}`, `Continues from ${next}`) : null };
    case "waiting_input":
      return { title: tr("Wartet auf Eingabe", "Waiting for input"), detail: s.current ? `#${s.current.number} ${s.current.title}` : reason };
    case "finished":
      return { title: tr("Fertig", "Finished"), detail: tr("Warteschlange abgearbeitet", "Queue done") };
    default:
      return { title: tr("Unbekannter Status", "Unknown state"), detail: reason };
  }
}

function percent(f: number | null | undefined): string {
  return f === null || f === undefined ? "–" : `${Math.round(f * 100)} %`;
}

export function AutarkView({ model, nowMs }: { model: AutarkModel; nowMs: number }) {
  const plan = model.plan;
  if (!plan) return null;
  const timezone = model.overview?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const quota = model.overview?.quota ?? [];
  const effective = plan.provider ?? derivedProvider(plan.agent);
  const providerIds = [...new Set([...quota.map((q) => q.provider), ...plan.caps.map((c) => c.provider), ...(plan.provider ? [plan.provider] : [])])];
  const providerName = (id: string): string => quota.find((q) => q.provider === id)?.name ?? id;
  const set = <K extends keyof PlanSettings>(key: K, value: PlanSettings[K]): void => model.edit((s) => ({ ...s, [key]: value }));

  return (
    <div class="mp-autark-grid">
      <div class="mp-autark-col">
        {model.actionError ? (
          <div class="mp-autark-banner is-error" onClick={model.clearActionError}>
            <OctagonX size={14} />
            <span class="grow">{model.actionError}</span>
            <X size={14} />
          </div>
        ) : null}
        <StatusCard plan={plan} model={model} nowMs={nowMs} timezone={timezone} />
        <QueueSection plan={plan} model={model} />
        <HistorySection plan={plan} nowMs={nowMs} timezone={timezone} />
      </div>
      <div class="mp-autark-col">
        <ScheduleSection plan={plan} model={model} quota={quota} effective={effective} timezone={timezone} nowMs={nowMs} />
        <Section title={tr("Agent", "Agent")} icon={Cpu}>
          <div class="mp-autark-form">
            <label>{tr("Agent", "Agent")}</label>
            <Select value={plan.agent} options={(AGENTS.includes(plan.agent) ? AGENTS : [...AGENTS, plan.agent]).map((a) => ({ value: a, label: agentName(a) }))} onValue={(v) => set("agent", v)} label={tr("Agent", "Agent")} />
            <label>{tr("Anbieter", "Provider")}</label>
            <Select
              value={plan.provider ?? ""}
              options={[
                { value: "", label: derivedProvider(plan.agent) ? tr(`Automatisch (${providerName(derivedProvider(plan.agent)!)})`, `Automatic (${providerName(derivedProvider(plan.agent)!)})`) : tr("Automatisch", "Automatic") },
                ...providerIds.map((id) => ({ value: id, label: providerName(id) })),
              ]}
              onValue={(v) => set("provider", v || null)}
              label={tr("Anbieter", "Provider")}
            />
          </div>
          <p class="mp-autark-hint faint">{tr("Der Agent startet je Issue in einem eigenen Tab „Autark #N“. Der Anbieter bestimmt, welches Kontingent geprüft wird.", "The agent starts in its own tab “Autark #N” per issue. The provider decides which quota is checked.")}</p>
        </Section>
        <CapsSection plan={plan} model={model} quota={quota} providerIds={providerIds} providerName={providerName} effective={effective} />
        <Section title={tr("Rückfragen", "Questions")} icon={MessageCircleQuestion}>
          <div class="mp-autark-form">
            <label>{tr("Bei Rückfragen", "On questions")}</label>
            <Segmented
              size="sm"
              value={plan.on_question}
              options={[
                { value: "skip", label: tr("Überspringen", "Skip") },
                { value: "wait", label: tr("Warten", "Wait") },
              ]}
              onValue={(v) => set("on_question", v)}
            />
            {plan.on_question === "skip" ? (
              <>
                <label>{tr("Überspringen nach", "Skip after")}</label>
                <span class="row">
                  <input
                    class="mp-autark-number"
                    type="number"
                    min={1}
                    max={120}
                    step={plan.question_timeout_min < 10 ? 1 : 5}
                    value={plan.question_timeout_min}
                    onChange={(e) => {
                      const v = Math.round(Number((e.currentTarget as HTMLInputElement).value));
                      if (Number.isFinite(v)) set("question_timeout_min", Math.max(1, Math.min(120, v)));
                    }}
                  />
                  <span class="muted">min</span>
                </span>
              </>
            ) : null}
          </div>
          <p class="mp-autark-hint faint">
            {plan.on_question === "wait"
              ? tr("Der Lauf hält an, bis du im Pane antwortest.", "The run stops until you answer in the pane.")
              : tr("Das Issue bleibt „In progress“, du bekommst eine Mitteilung und es geht mit dem nächsten weiter.", "The issue stays “In progress”, you get a notification and the run continues with the next one.")}
          </p>
        </Section>
      </div>
    </div>
  );
}

function StatusCard({ plan, model, nowMs, timezone }: { plan: AutarkPlan; model: AutarkModel; nowMs: number; timezone: string }) {
  const text = statusText(plan, nowMs, timezone);
  const Icon = phaseIcon(plan.state.phase);
  const current = plan.state.current;
  const pane = current ? findPane({ session: current.session, paneId: current.pane_id }) : undefined;
  const skip = async (): Promise<void> => {
    const ok = await confirmDialog({
      title: tr("Aktuelles Issue überspringen?", "Skip the current issue?"),
      message: tr(
        "Der Agent wird unterbrochen, das Issue bleibt „In progress“ und landet im Verlauf. Danach geht es mit dem nächsten weiter.",
        "The agent is interrupted, the issue stays “In progress” and goes to the history. Then the run continues with the next one.",
      ),
      confirm: tr("Überspringen", "Skip"),
      danger: true,
    });
    if (ok) await model.skip();
  };
  const windowSummary = plan.windows.length === 0 ? tr("Kein Zeitfenster", "No time window") : plan.windows.map((w) => `${w.start}–${w.end}`).join(", ");
  return (
    <section class={`mp-autark-status ${phaseTone(plan.state.phase)}`}>
      <div class="mp-autark-status__top">
        <span class="mp-autark-status__icon">
          <Icon size={20} />
        </span>
        <div class="grow">
          <div class="mp-autark-status__title">{text.title}</div>
          {text.detail ? <div class="mp-autark-status__detail muted">{text.detail}</div> : null}
        </div>
        <Toggle checked={plan.enabled} disabled={model.busyAction} onChange={(on) => void model.setEnabled(on)} label={plan.enabled ? tr("An", "On") : tr("Aus", "Off")} />
      </div>
      {current ? (
        <button type="button" class="mp-autark-current" onClick={() => openPane({ session: current.session, paneId: current.pane_id })} disabled={!pane} title={pane ? undefined : tr("Pane nicht gefunden", "Pane not found")}>
          <Zap size={14} />
          <div class="grow">
            <div class="truncate">
              #{current.number} {current.title}
            </div>
            <div class="faint mp-autark-current__sub">
              Autark #{current.number} · {agentName(plan.agent)} · {current.session}
            </div>
          </div>
          <span class="mp-autark-current__open">{tr("Pane öffnen", "Open pane")}</span>
          <ChevronRight size={14} />
        </button>
      ) : null}
      <div class="mp-autark-status__foot">
        {current ? (
          <Button size="sm" variant="danger" icon={SkipForward} disabled={model.busyAction} onClick={() => void skip()}>
            {tr("Aktuelles Issue überspringen", "Skip current issue")}
          </Button>
        ) : plan.state.next_start && !["waiting_window", "waiting_quota", "paused"].includes(plan.state.phase) ? (
          <span class="faint row">
            <Clock size={12} /> {tr("Nächster Start", "Next start")} {clock(plan.state.next_start, nowMs, timezone)}
          </span>
        ) : (
          <span class="faint row">
            {plan.mode === "all_in" ? <InfinityIcon size={12} /> : <CalendarClock size={12} />} {plan.mode === "all_in" ? tr("All in", "All in") : windowSummary}
          </span>
        )}
        {current ? (
          <IconButton size="sm" icon={CircleDot} label={tr("Issue öffnen", "Open issue")} onClick={() => openIssues(plan.dir, current.number)} />
        ) : null}
      </div>
    </section>
  );
}

function QueueSection({ plan, model }: { plan: AutarkPlan; model: AutarkModel }) {
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const queue = plan.queue;
  const setQueue = (q: typeof queue): void => model.edit((s) => ({ ...s, queue: q }));
  const add = async (): Promise<void> => {
    const items = await pickBacklog(plan.dir, new Set(queue.map((q) => q.number)));
    if (items?.length) model.edit((s) => ({ ...s, queue: addToQueue(s.queue, items) }));
  };
  const clear = async (): Promise<void> => {
    if (await confirmDialog({ title: tr("Warteschlange leeren?", "Clear the queue?"), confirm: tr("Leeren", "Clear"), danger: true })) setQueue([]);
  };
  const drop = (): void => {
    if (dragFrom !== null && dropAt !== null && dropAt !== dragFrom && dropAt !== dragFrom + 1) setQueue(moveItem(queue, dragFrom, dropAt));
    setDragFrom(null);
    setDropAt(null);
  };
  return (
    <Section
      title={tr("Warteschlange", "Queue")}
      icon={ListOrdered}
      actions={
        <>
          {queue.length > 0 ? <IconButton size="sm" icon={Trash2} label={tr("Warteschlange leeren", "Clear queue")} onClick={() => void clear()} /> : null}
          <Button size="sm" icon={Plus} onClick={() => void add()}>
            {tr("Issues hinzufügen", "Add issues")}
          </Button>
        </>
      }
    >
      {queue.length === 0 ? <p class="muted mp-autark-hint">{tr("Noch keine Issues ausgewählt.", "No issues chosen yet.")}</p> : null}
      <ol class="mp-autark-queue" onDragOver={(e) => e.preventDefault()} onDrop={drop}>
        {queue.map((item, i) => {
          const isCurrent = plan.state.current?.number === item.number;
          return (
            <li
              key={item.number}
              class={`${isCurrent ? "is-current" : ""} ${dragFrom === i ? "is-dragging" : ""} ${dropAt === i ? "is-drop-before" : ""} ${dropAt === queue.length && i === queue.length - 1 ? "is-drop-after" : ""}`}
              draggable
              tabIndex={0}
              onDragStart={(e) => {
                setDragFrom(i);
                e.dataTransfer?.setData("text/plain", String(item.number));
                if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
              }}
              onDragEnd={() => {
                setDragFrom(null);
                setDropAt(null);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                setDropAt(e.clientY > rect.top + rect.height / 2 ? i + 1 : i);
              }}
              onKeyDown={(e) => {
                if (e.altKey && e.key === "ArrowUp" && i > 0) setQueue(moveItem(queue, i, i - 1));
                else if (e.altKey && e.key === "ArrowDown" && i < queue.length - 1) setQueue(moveItem(queue, i, i + 2));
                else if (e.key === "Delete" || e.key === "Backspace") setQueue(queue.filter((q) => q.number !== item.number));
                else return;
                e.preventDefault();
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                openMenu(e, [
                  { label: tr("Issue öffnen", "Open issue"), icon: CircleDot, onSelect: () => openIssues(plan.dir, item.number) },
                  { label: tr("Nach oben", "Move to top"), icon: ArrowUp, disabled: i === 0, onSelect: () => setQueue(moveItem(queue, i, 0)) },
                  { label: tr("Nach unten", "Move to bottom"), icon: ArrowDown, disabled: i === queue.length - 1, onSelect: () => setQueue(moveItem(queue, i, queue.length)) },
                  { separator: true, label: "" },
                  { label: tr("Entfernen", "Remove"), icon: Trash2, danger: true, onSelect: () => setQueue(queue.filter((q) => q.number !== item.number)) },
                ]);
              }}
            >
              <GripVertical size={14} class="mp-autark-queue__grip" />
              <span class="mp-autark-queue__index">{i + 1}</span>
              <div class="grow">
                <div class="mp-autark-queue__title">{item.title}</div>
                <div class="row faint mp-autark-queue__meta">
                  <span class="mono">#{item.number}</span>
                  {isCurrent ? <span class="mp-autark-queue__running">{tr("läuft", "running")}</span> : null}
                </div>
              </div>
              <span class="mp-autark-queue__actions">
                <IconButton size="sm" icon={ArrowUp} label={tr("Nach oben (Alt+↑)", "Up (Alt+↑)")} disabled={i === 0} onClick={() => setQueue(moveItem(queue, i, i - 1))} />
                <IconButton size="sm" icon={ArrowDown} label={tr("Nach unten (Alt+↓)", "Down (Alt+↓)")} disabled={i === queue.length - 1} onClick={() => setQueue(moveItem(queue, i, i + 2))} />
                <IconButton size="sm" icon={X} label={tr("Entfernen", "Remove")} onClick={() => setQueue(queue.filter((q) => q.number !== item.number))} />
              </span>
            </li>
          );
        })}
      </ol>
      <p class="mp-autark-hint faint">{tr("Wird von oben nach unten abgearbeitet. Ziehen zum Sortieren (oder Alt+↑/↓), Entf entfernt.", "Processed top to bottom. Drag to reorder (or Alt+↑/↓), Delete removes.")}</p>
    </Section>
  );
}

function ScheduleSection({ plan, model, quota, effective, timezone, nowMs }: { plan: AutarkPlan; model: AutarkModel; quota: QuotaProvider[]; effective: string | null; timezone: string; nowMs: number }) {
  const addWindow = (w: TimeWindow): void =>
    model.edit((s) => (s.windows.some((x) => x.start === w.start && x.end === w.end) ? { ...s, mode: "windows" } : { ...s, mode: "windows", windows: [...s.windows, w] }));
  const removeWindow = (index: number): void => model.edit((s) => ({ ...s, windows: s.windows.filter((_, i) => i !== index) }));
  const updateWindow = (index: number, key: keyof TimeWindow, raw: string): void => {
    const value = raw.slice(0, 5);
    if (parseHHMM(value) === null) return;
    model.edit((s) => ({ ...s, windows: s.windows.map((w, i) => (i === index ? { ...w, [key]: value } : w)) }));
  };
  return (
    <Section
      title={tr("Zeitplan", "Schedule")}
      icon={CalendarClock}
      actions={
        <Segmented
          size="sm"
          value={plan.mode}
          options={[
            { value: "windows", label: tr("Zeitfenster", "Time windows") },
            { value: "all_in", label: "All in" },
          ]}
          onValue={(v) => model.edit((s) => ({ ...s, mode: v }))}
        />
      }
    >
      <Timeline windows={plan.windows} allIn={plan.mode === "all_in"} quota={quota} effectiveProvider={effective} timezone={timezone} nowMs={nowMs} onAdd={addWindow} onRemove={removeWindow} />
      {plan.mode !== "all_in" ? (
        <>
          <ul class="mp-autark-windows">
            {plan.windows.map((w, i) => {
              const valid = parseHHMM(w.start) !== null && parseHHMM(w.end) !== null;
              const night = isOvernight(w);
              return (
                <li key={i}>
                  {night ? <MoonStar size={14} class="is-night" /> : <Sun size={14} class="is-day" />}
                  <input type="time" class="mp-autark-time" value={w.start} onChange={(e) => updateWindow(i, "start", (e.currentTarget as HTMLInputElement).value)} aria-label={tr("Von", "From")} />
                  <span class="faint">{tr("bis", "to")}</span>
                  <input type="time" class="mp-autark-time" value={w.end} onChange={(e) => updateWindow(i, "end", (e.currentTarget as HTMLInputElement).value)} aria-label={tr("Bis", "To")} />
                  <span class="grow" />
                  <span class="faint num">{valid ? formatLength(windowLength(w)) : "–"}</span>
                  <IconButton size="sm" icon={Trash2} label={tr("Zeitfenster entfernen", "Remove time window")} onClick={() => removeWindow(i)} />
                </li>
              );
            })}
          </ul>
          <Button size="sm" variant="ghost" icon={Plus} onClick={() => addWindow(suggestWindow(plan.windows))}>
            {tr("Zeitfenster hinzufügen", "Add time window")}
          </Button>
        </>
      ) : null}
      <p class="mp-autark-hint faint">
        {plan.mode === "all_in"
          ? tr("Arbeitet rund um die Uhr, solange die Grenzen der Anbieter es erlauben.", "Works around the clock as long as the provider caps allow.")
          : tr(
              `Ortszeit des Gateways (${timezone}), die nächsten 24 Stunden. Auf der Leiste „Erlaubt“ ziehen legt ein Zeitfenster an; ein Klick auf ein projiziertes 5h-Fenster übernimmt es.`,
              `Gateway local time (${timezone}), the next 24 hours. Drag on the “Allowed” bar to create a window; click a projected 5h window to take it over.`,
            )}
      </p>
    </Section>
  );
}

function CapsSection({
  plan,
  model,
  quota,
  providerIds,
  providerName,
  effective,
}: {
  plan: AutarkPlan;
  model: AutarkModel;
  quota: QuotaProvider[];
  providerIds: string[];
  providerName: (id: string) => string;
  effective: string | null;
}) {
  const capOf = (id: string): CapSetting => plan.caps.find((c) => c.provider === id) ?? { provider: id, five_hour: null, seven_day: null };
  const setCap = (id: string, key: "five_hour" | "seven_day", value: number | null): void =>
    model.edit((s) => {
      const existing = s.caps.find((c) => c.provider === id) ?? { provider: id, five_hour: null, seven_day: null };
      const next = { ...existing, [key]: value };
      return { ...s, caps: s.caps.some((c) => c.provider === id) ? s.caps.map((c) => (c.provider === id ? next : c)) : [...s.caps, next] };
    });
  const used = (id: string, label: string): number | null => quota.find((q) => q.provider === id)?.windows.find((w) => w.label === label)?.used ?? null;
  return (
    <Section title={tr("Grenzen", "Caps")} icon={Gauge}>
      {providerIds.length === 0 ? <p class="muted mp-autark-hint">{tr("Keine Kontingent-Daten vom Gateway.", "No quota data from the gateway.")}</p> : null}
      <div class="mp-autark-caps">
        {providerIds.map((id) => {
          const cap = capOf(id);
          return (
            <div key={id} class="mp-autark-cap">
              <div class="row mp-autark-cap__head">
                <strong>{providerName(id)}</strong>
                {id === effective ? <Pill tone="accent">{tr("Agent", "Agent")}</Pill> : null}
              </div>
              <CapRow label="5h" used={used(id, "5h")} value={cap.five_hour} onValue={(v) => setCap(id, "five_hour", v)} />
              <CapRow label="7d" used={used(id, "7d")} value={cap.seven_day} onValue={(v) => setCap(id, "seven_day", v)} />
            </div>
          );
        })}
      </div>
      <p class="mp-autark-hint faint">{tr("Ist eine Grenze erreicht, pausiert der Lauf und setzt nach dem Reset im nächsten erlaubten Fenster fort.", "When a cap is reached the run pauses and continues after the reset in the next allowed window.")}</p>
    </Section>
  );
}

function CapRow({ label, used, value, onValue }: { label: string; used: number | null; value: number | null; onValue: (v: number | null) => void }) {
  const over = used !== null && value !== null && used >= value;
  return (
    <div class="mp-autark-caprow">
      <span class="mp-autark-caprow__label">{label}</span>
      <span class="mp-autark-usage" title={used === null ? tr("unbekannt", "unknown") : tr(`${percent(used)} genutzt`, `${percent(used)} used`)}>
        {used !== null ? <span class={`mp-autark-usage__fill ${over ? "is-over" : used >= 0.9 ? "is-high" : ""}`} style={{ width: `${Math.min(1, used) * 100}%` }} /> : null}
        {value !== null ? <span class="mp-autark-usage__cap" style={{ left: `${value * 100}%` }} /> : null}
      </span>
      <span class="faint num mp-autark-caprow__used">{used === null ? tr("unbekannt", "unknown") : tr(`${percent(used)} genutzt`, `${percent(used)} used`)}</span>
      <Toggle checked={value !== null} onChange={(on) => onValue(on ? (value ?? 0.9) : null)} label={value !== null ? tr(`bis ${percent(value)}`, `up to ${percent(value)}`) : tr("keine Grenze", "no cap")} />
      {value !== null ? (
        <input
          class="mp-autark-slider"
          type="range"
          min={0.05}
          max={1}
          step={0.05}
          value={value}
          aria-label={tr(`Grenze ${label}`, `Cap ${label}`)}
          onInput={(e) => onValue(Math.round(Number((e.currentTarget as HTMLInputElement).value) * 20) / 20)}
        />
      ) : null}
    </div>
  );
}

function historyIcon(result: string): { icon: LucideIcon; cls: string; label: string } {
  switch (result) {
    case "review":
      return { icon: BadgeCheck, cls: "is-done", label: tr("In Review", "In review") };
    case "skipped":
      return { icon: FastForward, cls: "is-warn", label: tr("Übersprungen", "Skipped") };
    case "failed":
      return { icon: CircleX, cls: "is-blocked", label: tr("Fehlgeschlagen", "Failed") };
    default:
      return { icon: CircleDot, cls: "is-muted", label: tr("Unbekannt", "Unknown") };
  }
}

function HistorySection({ plan, nowMs, timezone }: { plan: AutarkPlan; nowMs: number; timezone: string }) {
  if (plan.history.length === 0) return null;
  return (
    <Section title={tr("Verlauf", "History")} icon={History}>
      <ul class="mp-autark-history">
        {plan.history.map((h: AutarkHistoryEntry) => {
          const { icon: Icon, cls, label } = historyIcon(h.result);
          const note = gatewayText(h.note);
          return (
            <li key={`${h.number}-${h.at}`} onClick={() => openIssues(plan.dir, h.number)} title={tr("Issue öffnen", "Open issue")}>
              <Icon size={15} class={cls} />
              <div class="grow">
                <div class="truncate">
                  <span class="mono faint">#{h.number}</span> {h.title}
                </div>
                <div class="row mp-autark-history__meta">
                  <span class={cls}>{label}</span>
                  <span class="faint">{clock(h.at, nowMs, timezone)}</span>
                </div>
                {note ? <div class="muted mp-autark-history__note">{note}</div> : null}
              </div>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
