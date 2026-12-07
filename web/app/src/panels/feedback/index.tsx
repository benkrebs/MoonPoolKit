// Beta feedback: TestFlight feedback of the apps in a folder's repository → GitHub issues (`/api/feedback/*`).

import { AlertTriangle, AppWindow, CheckCheck, MessageSquareWarning, RefreshCw, Terminal } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { get, post } from "../../api/http.ts";
import { tr } from "../../i18n.ts";
import type { DirParams } from "../../shell/actions.ts";
import { definePanel, type PanelProps } from "../../shell/panels.ts";
import { notices } from "../../state/store.ts";
import { Button, EmptyState, ErrorBox, IconButton, PanelFrame, Pill, Spacer, Spinner, Toolbar } from "../../ui/controls.tsx";
import { useAsync } from "../../ui/hooks.ts";
import { toast } from "../../ui/overlay.tsx";
import { AppView } from "./AppView.tsx";
import { baseName, DirBar, errorText, useDir, useWidth } from "./common.tsx";
import type { FeedbackApps } from "./types.ts";
import "./feedback.css";

type Params = DirParams & { app?: string };

function FeedbackPanel({ ctx }: PanelProps<Params>) {
  const { dir, following } = useDir(ctx);
  const [force, setForce] = useState(0);
  const forced = useRef(0);
  const apps = useAsync(
    (signal) => {
      const refresh = force !== forced.current;
      forced.current = force;
      return get<FeedbackApps>("/api/feedback/apps", { path: dir, ...(refresh ? { refresh: 1 } : {}) }, signal);
    },
    [dir, force],
    { enabled: !!dir && ctx.visible },
  );
  const [rootRef, width] = useWidth<HTMLDivElement>();
  const data = apps.data;
  const list = data?.apps ?? [];
  const selected = list.find((a) => a.dir === ctx.params.app) ?? list[0];

  useEffect(() => {
    ctx.setTitle(selected ? `${tr("Feedback", "Feedback")} · ${selected.name}` : dir ? `${tr("Beta-Feedback", "Beta feedback")} · ${baseName(dir)}` : tr("Beta-Feedback", "Beta feedback"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.name, dir]);

  // Like the iOS sheet: what the scan reported as new is shown (NEW badges stay for this view) and marked seen.
  const seenFor = useRef<Set<string>>(new Set());
  const scan = notices.value?.feedback ?? [];
  useEffect(() => {
    if (!ctx.visible) return;
    for (const app of list) {
      const entry = scan.find((f) => f.dir === app.dir);
      const key = `${app.dir}|${(entry?.new ?? []).map((n) => n.id).join(",")}`;
      if (!entry || entry.new.length === 0 || seenFor.current.has(key)) continue;
      seenFor.current.add(key);
      // Delay so the badges are rendered from the notices before they clear.
      window.setTimeout(() => void post("/api/inbox/seen", { kind: "feedback", dir: app.dir }).catch(() => {}), 1500);
    }
  }, [list, scan, ctx.visible]);

  const markSeen = async (appDir: string): Promise<void> => {
    try {
      await post("/api/inbox/seen", { kind: "feedback", dir: appDir });
      toast(tr("Als gesehen markiert", "Marked as seen"), "success");
    } catch (e) {
      toast(errorText(e), "error");
    }
  };

  const wide = width >= 860;
  const sidebar = list.length > 1 && width >= 640;
  const newOf = (appDir: string): number => scan.find((f) => f.dir === appDir)?.new.length ?? 0;
  const openOf = (appDir: string): number | undefined => (scan.find((f) => f.dir === appDir) as { open?: number } | undefined)?.open;

  const toolbar = (
    <Toolbar>
      <DirBar ctx={ctx} dir={dir} following={following} label={data?.root ? baseName(data.root) : undefined} />
      {list.length > 1 && !sidebar ? (
        <select class="mp-select" value={selected?.dir} onChange={(e) => ctx.updateParams({ app: (e.currentTarget as HTMLSelectElement).value })} aria-label={tr("App", "App")}>
          {list.map((a) => (
            <option key={a.dir} value={a.dir}>
              {a.name}
            </option>
          ))}
        </select>
      ) : null}
      <Spacer />
      {selected && newOf(selected.dir) > 0 ? (
        <Button size="sm" variant="ghost" icon={CheckCheck} onClick={() => void markSeen(selected.dir)}>
          {tr("Als gesehen markieren", "Mark as seen")}
        </Button>
      ) : null}
      <IconButton icon={RefreshCw} busy={apps.loading} label={tr("Neu laden (App Store Connect neu abfragen)", "Reload (query App Store Connect again)")} onClick={() => setForce((f) => f + 1)} disabled={!dir} />
    </Toolbar>
  );

  let body;
  if (!dir) {
    body = (
      <EmptyState icon={MessageSquareWarning} title={tr("Kein Ordner", "No folder")}>
        {tr("Wähle ein Pane oder einen Ordner, dessen Repository eine TestFlight-App enthält.", "Pick a pane or folder whose repository contains a TestFlight app.")}
      </EmptyState>
    );
  } else if (!data && apps.error) {
    body = (
      <EmptyState icon={AlertTriangle} title={tr("Nicht geladen", "Not loaded")} action={<Button onClick={() => setForce((f) => f + 1)}>{tr("Erneut versuchen", "Try again")}</Button>}>
        {errorText(apps.error)}
      </EmptyState>
    );
  } else if (!data) {
    body = (
      <div class="mp-feedback-loading is-center">
        <Spinner /> <span class="muted">{tr("Apps werden gesucht …", "Looking for apps …")}</span>
      </div>
    );
  } else if (!data.tool) {
    body = (
      <EmptyState icon={Terminal} title={tr("asc-feedback fehlt", "asc-feedback missing")}>
        {tr("Auf dem Rechner ist das Werkzeug „asc-feedback“ (asc-beta-feedback) nicht installiert.", "The tool “asc-feedback” (asc-beta-feedback) is not installed on the host.")}
      </EmptyState>
    );
  } else if (list.length === 0) {
    body = (
      <EmptyState icon={AppWindow} title={tr("Keine TestFlight-App", "No TestFlight app")}>
        {data.error ?? (data.root ? tr("Im Repository dieses Ordners wurde kein App-Projekt einer App aus App Store Connect gefunden.", "No app project of an App Store Connect app was found in this folder's repository.") : tr("Der Ordner gehört zu keinem Git-Repository.", "The folder does not belong to a Git repository."))}
      </EmptyState>
    );
  } else {
    body = (
      <div class={`mp-feedback-layout ${sidebar ? "has-sidebar" : ""}`}>
        {sidebar ? (
          <nav class="mp-feedback-apps">
            {list.map((a) => {
              const running = a.job?.state === "running";
              const n = newOf(a.dir);
              const open = openOf(a.dir);
              return (
                <button key={a.dir} type="button" class={`mp-list-item ${a.dir === selected?.dir ? "is-selected" : ""}`} onClick={() => ctx.updateParams({ app: a.dir })}>
                  <div class="grow">
                    <div class="truncate">{a.name}</div>
                    <div class="faint truncate mp-feedback-apps__sub">{a.bundle_id ?? a.folder}</div>
                  </div>
                  {running ? <Spinner size={12} /> : null}
                  {open ? <Pill tone="neutral">{open}</Pill> : null}
                  {n > 0 ? <Pill tone="new">+{n}</Pill> : null}
                </button>
              );
            })}
          </nav>
        ) : null}
        <div class="mp-feedback-main">
          {data.error ? (
            <div class="mp-feedback-banner is-warn">
              <AlertTriangle size={14} />
              <span>
                {data.error} – {tr("App Store Connect nicht erreichbar: Die Apps sind nicht geprüft.", "App Store Connect unreachable: the apps are not verified.")}
              </span>
            </div>
          ) : null}
          {apps.error ? <ErrorBox error={apps.error} onRetry={apps.reload} /> : null}
          {selected ? <AppView key={selected.dir} app={selected} wide={wide} onChanged={apps.reload} /> : null}
        </div>
      </div>
    );
  }

  return (
    <div ref={rootRef} class="mp-feedback-root">
      <PanelFrame toolbar={toolbar}>{body}</PanelFrame>
    </div>
  );
}

definePanel<Params>({
  kind: "feedback",
  title: (p) => (p.path ? `${tr("Beta-Feedback", "Beta feedback")} · ${baseName(p.path)}` : tr("Beta-Feedback", "Beta feedback")),
  icon: MessageSquareWarning,
  component: FeedbackPanel,
  placement: "center",
  instanceId: (p) => `feedback:${p.path ?? ""}`,
  feature: "beta-feedback",
  minimumWidth: 300,
  menu: {
    group: "github",
    order: 30,
    label: () => tr("Beta-Feedback", "Beta feedback"),
    description: () => tr("TestFlight-Feedback und Abstürze als GitHub-Issues übernehmen", "Turn TestFlight feedback and crashes into GitHub issues"),
  },
});
