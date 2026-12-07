// "Neu": result of the gateway's background scan – new GitHub issues per repo, new TestFlight feedback per app,
// software updates (WebSocket `notices`, fallback `GET /api/inbox`).

import { AlertTriangle, ArrowUpRight, Bug, Camera, CheckCheck, CircleArrowUp, CircleDot, Clock, Code, Inbox, MessageSquareWarning, Package, Radar } from "lucide-preact";
import { useEffect, useState } from "preact/hooks";
import { get, post, put } from "../../api/http.ts";
import { fmtDateTime, fmtRelative, tr } from "../../i18n.ts";
import { openFeedback, openGateway, openIssues } from "../../shell/actions.ts";
import { definePanel, type PanelProps } from "../../shell/panels.ts";
import { newCount, notices, type InboxFeedbackItem, type InboxIssue, type Notices } from "../../state/store.ts";
import { Button, EmptyState, IconButton, PanelFrame, Pill, Select, Spacer, Spinner, Toolbar } from "../../ui/controls.tsx";
import { useNow } from "../../ui/hooks.ts";
import { openMenu, toast } from "../../ui/overlay.tsx";
import { baseName, errorText, Thumb, tildePath } from "../feedback/common.tsx";
import "./inbox.css";

type Params = Record<string, never>;

type Scan = Omit<Notices, "github" | "feedback"> & { github: (Notices["github"][number] & { open?: number | null })[]; feedback: (Notices["feedback"][number] & { open?: number })[] };

const INTERVALS = [0, 1, 2, 5, 10, 15, 30, 60, 120, 240, 720, 1440];

function intervalLabel(min: number): string {
  if (min === 0) return tr("Aus", "Off");
  if (min < 60) return tr(`alle ${min} Min.`, `every ${min} min`);
  const h = min / 60;
  return h === 1 ? tr("stündlich", "hourly") : tr(`alle ${h} Std.`, `every ${h} h`);
}

