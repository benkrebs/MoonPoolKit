// Kit & Git sources: MoonPoolKit, MoonPool checkout and further sources with release / main channel, update info,
// commit list before confirming, install / update with live log.

import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { AlertTriangle, ArrowDownCircle, ExternalLink, GitBranch, RefreshCw, ShieldAlert, XOctagon } from "lucide-preact";
import { get, post, put } from "../../api/http.ts";
import { fmtDateTime, fmtRelative, tr } from "../../i18n.ts";
import { Button, EmptyState, ErrorBox, Pill, Section, Segmented, Spinner } from "../../ui/controls.tsx";
import { useAsync } from "../../ui/hooks.ts";
import { DialogFrame, openDialog, toast } from "../../ui/overlay.tsx";
import { commitsAhead, repoWebUrl } from "../../lib/gatewayAdmin.ts";
import { CommandLine, errCode, errText, ExtLink, isRunning, JobLog, KV, Notice, SectionShell, usePoll, type SectionProps } from "./common.tsx";
import type { Job, KitSource, KitStatus } from "./types.ts";

type UpdateInfo = { kind: "release"; tag: string } | { kind: "main"; behind: number | null } | { kind: "other" } | { kind: "none" };

function updateInfo(s: KitSource): UpdateInfo {
  if (!s.update?.available) return { kind: "none" };
  if (s.update.kind === "release") return { kind: "release", tag: s.update.target ?? s.release?.tag ?? "" };
  if (s.update.kind === "main") return { kind: "main", behind: s.update.behind ?? s.main?.commits_since_release ?? null };
  return { kind: "other" };
}

function updateText(s: KitSource): string {
  const u = updateInfo(s);
  switch (u.kind) {
    case "release":
      return u.tag ? tr(`Release ${u.tag} verfügbar`, `Release ${u.tag} available`) : tr("Neues Release verfügbar", "New release available");
    case "main":
      if (u.behind === null) return tr("Neue Zwischenstände auf main", "New in-between states on main");
      return u.behind === 1 ? tr("1 neuer Commit auf main (Zwischenstand)", "1 new commit on main (in-between state)") : tr(`${u.behind} neue Commits auf main (Zwischenstände)`, `${u.behind} new commits on main (in-between states)`);
    case "other":
      return tr("Update verfügbar", "Update available");
    default:
      return s.present ? tr("Aktuell", "Up to date") : tr("Nicht installiert", "Not installed");
  }
}

function currentText(s: KitSource): string | null {
  const c = s.current;
  if (!c) return null;
  if (c.kind === "release" && c.tag) return `Release ${c.tag}`;
  const commit = c.commit?.slice(0, 7) ?? null;
  if (c.kind && c.kind !== "main") return c.describe ?? commit;
  if (c.tag && commit) {
    const ahead = commitsAhead(c.describe);
    return `main @ ${commit} (${c.tag}${ahead ? ` + ${ahead}` : ""})`;
  }
  return commit ? `main @ ${commit}` : c.describe;
}

function problemText(s: KitSource): string | null {
  const explanation =
    s.error_code === "tag_moved"
      ? tr("Ein bekannter Release-Tag zeigt jetzt auf einen anderen Commit – Update gesperrt. Prüfe das Repository, bevor du weitermachst.", "A known release tag now points to a different commit – update blocked. Check the repository before you continue.")
      : s.error_code === "fetch_failed"
        ? tr("Abrufen fehlgeschlagen – Netzwerk oder Zugriff auf das Repository prüfen.", "Fetch failed – check the network or access to the repository.")
        : s.error_code === "repo_invalid"
          ? tr("Repository-Adresse ungültig (erlaubt: https://…, git@host:owner/name oder ein lokaler Ordner).", "Invalid repository address (allowed: https://…, git@host:owner/name or a local folder).")
          : s.error_code === "no_commits"
            ? tr("Der Checkout enthält noch keine Commits.", "The checkout has no commits yet.")
            : null;
  const detail = s.error || null;
  if (explanation && detail) return `${explanation} (${detail})`;
  return explanation ?? detail;
}

