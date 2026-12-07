// Building blocks shared by the gateway sections: job log, section shell, polling, small formatting helpers.

import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { LucideIcon } from "lucide-preact";
import { CheckCircle2, ChevronDown, ChevronRight, Copy, Terminal, XOctagon } from "lucide-preact";
import { fmtRelative, tr } from "../../i18n.ts";
import { AnsiLines, Button, IconButton, Pill, Spinner } from "../../ui/controls.tsx";
import { useInterval } from "../../ui/hooks.ts";
import { toast } from "../../ui/overlay.tsx";
import type { Job } from "./types.ts";

/** Props every section gets from the panel. */
export interface SectionProps {
  /** Panel tab is visible (pause polling otherwise). */
  visible: boolean;
  /** Switch to another section (e.g. setup → secrets). */
  go: (section: string, focus?: string) => void;
  /** Optional focus hint from `go` (e.g. secret keys to highlight). */
  focus?: string;
}

export function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function errCode(e: unknown): string | undefined {
  if (e && typeof e === "object" && "code" in e && typeof e.code === "string") return e.code;
  return undefined;
}

export function errStatus(e: unknown): number | undefined {
  if (e && typeof e === "object" && "status" in e && typeof e.status === "number") return e.status;
  return undefined;
}

/** Runs `fn` every `ms` while `active` (and the document is visible). */
export function usePoll(fn: () => void, active: boolean, ms = 1500): void {
  useInterval(fn, active ? ms : 0);
}

export function isRunning(job: Job | null | undefined): boolean {
  return job?.state === "running";
}

export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(tr("Kopiert", "Copied"), "success", 1500);
  } catch {
    toast(tr("Kopieren nicht möglich", "Copy failed"), "error");
  }
}

/** Phase of the herdr restart flow and other multi-step jobs. */
export function phaseText(phase: string | null | undefined): string | null {
  switch (phase) {
    case "waiting":
      return tr("Wartet, bis kein Agent mehr arbeitet", "Waiting until no agent is working");
    case "stopping":
      return tr("herdr wird beendet", "Stopping herdr");
    case "terminal":
      return tr("Terminal wird geöffnet", "Opening a terminal");
    case "updating":
      return tr("Update läuft im Terminal", "Updating in the terminal");
    case "restarting":
      return tr("herdr startet neu", "Restarting herdr");
    case "clone":
      return tr("Klonen", "Cloning");
    case "fetch":
      return tr("Abrufen", "Fetching");
    case "checkout":
      return tr("Auschecken", "Checking out");
    case "setup":
      return tr("Einrichten", "Setting up");
    case null:
    case undefined:
    case "":
      return null;
    default:
      return phase;
  }
}

export const terminalHint = (): string => tr("Öffnet ein Terminal auf dem Mac – dort das Admin-Passwort eingeben", "Opens a terminal on the Mac – enter the admin password there");

/**
 * Job log: state pill (with phase), command, monospace ANSI log with auto-scroll (sticks to the bottom unless the
 * user scrolled up), error / done line. Open by default while running or after a failure.
 */
