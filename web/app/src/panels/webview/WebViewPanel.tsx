// Web view: a sandboxed iframe of a same-origin gateway URL (`/web/<view>/…` web UIs like PI WEB, `/raw/<cap>/…`
// file links). Without a URL it shows the launcher: the gateway's web views with state, install/start/update via the
// software hub, and "open for pane" links for panes of the view's agent.

import { useEffect, useRef, useState } from "preact/hooks";
import { ArrowLeft, ArrowRight, Copy, ExternalLink, Globe, LayoutGrid, Play, Power, RefreshCw, Rocket, SquareTerminal, TriangleAlert } from "lucide-preact";
import { get, post } from "../../api/http.ts";
import { tr } from "../../i18n.ts";
import { frameKind, frameUrl, parseRawLink } from "../../lib/webviewUrl.ts";
import type { PanelProps } from "../../shell/panels.ts";
import { allPanes, features, paneTitle, type PaneEntry } from "../../state/store.ts";
import { Button, EmptyState, ErrorBox, IconButton, Pill, Spinner, StatusDot } from "../../ui/controls.tsx";
import { useAsync, useInterval } from "../../ui/hooks.ts";
import { attempt, confirmDialog, toast } from "../../ui/overlay.tsx";

export interface WebViewParams {
  url?: string;
  title?: string;
}

/** Gateway `Text`: plain or `{de, en}`. */
type GatewayText = string | { de?: string; en?: string } | null;

export interface GatewayWebView {
  id: string;
  name: string;
  agents: string[];
  tool: string;
  installed: boolean;
  running: boolean;
  version: string | null;
  latest: string | null;
  update_available: boolean;
  path: string;
  error: GatewayText;
}

interface SoftwareJob {
  id: string;
  tool: string;
  action: string;
  command: string;
  state: string;
  log: string[];
  error: string | null;
}

interface SoftwareTool {
  id: string;
  name: string;
  installed: boolean;
  command: string | null;
  can_install: boolean;
  can_update: boolean;
  note?: string | null;
  job?: SoftwareJob | null;
}

const SANDBOX_WEB = "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";
// Raw links are served with their own CSP sandbox (opaque origin); never grant the app origin to them.
const SANDBOX_RAW = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

export function WebViewPanel({ ctx }: PanelProps<WebViewParams>) {
  const url = ctx.params.url ? frameUrl(ctx.params.url, location.origin) : null;
  if (ctx.params.url && !url) return <Rejected url={ctx.params.url} onLauncher={() => ctx.updateParams({ url: undefined, title: undefined })} />;
  if (!url) return <Launcher ctx={ctx} />;
  return <Frame key={ctx.id} ctx={ctx} url={url} />;
}

function Rejected({ url, onLauncher }: { url: string; onLauncher: () => void }) {
  return (
    <EmptyState
      icon={TriangleAlert}
      title={tr("Adresse kann nicht eingebettet werden", "Address cannot be embedded")}
      action={
        <div class="row">
          <Button size="sm" icon={ExternalLink} onClick={() => window.open(url, "_blank", "noopener,noreferrer")}>
            {tr("Im Browser öffnen", "Open in browser")}
          </Button>
          <Button size="sm" icon={LayoutGrid} onClick={onLauncher}>
            {tr("Web-Ansichten", "Web views")}
          </Button>
        </div>
      }
    >
      {tr("Eingebettet werden nur Gateway-Seiten unter /web/ und /raw/:", "Only gateway pages below /web/ and /raw/ are embedded:")} <code class="mp-webview-code">{url}</code>
    </EmptyState>
  );
}

// ---- frame ---------------------------------------------------------------------------------------