function updateErrorText(e: unknown): string {
  switch (errCode(e)) {
    case "tag_moved":
      return tr("Der Release-Tag wurde upstream verschoben. Aus Sicherheitsgründen wird nicht aktualisiert.", "The release tag was moved upstream. For safety, no update is done.");
    case "not_on_channel":
      return tr("Der Checkout steht weder auf main noch auf einem Release-Tag. Bitte auf dem Mac auf den Kanal zurückwechseln.", "The checkout is neither on main nor on a release tag. Please switch back to the channel on the Mac.");
    case "dirty":
      return tr("Im Checkout liegen ungesicherte Änderungen. Bitte erst auf dem Mac sichern oder verwerfen.", "The checkout has uncommitted changes. Commit or discard them on the Mac first.");
    case "not_installed":
      return tr("Die Quelle ist noch nicht installiert.", "The source is not installed yet.");
    case "busy":
      return tr("Es läuft bereits eine Kit-Aktion.", "A kit action is already running.");
    default:
      return errText(e);
  }
}

function versionRows(s: KitSource): [ComponentChildren, ComponentChildren][] {
  const rows: [ComponentChildren, ComponentChildren][] = [];
  if (s.release?.tag) rows.push([tr("Neuestes Release", "Latest release"), <code>{[s.release.tag, dateText(s.release.date)].filter(Boolean).join(" · ")}</code>]);
  if (s.main)
    rows.push([
      "main",
      <span>
        <code>{[s.main.commit?.slice(0, 7), dateText(s.main.date)].filter(Boolean).join(" · ")}</code>
        {s.main.subject ? <div class="faint mp-gateway-small">{s.main.subject}</div> : null}
      </span>,
    ]);
  return rows;
}

function dateText(d: string | null | undefined): string | null {
  return d ? fmtDateTime(d, { dateStyle: "medium" }) : null;
}

function confirmKit(s: KitSource, install: boolean): Promise<boolean | undefined> {
  const command = install ? s.install_command : s.update_command;
  const commits = s.update?.commits ?? [];
  const behind = s.update?.behind ?? commits.length;
  return openDialog<boolean>(
    (close) => (
      <DialogFrame
        title={install ? tr(`${s.name} installieren`, `Install ${s.name}`) : tr(`${s.name} aktualisieren`, `Update ${s.name}`)}
        icon={ArrowDownCircle}
        onClose={() => close(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => close(false)}>
              {tr("Abbrechen", "Cancel")}
            </Button>
            <Button variant="primary" autoFocus onClick={() => close(true)}>
              {install ? tr("Installieren", "Install") : tr("Aktualisieren", "Update")}
            </Button>
          </>
        }
      >
        <div class="mp-gateway-confirm">
          <p>
            {install
              ? tr(
                  `Der Mac klont ${s.repo ?? "das Repository"} nach ${s.path ?? "~/.local/share/moonpool/kit"} (Kanal ${s.channel}) und richtet es ein.`,
                  `The Mac clones ${s.repo ?? "the repository"} to ${s.path ?? "~/.local/share/moonpool/kit"} (channel ${s.channel}) and sets it up.`,
                )
              : tr(
                  `${updateText(s)}. Der Mac aktualisiert den Checkout${s.update?.target ? ` auf ${s.update.target}` : ""} und richtet ihn neu ein.`,
                  `${updateText(s)}. The Mac updates the checkout${s.update?.target ? ` to ${s.update.target}` : ""} and sets it up again.`,
                )}
          </p>
          {command ? <CommandLine command={command} /> : null}
          {!install ? (
            <>
              <h4 class="mp-gateway-h4">
                {behind > commits.length
                  ? tr(`Neue Commits (${commits.length} von ${behind})`, `New commits (${commits.length} of ${behind})`)
                  : behind === 1
                    ? tr("1 neuer Commit", "1 new commit")
                    : tr(`${behind} neue Commits`, `${behind} new commits`)}
              </h4>
              {commits.length === 0 ? (
                <div class="muted">{tr("Keine Commit-Liste vom Gateway.", "No commit list from the gateway.")}</div>
              ) : (
                <ul class="mp-gateway-commits">
                  {commits.map((c) => (
                    <li key={c.commit}>
                      <code class="faint">{c.commit.slice(0, 7)}</code>
                      <span class="grow">{c.subject || tr("(ohne Beschreibung)", "(no description)")}</span>
                      <span class="faint">{dateText(c.date)}</span>
                    </li>
                  ))}
                </ul>
              )}
              <p class="faint">
                {tr(
                  "Prüfe, ob die Änderungen zu dem passen, was du erwartest. Unbekannte Commits? Dann lieber nicht aktualisieren.",
                  "Check that the changes match what you expect. Unknown commits? Better not update.",
                )}
              </p>
            </>
          ) : null}
        </div>
      </DialogFrame>
    ),
    { wide: true },
  );
}