function toMs(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined || v === "") return null;
  const ms = typeof v === "number" ? v : new Date(v).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function InboxPanel({ ctx }: PanelProps<Params>) {
  const now = useNow(15_000);
  // The POST answers are fresher than the last `notices` until the next push arrives.
  const [local, setLocal] = useState<{ data: Scan; base: Notices | null } | null>(null);
  const [fallback, setFallback] = useState<Scan | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const live = notices.value as Scan | null;

  useEffect(() => {
    if (live || fallback || !ctx.visible) return;
    const ctrl = new AbortController();
    get<Scan>("/api/inbox", undefined, ctrl.signal).then(setFallback, () => {});
    return () => ctrl.abort();
  }, [live, fallback, ctx.visible]);

  const scan: Scan | null = local && local.base === live ? { ...local.data, software_updates: live?.software_updates ?? local.data.software_updates } : (live ?? fallback);

  useEffect(() => {
    const n = newCount.value;
    ctx.setTitle(n > 0 ? `${tr("Neu", "New")} (${n})` : tr("Neu", "New"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newCount.value]);

  const run = async (key: string, fn: () => Promise<Scan>, success?: string): Promise<void> => {
    setBusy(key);
    try {
      const data = await fn();
      setLocal({ data, base: notices.value });
      if (!notices.value) setFallback(data);
      if (success) toast(success, "success");
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(null);
    }
  };

  const seenRepo = (repo: string): Promise<void> => run(`repo:${repo}`, () => post<Scan>("/api/inbox/seen", { kind: "github", repo }));
  const seenApp = (dir: string): Promise<void> => run(`app:${dir}`, () => post<Scan>("/api/inbox/seen", { kind: "feedback", dir }));
  const seenAll = async (): Promise<void> => {
    if (!scan) return;
    setBusy("all");
    try {
      let last: Scan | null = null;
      for (const g of scan.github) if (g.new.length > 0) last = await post<Scan>("/api/inbox/seen", { kind: "github", repo: g.repo });
      for (const f of scan.feedback) if (f.new.length > 0) last = await post<Scan>("/api/inbox/seen", { kind: "feedback", dir: f.dir });
      if (last) setLocal({ data: last, base: notices.value });
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(null);
    }
  };

  const scanning = !!scan?.scanning || busy === "scan";
  const repos = (scan?.github ?? []).slice().sort((a, b) => b.new.length - a.new.length || a.repo.localeCompare(b.repo));
  const apps = (scan?.feedback ?? []).slice().sort((a, b) => b.new.length - a.new.length || (a.name ?? a.dir).localeCompare(b.name ?? b.dir));
  const updates = scan?.software_updates ?? [];
  const total = repos.reduce((s, r) => s + r.new.length, 0) + apps.reduce((s, a) => s + a.new.length, 0);
  const scannedAt = toMs(scan?.scanned_at);
  const nextAt = toMs(scan?.next_scan_at);
  const interval = scan?.interval_min ?? 5;
  const options = (INTERVALS.includes(interval) ? INTERVALS : [...INTERVALS, interval].sort((a, b) => a - b)).map((m) => ({ value: String(m), label: intervalLabel(m) }));

  const toolbar = (
    <Toolbar>
      <Button size="sm" variant="primary" icon={Radar} busy={scanning} onClick={() => void run("scan", () => post<Scan>("/api/inbox/scan"), tr("Suche abgeschlossen", "Scan finished"))}>
        {tr("Jetzt suchen", "Scan now")}
      </Button>
      <Select
        value={String(interval)}
        options={options}
        label={tr("Suchintervall", "Scan interval")}
        onValue={(v) => void run("interval", () => put<Scan>("/api/inbox/settings", { interval_min: Number(v) }), tr("Intervall gespeichert", "Interval saved"))}
      />
      <Spacer />
      {total > 0 ? <IconButton icon={CheckCheck} busy={busy === "all"} label={tr("Alles als gesehen markieren", "Mark everything as seen")} onClick={() => void seenAll()} /> : null}
    </Toolbar>
  );

  const footer = (
    <div class="mp-inbox-foot faint">
      <Clock size={12} />
      <span title={scannedAt ? fmtDateTime(scannedAt) : undefined}>
        {tr("Zuletzt", "Last")}: {scannedAt ? fmtRelative(scannedAt, now) : "–"}
      </span>
      <span>·</span>
      <span title={nextAt ? fmtDateTime(nextAt) : undefined}>
        {interval === 0 ? tr("Automatische Suche aus", "Automatic scan off") : `${tr("Nächste", "Next")}: ${nextAt ? fmtRelative(nextAt, now) : "–"}`}
      </span>
      {scanning ? <Spinner size={11} /> : null}
    </div>
  );

  if (!scan) {
    return (
      <PanelFrame toolbar={toolbar}>
        <div class="mp-inbox-loading">
          <Spinner /> <span class="muted">{tr("Lädt …", "Loading …")}</span>
        </div>
      </PanelFrame>
    );
  }

  return (
    <div class="mp-inbox-root">
      <PanelFrame toolbar={toolbar} footer={footer}>
        {total === 0 && updates.length === 0 ? (
          <EmptyState icon={Inbox} title={tr("Nichts Neues", "Nothing new")}>
            {repos.length + apps.length > 0
              ? tr(`${repos.length} Repositories und ${apps.length} Apps der offenen Panes werden beobachtet.`, `Watching ${repos.length} repositories and ${apps.length} apps of the open panes.`)
              : tr("Sobald Panes in Git-Repositories arbeiten, sucht das Gateway dort nach neuen Issues und TestFlight-Feedback.", "Once panes work in Git repositories, the gateway looks for new issues and TestFlight feedback there.")}
          </EmptyState>
        ) : null}

        {updates.length > 0 ? (
          <section class="mp-inbox-group">
            <header class="mp-inbox-group__head">
              <CircleArrowUp size={14} class="is-update" />
              <h3>{tr("Software-Updates", "Software updates")}</h3>
              <Pill tone="info">{updates.length}</Pill>
              <span class="mp-spacer" />
              <Button size="sm" variant="ghost" icon={ArrowUpRight} onClick={() => openGateway("software")}>
                {tr("Software", "Software")}
              </Button>
            </header>
            <ul class="mp-inbox-list">
              {updates.map((u) => (
                <li key={u.id} class="mp-inbox-row is-link" onClick={() => openGateway("software")}>
                  <Package size={14} class="faint" />
                  <span class="grow truncate">{u.name}</span>
                  <span class="mono faint">
                    {u.version ?? "?"} → <span class="mp-inbox-latest">{u.latest ?? "?"}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {repos.map((g) => (
          <section key={g.repo} class={`mp-inbox-group ${g.new.length === 0 ? "is-quiet" : ""}`}>
            <header class="mp-inbox-group__head">
              <Code size={14} />
              <h3 class="truncate" title={g.paths.map(tildePath).join("\n")}>
                {g.repo}
              </h3>
              {g.new.length > 0 ? <Pill tone="new">+{g.new.length}</Pill> : null}
              {typeof g.open === "number" ? <Pill tone="neutral" title={tr("Offen vor Review", "Open before review")}>{g.open}</Pill> : null}
              <span class="mp-spacer" />
              <IconButton size="sm" icon={CircleDot} label={tr("Issues öffnen", "Open issues")} onClick={() => openIssues(g.paths[0])} disabled={!g.paths[0]} />
              {g.new.length > 0 ? <IconButton size="sm" icon={CheckCheck} busy={busy === `repo:${g.repo}`} label={tr("Als gesehen markieren", "Mark as seen")} onClick={() => void seenRepo(g.repo)} /> : null}
            </header>
            {g.error ? (
              <div class="mp-inbox-error">
                <AlertTriangle size={12} /> {g.error}
              </div>
            ) : null}
            {g.new.length > 0 ? (
              <ul class="mp-inbox-list">
                {g.new.map((issue) => (
                  <IssueRow key={issue.number} issue={issue} now={now} onOpen={() => openIssues(g.paths[0], issue.number)} onSeen={() => void seenRepo(g.repo)} />
                ))}
              </ul>
            ) : null}
          </section>
        ))}

        {apps.map((f) => (
          <section key={f.dir} class={`mp-inbox-group ${f.new.length === 0 ? "is-quiet" : ""}`}>
            <header class="mp-inbox-group__head">
              <MessageSquareWarning size={14} />
              <h3 class="truncate" title={tildePath(f.dir)}>
                {f.name ?? baseName(f.dir)}
              </h3>
              {f.new.length > 0 ? <Pill tone="new">+{f.new.length}</Pill> : null}
              {f.open ? <Pill tone="neutral" title={tr("Offenes Feedback", "Pending feedback")}>{f.open}</Pill> : null}
              <span class="mp-spacer" />
              <IconButton size="sm" icon={ArrowUpRight} label={tr("Beta-Feedback öffnen", "Open beta feedback")} onClick={() => openFeedback(f.dir)} />
              {f.new.length > 0 ? <IconButton size="sm" icon={CheckCheck} busy={busy === `app:${f.dir}`} label={tr("Als gesehen markieren", "Mark as seen")} onClick={() => void seenApp(f.dir)} /> : null}
            </header>
            {f.bundle_id ? <div class="mp-inbox-sub faint">{f.bundle_id}</div> : null}
            {f.error ? (
              <div class="mp-inbox-error">
                <AlertTriangle size={12} /> {f.error}
              </div>
            ) : null}
            {f.new.length > 0 ? (
              <ul class="mp-inbox-list">
                {f.new.map((item) => (
                  <FeedbackRow key={item.id} item={item} now={now} onOpen={() => openFeedback(f.dir)} onSeen={() => void seenApp(f.dir)} />
                ))}
              </ul>
            ) : null}
          </section>
        ))}
      </PanelFrame>
    </div>
  );
}

function IssueRow({ issue, now, onOpen, onSeen }: { issue: InboxIssue; now: number; onOpen: () => void; onSeen: () => void }) {
  const images = issue.images ?? [];
  return (
    <li
      class="mp-inbox-row is-link is-issue"
      onClick={onOpen}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(e, [
          { label: tr("Issue öffnen", "Open issue"), icon: CircleDot, onSelect: onOpen },
          { label: tr("Auf GitHub öffnen", "Open on GitHub"), icon: ArrowUpRight, disabled: !issue.url, onSelect: () => window.open(issue.url, "_blank", "noopener") },
          { separator: true, label: "" },
          { label: tr("Repo als gesehen markieren", "Mark repo as seen"), icon: CheckCheck, onSelect: onSeen },
        ]);
      }}
    >
      <CircleDot size={14} class="is-new" />
      <div class="grow mp-inbox-row__main">
        <div class="mp-inbox-row__title">
          <span class="mono faint">#{issue.number}</span> {issue.title}
        </div>
        {issue.excerpt ? <div class="mp-inbox-row__excerpt muted">{issue.excerpt}</div> : null}
        <div class="mp-inbox-row__meta faint">
          {issue.author ? <span>@{issue.author}</span> : null}
          {issue.created_at ? <span title={fmtDateTime(issue.created_at)}>{fmtRelative(issue.created_at, now)}</span> : null}
        </div>
      </div>
      {images.length > 0 ? (
        <div class="mp-inbox-thumbs">
          {images.slice(0, 3).map((_, i) => (
            <Thumb key={i} urls={images} index={i} size={44} more={i === 2 && images.length > 3 ? images.length - 3 : undefined} />
          ))}
        </div>
      ) : null}
    </li>
  );
}

function FeedbackRow({ item, now, onOpen, onSeen }: { item: InboxFeedbackItem; now: number; onOpen: () => void; onSeen: () => void }) {
  const shots = (item.screenshots ?? []).filter((s): s is string => typeof s === "string");
  const crash = item.kind === "crash";
  return (
    <li
      class="mp-inbox-row is-link"
      onClick={onOpen}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(e, [
          { label: tr("Beta-Feedback öffnen", "Open beta feedback"), icon: MessageSquareWarning, onSelect: onOpen },
          { separator: true, label: "" },
          { label: tr("App als gesehen markieren", "Mark app as seen"), icon: CheckCheck, onSelect: onSeen },
        ]);
      }}
    >
      {crash ? <Bug size={14} class="is-crash" /> : <Camera size={14} class="is-shot" />}
      <div class="grow mp-inbox-row__main">
        <div class={`mp-inbox-row__title ${item.comment ? "" : "muted"}`}>{item.comment?.trim() || (crash ? tr("Absturz", "Crash") : tr("Screenshot ohne Kommentar", "Screenshot without comment"))}</div>
        <div class="mp-inbox-row__meta faint">
          {item.created_at ? <span title={fmtDateTime(item.created_at)}>{fmtRelative(item.created_at, now)}</span> : null}
          {item.build ? <span>{item.build}</span> : null}
          {item.device ? <span>{item.device}</span> : null}
        </div>
      </div>
      {shots.length > 0 ? (
        <div class="mp-inbox-thumbs">
          <Thumb urls={shots} size={44} more={shots.length > 1 ? shots.length - 1 : undefined} />
        </div>
      ) : null}
    </li>
  );
}

definePanel<Params>({
  kind: "inbox",
  title: () => tr("Neu", "New"),
  icon: Inbox,
  component: InboxPanel,
  placement: "right",
  singleton: true,
  feature: "inbox",
  minimumWidth: 260,
  initialWidth: 380,
  menu: {
    group: "insight",
    order: 20,
    label: () => tr("Neu", "New"),
    description: () => tr("Neue Issues, TestFlight-Feedback und Software-Updates", "New issues, TestFlight feedback and software updates"),
  },
});