function Frame({ ctx, url }: { ctx: PanelProps<WebViewParams>["ctx"]; url: string }) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const kind = frameKind(url);
  const [src, setSrc] = useState<string | null>(null);
  const [address, setAddress] = useState(url);
  const [draft, setDraft] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [docTitle, setDocTitle] = useState<string | null>(null);

  // Expired raw links (valid 1 h) are renewed from the path they encode before loading.
  useEffect(() => {
    let cancelled = false;
    setAddress(url);
    const info = kind === "raw" ? parseRawLink(url) : null;
    if (info && info.expires < Date.now() + 30_000) {
      post<{ url: string }>("/api/fs/link", { path: info.path }).then(
        (res) => {
          if (cancelled) return;
          const suffix = url.match(/[?#].*$/)?.[0] ?? "";
          ctx.updateParams({ url: res.url + suffix });
        },
        () => !cancelled && setSrc(url),
      );
    } else setSrc(url);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  const title = ctx.params.title || docTitle || (kind === "raw" ? (parseRawLink(url)?.rel.split("/").pop() ?? "") : "") || tr("Web-Ansicht", "Web view");
  useEffect(() => {
    ctx.setTitle(title);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title]);

  /** Same-origin frames (/web/): read the current location + title; raw frames are opaque. */
  const onLoad = (): void => {
    setLoading(false);
    try {
      const win = iframe.current?.contentWindow;
      if (!win) return;
      const loc = `${win.location.pathname}${win.location.search}${win.location.hash}`;
      if (loc && loc !== "blank") setAddress(loc);
      const t = win.document.title.trim();
      setDocTitle(t || null);
    } catch {
      // cross-origin (sandboxed raw content)
    }
  };

  const reload = (): void => {
    setLoading(true);
    try {
      iframe.current?.contentWindow?.location.reload();
    } catch {
      // Opaque frame: re-assign the source.
      if (iframe.current && src) iframe.current.src = src;
    }
  };

  const historyStep = (delta: number): void => {
    try {
      iframe.current?.contentWindow?.history.go(delta);
    } catch {
      toast(tr("Verlauf dieser Seite ist nicht zugänglich", "This page's history is not accessible"), "info");
    }
  };

  const submit = (): void => {
    if (draft === null) return;
    const next = frameUrl(draft, location.origin);
    setDraft(null);
    if (!next) {
      toast(tr("Nur Gateway-Adressen unter /web/ oder /raw/", "Only gateway addresses below /web/ or /raw/"), "error");
      return;
    }
    if (next === url) reload();
    else ctx.updateParams({ url: next });
  };

  // Ctrl/⌘-R inside the panel reloads the frame instead of the app.
  const onKey = (e: KeyboardEvent): void => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "r" && !e.shiftKey) {
      e.preventDefault();
      reload();
    }
  };

  const absolute = new URL(address, location.origin).href;

  return (
    <div class="mp-webview" onKeyDown={onKey}>
      <div class="mp-webview-bar">
        <IconButton icon={ArrowLeft} size="sm" label={tr("Zurück", "Back")} disabled={kind !== "web"} onClick={() => historyStep(-1)} />
        <IconButton icon={ArrowRight} size="sm" label={tr("Vorwärts", "Forward")} disabled={kind !== "web"} onClick={() => historyStep(1)} />
        <IconButton icon={RefreshCw} size="sm" label={tr("Neu laden (⌘R)", "Reload (⌘R)")} busy={loading} onClick={reload} />
        <form
          class="mp-webview-address"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Globe size={12} class="mp-webview-address-icon" />
          <input
            value={draft ?? (kind === "raw" ? tr(`Raw-Link · ${parseRawLink(address)?.path ?? address}`, `Raw link · ${parseRawLink(address)?.path ?? address}`) : address)}
            spellcheck={false}
            autocomplete="off"
            aria-label={tr("Adresse", "Address")}
            title={absolute}
            onFocus={(e) => {
              setDraft(address);
              const el = e.currentTarget;
              window.setTimeout(() => el.select(), 0);
            }}
            onInput={(e) => setDraft(e.currentTarget.value)}
            onBlur={() => setDraft(null)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setDraft(null);
                e.currentTarget.blur();
              }
            }}
          />
        </form>
        <IconButton icon={Copy} size="sm" label={tr("Adresse kopieren", "Copy address")} onClick={() => void attempt(() => navigator.clipboard.writeText(absolute), tr("Adresse kopiert", "Address copied"))} />
        <IconButton icon={ExternalLink} size="sm" label={tr("In neuem Browser-Tab öffnen", "Open in new browser tab")} onClick={() => window.open(absolute, "_blank", "noopener")} />
        <IconButton icon={LayoutGrid} size="sm" label={tr("Web-Ansichten", "Web views")} onClick={() => ctx.updateParams({ url: undefined, title: undefined })} />
      </div>
      <div class="mp-webview-body">
        {src ? (
          <iframe
            ref={iframe}
            class="mp-webview-frame"
            src={src}
            title={title}
            sandbox={kind === "raw" ? SANDBOX_RAW : SANDBOX_WEB}
            allow="clipboard-read; clipboard-write; fullscreen"
            referrerpolicy="same-origin"
            onLoad={onLoad}
          />
        ) : null}
        {loading ? <div class="mp-webview-progress" /> : null}
      </div>
    </div>
  );
}