export function JobLog({
  job,
  title,
  doneText,
  note,
  terminal,
  onCancel,
  maxHeight = 260,
  compact,
}: {
  job: Job;
  title?: ComponentChildren;
  doneText?: string;
  note?: string | null;
  terminal?: boolean;
  onCancel?: () => void;
  maxHeight?: number;
  compact?: boolean;
}) {
  const running = job.state === "running";
  const failed = job.state === "failed";
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = open ?? (running || failed || !compact);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lines = job.log ?? [];

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines.length, shown]);

  // A new job starts at the bottom again.
  useEffect(() => {
    stick.current = true;
  }, [job.id]);

  const phase = phaseText(job.phase);
  const tone = running ? "accent" : failed ? "danger" : "success";
  const stateLabel = running ? (phase ?? tr("läuft", "running")) : failed ? tr("fehlgeschlagen", "failed") : tr("fertig", "done");
  const duration = job.started_at ? ((job.finished_at ?? Date.now()) - job.started_at) / 1000 : null;

  return (
    <div class={`mp-gateway-job is-${running ? "running" : failed ? "failed" : "done"}`}>
      <div class="mp-gateway-job__head">
        <button type="button" class="mp-gateway-job__toggle" onClick={() => setOpen(!shown)} aria-expanded={shown}>
          {shown ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span class="mp-gateway-job__title">{title ?? tr("Protokoll", "Log")}</span>
        </button>
        <Pill tone={tone}>
          {running ? <Spinner size={10} /> : failed ? <XOctagon size={12} /> : <CheckCircle2 size={12} />}
          {stateLabel}
        </Pill>
        {duration !== null ? <span class="faint num mp-gateway-job__time">{duration < 90 ? `${Math.round(duration)} s` : `${Math.round(duration / 60)} min`}</span> : null}
        <span class="mp-spacer" />
        {running && job.cancellable && onCancel ? (
          <Button size="sm" variant="danger" onClick={onCancel}>
            {tr("Abbrechen", "Cancel")}
          </Button>
        ) : null}
        {lines.length > 0 ? <IconButton size="sm" icon={Copy} label={tr("Protokoll kopieren", "Copy log")} onClick={() => void copyText(lines.join("\n"))} /> : null}
      </div>
      {job.command ? <code class="mp-gateway-job__cmd">{job.command}</code> : null}
      {running && terminal ? (
        <div class="mp-gateway-job__hint">
          <Terminal size={12} /> {terminalHint()}
        </div>
      ) : null}
      {shown ? (
        <div
          class="mp-gateway-job__log"
          ref={scroller}
          style={{ maxHeight: `${maxHeight}px` }}
          onScroll={(e) => {
            const el = e.currentTarget as HTMLDivElement;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
        >
          {lines.length === 0 ? <div class="faint mp-gateway-job__empty">{running ? tr("läuft …", "running …") : tr("Kein Protokoll", "No log")}</div> : <AnsiLines lines={lines.slice(-400)} />}
        </div>
      ) : running && lines.length > 0 ? (
        <div class="mp-gateway-job__last truncate">{lines[lines.length - 1]}</div>
      ) : null}
      {failed && job.error ? (
        <div class="mp-gateway-job__error">
          <XOctagon size={13} /> {job.error}
        </div>
      ) : null}
      {job.state === "done" ? (
        <div class="mp-gateway-job__done">
          <CheckCircle2 size={13} /> {doneText ?? tr("Abgeschlossen", "Finished")}
          {job.finished_at ? <span class="faint"> · {fmtRelative(job.finished_at)}</span> : null}
        </div>
      ) : null}
      {note && job.state === "done" ? <div class="muted mp-gateway-job__note">{note}</div> : null}
    </div>
  );
}

/** Content scaffold of a section: header (icon, title, subtitle, actions) and a scrolling body. */
export function SectionShell({ icon: Icon, title, subtitle, actions, children }: { icon: LucideIcon; title: ComponentChildren; subtitle?: ComponentChildren; actions?: ComponentChildren; children?: ComponentChildren }) {
  return (
    <div class="mp-gateway-shell">
      <header class="mp-gateway-shell__head">
        <div class="mp-gateway-shell__icon">
          <Icon size={18} />
        </div>
        <div class="mp-gateway-shell__titles">
          <h2>{title}</h2>
          {subtitle ? <div class="mp-gateway-shell__sub">{subtitle}</div> : null}
        </div>
        <div class="mp-gateway-shell__actions">{actions}</div>
      </header>
      <div class="mp-gateway-shell__body">{children}</div>
    </div>
  );
}

/** Two-column key/value grid. */
export function KV({ rows }: { rows: [ComponentChildren, ComponentChildren][] }) {
  return (
    <dl class="mp-gateway-kv">
      {rows.map(([k, v], i) => (
        <div key={i} class="mp-gateway-kv__row">
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Inline notice line (warning / info / danger). */
export function Notice({ tone = "warning", icon: Icon, children }: { tone?: "warning" | "info" | "danger" | "success"; icon?: LucideIcon; children: ComponentChildren }) {
  return (
    <div class={`mp-gateway-notice is-${tone}`}>
      {Icon ? <Icon size={14} /> : null}
      <span>{children}</span>
    </div>
  );
}

/** Command line block with copy button. */
export function CommandLine({ command }: { command: string }) {
  return (
    <div class="mp-gateway-cmdline">
      <code>{command}</code>
      <IconButton size="sm" icon={Copy} label={tr("Befehl kopieren", "Copy command")} onClick={() => void copyText(command)} />
    </div>
  );
}

/** Opens an external https link in a new tab (catalog homepages, license texts, repositories). */
export function ExtLink({ href, children, title }: { href: string | null | undefined; children: ComponentChildren; title?: string }) {
  if (!href || !/^https?:\/\//.test(href)) return <>{children}</>;
  return (
    <a class="mp-link" href={href} target="_blank" rel="noopener noreferrer" title={title}>
      {children}
    </a>
  );
}