export function KitSection({ visible }: SectionProps) {
  const kit = useAsync((signal) => get<KitStatus>("/api/kit", undefined, signal), []);
  const [checking, setChecking] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [jobs, setJobs] = useState<Record<string, Job>>({});
  const data = kit.data;

  const jobOf = (s: KitSource): Job | null => {
    const local = jobs[s.id];
    if (local && (!s.job || local.id === s.job.id || isRunning(local))) return local;
    return s.job ?? local ?? null;
  };
  const running = (data?.sources ?? []).map(jobOf).find((j) => isRunning(j)) ?? null;

  usePoll(
    () => {
      if (!running) return;
      void get<{ job: Job | null }>("/api/kit/job", { id: running.id }).then(
        (r) => {
          if (!r.job) return;
          const job = r.job;
          const owner = data?.sources.find((s) => jobOf(s)?.id === job.id)?.id;
          if (owner) setJobs((j) => ({ ...j, [owner]: job }));
          if (job.state !== "running") kit.reload();
        },
        () => {},
      );
    },
    visible && running !== null,
    1200,
  );

  const check = async (): Promise<void> => {
    setChecking(true);
    try {
      kit.setData(await post<KitStatus>("/api/kit/check", {}));
    } catch (e) {
      toast(e, "error");
    } finally {
      setChecking(false);
    }
  };

  const setChannel = async (s: KitSource, channel: string): Promise<void> => {
    if (channel === s.channel) return;
    setSwitching(s.id);
    try {
      kit.setData(await put<KitStatus>("/api/kit/channel", { id: s.id, channel }));
    } catch (e) {
      toast(e, "error");
    } finally {
      setSwitching(null);
    }
  };

  const start = async (s: KitSource, install: boolean): Promise<void> => {
    if (!(await confirmKit(s, install))) return;
    try {
      const r = await post<{ job: Job }>(install ? "/api/kit/install" : "/api/kit/update", { id: s.id });
      setJobs((j) => ({ ...j, [s.id]: r.job }));
    } catch (e) {
      toast(updateErrorText(e), "error");
      kit.reload();
    }
  };

  return (
    <SectionShell
      icon={GitBranch}
      title={tr("Kit & Updates", "Kit & updates")}
      subtitle={data ? <>{tr("Zuletzt geprüft", "Last checked")} {data.checked_at ? fmtRelative(data.checked_at) : "–"}</> : null}
      actions={
        <Button icon={RefreshCw} busy={checking} onClick={() => void check()}>
          {tr("Jetzt prüfen", "Check now")}
        </Button>
      }
    >
      {kit.error && !data ? <ErrorBox error={kit.error} onRetry={kit.reload} /> : null}
      {!data && kit.loading ? <EmptyState icon={GitBranch} title={<Spinner />} /> : null}
      <div class="mp-gateway-grid is-wide">
        {(data?.sources ?? []).map((s) => {
          const u = updateInfo(s);
          const job = jobOf(s);
          const busy = running !== null || switching !== null;
          const problem = problemText(s);
          const web = repoWebUrl(s.repo);
          return (
            <Section
              key={s.id}
              icon={GitBranch}
              title={
                <>
                  {s.name} <span class="faint mp-gateway-kind">{s.id === "kit" ? tr("Werkzeuge", "Tools") : s.id === "moonpool" ? tr("Quellcode", "Source code") : tr("Quelle", "Source")}</span>
                </>
              }
              actions={
                u.kind === "release" ? (
                  <Pill tone="new">Release</Pill>
                ) : u.kind === "main" ? (
                  <Pill tone="info">main</Pill>
                ) : u.kind === "other" ? (
                  <Pill tone="new">Update</Pill>
                ) : (
                  <Pill tone={s.present ? "success" : "neutral"}>{s.present ? tr("aktuell", "up to date") : tr("fehlt", "missing")}</Pill>
                )
              }
            >
              <div class="mp-gateway-kit">
                <div class="mp-gateway-kit__current">
                  {currentText(s) ? <code class="mp-gateway-kit__ver">{currentText(s)}</code> : null}
                  {dateText(s.current?.date) ? <span class="faint">{tr("Stand", "As of")}: {dateText(s.current?.date)}</span> : null}
                </div>
                {s.path ? (
                  <code class="faint truncate mp-gateway-small" title={s.path}>
                    {s.path}
                  </code>
                ) : null}
                <div class="row mp-gateway-gap">
                  <span class="muted">{tr("Kanal", "Channel")}</span>
                  <Segmented
                    size="sm"
                    value={s.channel}
                    options={[
                      { value: "release", label: "Release", title: tr("Getaggte Version (vX.Y.Z), empfohlen", "Tagged version (vX.Y.Z), recommended") },
                      { value: "main", label: "main", title: tr("Jeder Zwischenstand", "Every in-between state") },
                    ]}
                    onValue={(c) => {
                      if (!busy) void setChannel(s, c);
                    }}
                  />
                  {switching === s.id ? <Spinner size={12} /> : null}
                </div>
                <div class={u.kind === "none" ? "muted" : "mp-gateway-new"}>
                  <ArrowDownCircle size={13} /> {updateText(s)}
                </div>
                <KV rows={versionRows(s)} />
                {s.channel === "release" && (s.main?.commits_since_release ?? 0) > 0 ? (
                  <div class="faint mp-gateway-small">
                    {s.main?.commits_since_release === 1
                      ? tr("main ist 1 Commit weiter als das letzte Release", "main is 1 commit ahead of the last release")
                      : tr(`main ist ${s.main?.commits_since_release} Commits weiter als das letzte Release`, `main is ${s.main?.commits_since_release} commits ahead of the last release`)}
                  </div>
                ) : null}
                {s.dirty ? (
                  <Notice tone="warning" icon={AlertTriangle}>
                    {tr("Ungesicherte Änderungen im Checkout – Update gesperrt.", "Uncommitted changes in the checkout – update blocked.")}
                  </Notice>
                ) : null}
                {problem ? (
                  <Notice tone="danger" icon={s.error_code === "tag_moved" ? ShieldAlert : XOctagon}>
                    {problem}
                  </Notice>
                ) : null}
                {job ? <JobLog job={job} compact doneText={tr(`Fertig – ${s.name} ist eingerichtet`, `Done – ${s.name} is set up`)} /> : null}
                <div class="row mp-gateway-gap">
                  {!s.present ? (
                    <Button variant="primary" icon={ArrowDownCircle} disabled={busy} onClick={() => void start(s, true)}>
                      {tr("Installieren", "Install")}
                    </Button>
                  ) : u.kind !== "none" ? (
                    <Button variant="primary" icon={ArrowDownCircle} disabled={busy || s.dirty || s.error_code === "tag_moved"} onClick={() => void start(s, false)}>
                      {u.kind === "main" ? tr("Auf neuesten main-Stand aktualisieren", "Update to latest main") : tr("Aktualisieren", "Update")}
                    </Button>
                  ) : null}
                  {web ? (
                    <ExtLink href={web}>
                      <span class="row mp-gateway-gap-sm">
                        <ExternalLink size={13} /> {tr("Repository öffnen", "Open repository")}
                      </span>
                    </ExtLink>
                  ) : null}
                </div>
              </div>
            </Section>
          );
        })}
      </div>
      {data ? (
        <p class="faint mp-gateway-foot">
          {tr(
            "Release = getaggte Version (vX.Y.Z), empfohlen. main = jeder Zwischenstand, sobald er im Repository landet. Aktualisieren verweigert der Mac, wenn im Checkout ungesicherte Änderungen liegen.",
            "Release = tagged version (vX.Y.Z), recommended. main = every in-between state as soon as it lands in the repository. The Mac refuses to update when the checkout has uncommitted changes.",
          )}
        </p>
      ) : null}
    </SectionShell>
  );
}