// ---- launcher ------------------------------------------------------------------------------------

function Launcher({ ctx }: { ctx: PanelProps<WebViewParams>["ctx"] }) {
  const enabled = features.value.has("web-views");
  const views = useAsync((signal) => get<{ views: GatewayWebView[] }>("/api/web", undefined, signal).then((r) => r.views), [], { enabled });
  // Re-check while visible (state changes when services start/stop).
  useInterval(() => {
    if (ctx.visible && enabled) views.reload();
  }, 15_000);

  useEffect(() => {
    ctx.setTitle(tr("Web-Ansichten", "Web views"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!enabled) {
    return (
      <EmptyState icon={Globe} title={tr("Keine Web-Ansichten", "No web views")}>
        {tr("Dieser Gateway kennt noch keine Web-Ansichten. Aktualisiere MoonPool auf dem Mac.", "This gateway does not support web views yet. Update MoonPool on the Mac.")}
      </EmptyState>
    );
  }

  return (
    <div class="mp-webview-launcher">
      <div class="mp-webview-launcher-head">
        <Globe size={16} />
        <span class="grow">{tr("Web-Ansichten", "Web views")}</span>
        <IconButton icon={RefreshCw} size="sm" label={tr("Aktualisieren", "Refresh")} busy={views.loading} onClick={views.reload} />
      </div>
      <p class="mp-webview-launcher-intro muted">
        {tr(
          "Web-Oberflächen von Agenten, über den Gateway eingebunden. Jede Ansicht öffnet sich als eigenes Panel – ziehen, andocken oder lösen wie jedes andere.",
          "Agent web UIs served through the gateway. Each view opens as its own panel – drag, dock or float it like any other.",
        )}
      </p>
      {views.error && !views.data ? <ErrorBox error={views.error} onRetry={views.reload} /> : null}
      {!views.data && !views.error ? (
        <div class="mp-webview-center">
          <Spinner />
        </div>
      ) : null}
      {views.data?.length === 0 ? <EmptyState icon={Globe} title={tr("Keine Web-Ansichten verfügbar", "No web views available")} /> : null}
      <div class="mp-webview-cards">
        {views.data?.map((view) => (
          <ViewCard key={view.id} view={view} onOpen={(url, title) => ctx.updateParams({ url, title })} onChanged={views.reload} />
        ))}
      </div>
    </div>
  );
}

function ViewCard({ view, onOpen, onChanged }: { view: GatewayWebView; onOpen: (url: string, title: string) => void; onChanged: () => void }) {
  const [job, setJob] = useState<SoftwareJob | null>(null);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(0);
  const panes = allPanes.value.filter((p) => typeof p.pane.agent === "string" && view.agents.includes(p.pane.agent));
  const error = view.error === null ? null : typeof view.error === "string" ? view.error : tr(view.error.de ?? "", view.error.en ?? "") || view.error.en || view.error.de || null;
  const ready = view.installed && view.running;
  const status = ready ? "done" : view.installed ? "blocked" : "idle";
  const statusText = ready ? tr("läuft", "running") : view.installed ? tr("gestoppt", "stopped") : tr("nicht installiert", "not installed");

  // Follow a running install/update job; afterwards wait for the service to answer.
  useInterval(() => {
    if (job?.state === "running") {
      get<{ job: SoftwareJob | null }>("/api/software/job", { tool: view.tool }).then(
        (r) => {
          if (!r.job) return;
          setJob(r.job);
          if (r.job.state === "done") setWaiting(8);
          if (r.job.state !== "running") onChanged();
        },
        () => undefined,
      );
    } else if (waiting > 0) {
      if (ready) setWaiting(0);
      else {
        setWaiting(waiting - 1);
        onChanged();
      }
    }
  }, 1500);

  const runSetup = async (): Promise<void> => {
    setBusy(true);
    try {
      const software = await get<{ hostname: string; tools: SoftwareTool[] }>("/api/software");
      const tool = software.tools.find((t) => t.id === view.tool);
      if (tool?.job?.state === "running") {
        setJob(tool.job);
        return;
      }
      if (tool && !tool.installed && !tool.can_install) {
        toast(tool.note ?? tr(`${tool.name} lässt sich auf diesem Rechner nicht automatisch installieren.`, `${tool.name} cannot be installed automatically on this machine.`), "error");
        return;
      }
      if (tool?.installed && view.update_available && !tool.can_update) {
        toast(tr(`${tool.name} lässt sich hier nicht automatisch aktualisieren.`, `${tool.name} cannot be updated automatically here.`), "error");
        return;
      }
      const ok = await confirmDialog({
        title: !view.installed ? tr(`${view.name} installieren`, `Install ${view.name}`) : view.running ? tr(`${view.name} aktualisieren`, `Update ${view.name}`) : tr(`${view.name} starten`, `Start ${view.name}`),
        message: (
          <>
            <p>
              {!view.installed
                ? tr(`MoonPool installiert ${view.name} auf ${software.hostname} und richtet die Dienste ein.`, `MoonPool installs ${view.name} on ${software.hostname} and sets up its services.`)
                : view.running
                  ? tr("Das Update startet die Dienste neu; offene Sitzungen laufen weiter.", "The update restarts the services; open sessions keep running.")
                  : tr("Installiert, aber der Dienst antwortet nicht. Starten führt die Installation erneut aus und startet die Dienste.", "Installed, but the service does not answer. Start re-runs the installation and starts the services.")}
            </p>
            {tool?.command ? (
              <p>
                {tr(`Auf ${software.hostname} wird ausgeführt:`, `Runs on ${software.hostname}:`)}
                <br />
                <code class="mp-webview-code">{tool.command}</code>
              </p>
            ) : null}
          </>
        ),
        confirm: !view.installed ? tr("Installieren", "Install") : view.running ? tr("Aktualisieren", "Update") : tr("Starten", "Start"),
      });
      if (!ok) return;
      const res = await post<{ job: SoftwareJob | null }>("/api/software/install", { tool: view.tool, when: "now", ...(tool?.command ? { expect_command: tool.command } : {}) });
      if (res.job) setJob(res.job);
    } catch (e) {
      toast(e, "error");
    } finally {
      setBusy(false);
    }
  };

  const openForPane = async (entry: PaneEntry): Promise<void> => {
    const res = await attempt(() => get<{ url: string; session_id: string | null }>("/api/web/link", { view: view.id, session: entry.session, pane: entry.pane.pane_id }));
    if (!res) return;
    if (!res.session_id) toast(tr("Sitzung des Panes nicht gefunden – öffne die Startseite.", "Pane session not found – opening the start page."), "info");
    onOpen(res.url, `${view.name} · ${paneTitle(entry)}`);
  };

  const running = job?.state === "running";

  return (
    <div class={`mp-webview-card ${ready ? "is-ready" : ""}`}>
      <div class="mp-webview-card-head">
        <StatusDot status={status} pulse={running || waiting > 0} />
        <span class="mp-webview-card-name">{view.name}</span>
        <span class="muted">{statusText}</span>
        <span class="grow" />
        {view.version ? <span class="mp-webview-version num">v{view.version}</span> : null}
        {view.update_available ? (
          <Pill tone="new" title={tr(`Neu: ${view.latest ?? "?"}`, `New: ${view.latest ?? "?"}`)}>
            {tr("Update", "Update")} {view.latest ?? ""}
          </Pill>
        ) : null}
      </div>
      <div class="mp-webview-card-meta faint">
        {tr("Für", "For")} {view.agents.join(", ")} · <code>{view.path}</code>
      </div>
      {error ? (
        <div class="mp-webview-card-error">
          <TriangleAlert size={12} /> {error}
        </div>
      ) : null}
      <div class="mp-webview-card-actions">
        <Button variant={ready ? "primary" : "default"} size="sm" icon={ExternalLink} disabled={!view.installed} onClick={() => onOpen(view.path, view.name)}>
          {tr("Öffnen", "Open")}
        </Button>
        {!ready || view.update_available ? (
          <Button size="sm" icon={!view.installed ? Rocket : !view.running ? Power : Play} busy={busy || running} onClick={() => void runSetup()}>
            {job?.state === "failed" ? tr("Erneut versuchen", "Retry") : !view.installed ? tr("Installieren", "Install") : !view.running ? tr("Starten", "Start") : tr("Aktualisieren", "Update")}
          </Button>
        ) : null}
        {waiting > 0 && !ready ? (
          <span class="muted mp-webview-wait">
            <Spinner size={11} /> {tr(`Warte auf ${view.name} …`, `Waiting for ${view.name} …`)}
          </span>
        ) : null}
      </div>
      {!view.running && view.installed && !running ? (
        <div class="mp-webview-card-hint faint">
          {tr("Alternativ im Terminal auf dem Mac:", "Alternatively in a terminal on the Mac:")} <code>pi-web start</code> · <code>pi-web status</code> · <code>pi-web doctor</code>
        </div>
      ) : null}
      {job ? (
        <div class={`mp-webview-job is-${job.state}`}>
          <div class="mp-webview-job-head">
            {job.state === "running" ? <Spinner size={11} /> : null}
            <span>
              {job.state === "running"
                ? job.action === "update"
                  ? tr("Wird aktualisiert …", "Updating …")
                  : tr("Wird installiert …", "Installing …")
                : job.state === "done"
                  ? tr("Fertig", "Done")
                  : tr("Fehlgeschlagen", "Failed")}
            </span>
            <code class="faint truncate">{job.command}</code>
          </div>
          {job.error ? <div class="mp-webview-card-error">{job.error}</div> : null}
          {job.log.length > 0 ? <pre class="mp-webview-log">{job.log.slice(-14).join("\n")}</pre> : null}
        </div>
      ) : null}
      {panes.length > 0 && view.installed ? (
        <div class="mp-webview-panes">
          <div class="mp-webview-panes-title faint">{tr("Sitzung eines Panes öffnen", "Open a pane's session")}</div>
          {panes.map((entry) => (
            <button type="button" key={`${entry.session}|${entry.pane.pane_id}`} class="mp-webview-pane" disabled={!ready} onClick={() => void openForPane(entry)}>
              <StatusDot status={typeof entry.pane.agent_status === "string" ? entry.pane.agent_status : undefined} />
              <SquareTerminal size={13} />
              <span class="truncate grow">{paneTitle(entry)}</span>
              <span class="faint">{entry.session}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
