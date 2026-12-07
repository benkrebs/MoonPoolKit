// Git panel: branch/upstream/ahead-behind, changes grouped (conflicts, staged, changed, untracked) with a diff
// view (list | diff split), commit box with file selection, push, pull (ff-only) and the commit log.

import { useEffect, useMemo, useState } from "preact/hooks";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CircleCheck,
  Copy,
  FileText,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  GitCompare,
  RefreshCw,
  Send,
  X,
} from "lucide-preact";
import { ApiError } from "../../api/http.ts";
import { fmtDateTime, fmtRelative, tr } from "../../i18n.ts";
import { openFile, openFolder, type DirParams } from "../../shell/actions.ts";
import { definePanel, type PanelProps } from "../../shell/panels.ts";
import { Button, Checkbox, EmptyState, ErrorBox, IconButton, Spinner, Toolbar } from "../../ui/controls.tsx";
import { useAsync, useInterval, useNow } from "../../ui/hooks.ts";
import { openMenu, toast } from "../../ui/overlay.tsx";
import { baseName, DirButton, tildePath, useElementWidth, usePanelDir, useSplit } from "../issues/common.tsx";
import { copyText } from "../issues/shared.tsx";
import { gitCommit, gitEntries, gitLog, gitPull, gitPush, gitStatus, GROUP_ORDER, type GitEntry, type GitGroup, type GitStatus } from "./api.ts";
import { StatusBadge } from "./badge.tsx";
import { DiffView } from "./diff.tsx";
import "./git.css";

type Params = DirParams & { file?: string };

const WIDE = 700;
const REFRESH_MS = 10_000;

interface ActionOutput {
  title: string;
  text: string;
  failed: boolean;
  at: number;
}

const GROUP_TITLE = (g: GitGroup): string =>
  ({
    conflicted: tr("Konflikte", "Conflicts"),
    staged: tr("Vorgemerkt", "Staged"),
    changed: tr("Geändert", "Changed"),
    untracked: tr("Nicht versioniert", "Untracked"),
  })[g];

function GitPanel({ ctx }: PanelProps<Params>) {
  const pd = usePanelDir(ctx);
  const dir = pd.dir;
  const [rootRef, width] = useElementWidth<HTMLDivElement>();
  const wide = width === 0 || width >= WIDE;
  useNow(60_000);

  const statusQ = useAsync((signal) => gitStatus(dir!, signal), [dir], { enabled: !!dir && ctx.visible });
  const status: GitStatus | undefined = statusQ.error ? undefined : statusQ.data;
  const root = status?.root ?? null;
  const [refreshKey, setRefreshKey] = useState(0);
  const [logTick, setLogTick] = useState(0);
  const [logLimit, setLogLimit] = useState(30);

  const refresh = (withLog = false): void => {
    if (!dir) return;
    statusQ.reload();
    setRefreshKey((k) => k + 1);
    if (withLog) setLogTick((t) => t + 1);
  };
  useInterval(() => refresh(), ctx.visible && dir ? REFRESH_MS : 0);
  useEffect(() => {
    if (ctx.active && dir && statusQ.data) refresh(true);
  }, [ctx.active]);

  const logKey = `${root}|${status?.branch}|${status?.ahead}|${status?.behind}|${status?.files.length}|${logLimit}|${logTick}`;
  const logQ = useAsync((signal) => gitLog(root!, logLimit, signal), [logKey], { enabled: !!root });

  useEffect(() => {
    ctx.setTitle(root ? `Git · ${baseName(root)}` : "Git");
  }, [root]);

  // ---- entries + selection ----
  const entries = useMemo(() => gitEntries(status?.files ?? []), [status]);
  const selectedKey = ctx.params.file ?? null;
  const selected = entries.find((e) => e.key === selectedKey) ?? null;
  const select = (key: string | null): void => ctx.updateParams({ file: key ?? undefined });

  const paths = useMemo(() => [...new Set((status?.files ?? []).map((f) => f.path))], [status]);
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  const included = paths.filter((p) => !excluded.has(p));
  const allIncluded = included.length === paths.length;
  const toggle = (path: string, on: boolean): void => {
    const next = new Set(excluded);
    if (on) next.delete(path);
    else next.add(path);
    setExcluded(next);
  };
  const setMany = (list: string[], on: boolean): void => {
    const next = new Set(excluded);
    for (const p of list) {
      if (on) next.delete(p);
      else next.add(p);
    }
    setExcluded(next);
  };

  // ---- actions ----
  const [message, setMessage] = useState("");
  const [running, setRunning] = useState<null | "commit" | "push" | "pull">(null);
  const [output, setOutput] = useState<ActionOutput | null>(null);

  const commit = async (push: boolean): Promise<void> => {
    if (!root || running) return;
    const text = message.trim();
    if (!text || included.length === 0) return;
    // Renamed files: include the old path so the removal is committed too.
    const files = allIncluded
      ? undefined
      : [...new Set(included.flatMap((p) => [p, ...(status?.files.filter((f) => f.path === p && f.orig_path).map((f) => f.orig_path!) ?? [])]))];
    setRunning("commit");
    try {
      const res = await gitCommit(root, text, files, push);
      const title = push
        ? res.pushed
          ? tr(`Commit ${res.short} gepusht`, `Commit ${res.short} pushed`)
          : tr(`Commit ${res.short} (nicht gepusht)`, `Commit ${res.short} (not pushed)`)
        : tr(`Commit ${res.short}`, `Commit ${res.short}`);
      const body = [res.output, res.push_error ? tr(`Push fehlgeschlagen:\n${res.push_error}`, `Push failed:\n${res.push_error}`) : ""].filter(Boolean).join("\n\n");
      setOutput({ title, text: body, failed: push && !res.pushed, at: Date.now() });
      toast(title, push && !res.pushed ? "error" : "success");
      setMessage("");
      setExcluded(new Set());
    } catch (e) {
      setOutput({ title: tr("Commit fehlgeschlagen", "Commit failed"), text: e instanceof Error ? e.message : String(e), failed: true, at: Date.now() });
    } finally {
      setRunning(null);
      refresh(true);
    }
  };

  const run = async (kind: "push" | "pull"): Promise<void> => {
    if (!root || running) return;
    setRunning(kind);
    const label = kind === "push" ? "Push" : "Pull";
    try {
      const res = await (kind === "push" ? gitPush(root) : gitPull(root));
      setOutput({ title: tr(`${label} erfolgreich`, `${label} succeeded`), text: res.output, failed: false, at: Date.now() });
      toast(tr(`${label} erfolgreich`, `${label} succeeded`), "success");
    } catch (e) {
      setOutput({ title: tr(`${label} fehlgeschlagen`, `${label} failed`), text: e instanceof Error ? e.message : String(e), failed: true, at: Date.now() });
      toast(tr(`${label} fehlgeschlagen`, `${label} failed`), "error");
    } finally {
      setRunning(null);
      refresh(true);
    }
  };

  // ---- keyboard: j/k through files ----
  useEffect(() => {
    if (!ctx.active || entries.length === 0) return;
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, [contenteditable=true], .mp-dialog") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "j" || e.key === "k") {
        e.preventDefault();
        const at = entries.findIndex((x) => x.key === selectedKey);
        const next = at < 0 ? 0 : Math.max(0, Math.min(entries.length - 1, at + (e.key === "j" ? 1 : -1)));
        select(entries[next]!.key);
      } else if (e.key === "Escape" && selectedKey) {
        select(null);
      } else if (e.key === "r") {
        refresh(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const split = useSplit("git.list", 380, 280, width, 320);

  // ---- render ----
  const toolbar = (
    <Toolbar class="mp-git-toolbar">
      <DirButton pd={pd} label={root ? baseName(root) : undefined} />
      {status ? (
        <span class="mp-git-branch" title={status.upstream ? tr(`Upstream: ${status.upstream}`, `Upstream: ${status.upstream}`) : tr("Kein Upstream", "No upstream")}>
          <GitBranch size={13} />
          <b>{status.branch ?? tr("(losgelöster HEAD)", "(detached HEAD)")}</b>
          {status.upstream ? <span class="mp-git-branch__up faint">→ {status.upstream}</span> : null}
        </span>
      ) : null}
      {status && (status.ahead > 0 || status.behind > 0) ? (
        <span class="mp-git-ab">
          {status.ahead > 0 ? (
            <span class="is-ahead" title={tr(`${status.ahead} Commits vor dem Upstream`, `${status.ahead} commits ahead of upstream`)}>
              ↑{status.ahead}
            </span>
          ) : null}
          {status.behind > 0 ? (
            <span class="is-behind" title={tr(`${status.behind} Commits hinter dem Upstream`, `${status.behind} commits behind upstream`)}>
              ↓{status.behind}
            </span>
          ) : null}
        </span>
      ) : null}
      <span class="mp-spacer" />
      {statusQ.loading && statusQ.data ? <Spinner size={13} /> : null}
      <Button size="sm" variant="subtle" icon={ArrowDown} busy={running === "pull"} disabled={!root || !!running} onClick={() => void run("pull")} title={tr("Pull (nur Fast-Forward)", "Pull (fast-forward only)")} class="mp-git-tbbtn">
        {tr("Pull", "Pull")}
        {status && status.behind > 0 ? ` ${status.behind}` : ""}
      </Button>
      <Button size="sm" variant={status && status.ahead > 0 ? "primary" : "subtle"} icon={ArrowUp} busy={running === "push"} disabled={!root || !!running} onClick={() => void run("push")} title={tr("Push (setzt den Upstream, falls nötig)", "Push (sets the upstream if needed)")} class="mp-git-tbbtn">
        {tr("Push", "Push")}
        {status && status.ahead > 0 ? ` ${status.ahead}` : ""}
      </Button>
      <IconButton icon={RefreshCw} label={tr("Aktualisieren (r)", "Refresh (r)")} disabled={!dir} onClick={() => refresh(true)} />
      <IconButton icon={FolderOpen} label={tr("Ordner öffnen", "Open folder")} disabled={!root} onClick={() => root && openFolder(root)} />
    </Toolbar>
  );

  if (!dir) {
    return (
      <div class="mp-git" ref={rootRef}>
        {toolbar}
        <EmptyState icon={GitBranch} title={tr("Kein Ordner ausgewählt", "No folder selected")}>
          {tr("Wähle einen Bereich (Pane) oder einen Ordner in einem Git-Repository.", "Select a pane or a folder inside a git repository.")}
        </EmptyState>
      </div>
    );
  }
  if (statusQ.error) {
    const notRepo = statusQ.error instanceof ApiError && statusQ.error.code === "not_a_repository";
    return (
      <div class="mp-git" ref={rootRef}>
        {toolbar}
        {output ? <OutputBox output={output} onClose={() => setOutput(null)} /> : null}
        <EmptyState
          icon={GitBranch}
          title={notRepo ? tr("Kein Git-Repository", "Not a git repository") : tr("Git-Status nicht verfügbar", "Git status unavailable")}
          action={
            <Button icon={RefreshCw} onClick={() => refresh(true)}>
              {tr("Erneut versuchen", "Try again")}
            </Button>
          }
        >
          {notRepo
            ? tr(`„${tildePath(dir)}“ liegt in keinem Git-Repository. Wähle oben einen anderen Ordner oder folge einem Bereich in einem Repo.`, `"${tildePath(dir)}" is not inside a git repository. Pick another folder above or follow a pane inside a repo.`)
            : statusQ.error instanceof Error
              ? statusQ.error.message
              : String(statusQ.error)}
        </EmptyState>
      </div>
    );
  }
  if (!status) {
    return (
      <div class="mp-git" ref={rootRef}>
        {toolbar}
        <div class="mp-git-center">
          <Spinner size={20} />
        </div>
      </div>
    );
  }

  const placeholder = wide && !selected && width >= 900 && entries.length > 0;
  const groups = GROUP_ORDER.map((g) => ({ group: g, items: entries.filter((e) => e.group === g) })).filter((g) => g.items.length > 0);
  const canCommit = !running && message.trim() !== "" && included.length > 0;

  const rowMenu = (e: MouseEvent, entry: GitEntry): void => {
    const full = `${status.root}/${entry.file.path}`;
    const parent = full.slice(0, full.lastIndexOf("/"));
    openMenu(e, [
      { label: tr("Diff anzeigen", "Show diff"), icon: GitCompare, onSelect: () => select(entry.key) },
      { label: tr("Datei öffnen", "Open file"), icon: FileText, disabled: entry.letter === "D", onSelect: () => openFile(full) },
      { label: tr("Ordner öffnen", "Open folder"), icon: FolderOpen, onSelect: () => openFolder(parent) },
      { label: tr("Pfad kopieren", "Copy path"), icon: Copy, onSelect: () => void copyText(full, tr("Pfad kopiert", "Path copied")) },
      { label: tr("Nur diese Datei committen", "Commit only this file"), icon: Check, separator: true, onSelect: () => setExcluded(new Set(paths.filter((p) => p !== entry.file.path))) },
      { label: tr("Alle Dateien auswählen", "Select all files"), icon: CircleCheck, onSelect: () => setExcluded(new Set()) },
    ]);
  };

  const listPane = (
    <div class="mp-git-list" style={wide && (selected || placeholder) ? { width: `${split.width}px` } : undefined}>
      <div class="mp-git-summary">
        {status.clean ? (
          <span class="mp-git-clean">
            <CircleCheck size={14} /> {tr("Arbeitskopie sauber", "Working tree clean")}
          </span>
        ) : (
          <span class="mp-git-dirty">{paths.length === 1 ? tr("1 Änderung", "1 change") : tr(`${paths.length} Änderungen`, `${paths.length} changes`)}</span>
        )}
        <span class="mp-git-summary__root faint" title={status.root}>
          {tildePath(status.root)}
        </span>
      </div>

      {output ? <OutputBox output={output} onClose={() => setOutput(null)} /> : null}

      {!status.clean ? (
        <div class="mp-git-commit">
          <textarea
            class="mp-git-commit__msg"
            rows={3}
            value={message}
            placeholder={status.branch ? tr(`Commit-Nachricht (auf ${status.branch}) – ⌘↵ committen`, `Commit message (on ${status.branch}) – ⌘↵ to commit`) : tr("Commit-Nachricht – ⌘↵ committen", "Commit message – ⌘↵ to commit")}
            disabled={running === "commit"}
            onInput={(e) => setMessage((e.currentTarget as HTMLTextAreaElement).value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void commit(e.shiftKey);
              }
            }}
          />
          <div class="mp-git-commit__row">
            <Checkbox
              checked={allIncluded}
              indeterminate={!allIncluded && included.length > 0}
              onChange={(on) => setExcluded(on ? new Set() : new Set(paths))}
              label={<span class="mp-git-commit__count">{tr(`${included.length}/${paths.length} Dateien`, `${included.length}/${paths.length} files`)}</span>}
            />
            <span class="mp-spacer" />
            <Button size="sm" icon={GitCommitHorizontal} busy={running === "commit"} disabled={!canCommit} onClick={() => void commit(false)} title={tr("Commit (⌘↵)", "Commit (⌘↵)")}>
              {tr("Commit", "Commit")}
            </Button>
            <Button size="sm" variant="primary" icon={Send} disabled={!canCommit} onClick={() => void commit(true)} title={tr("Commit & Push (⇧⌘↵)", "Commit & push (⇧⌘↵)")}>
              {tr("Commit & Push", "Commit & push")}
            </Button>
          </div>
        </div>
      ) : null}

      {groups.map(({ group, items }) => {
        const groupPaths = [...new Set(items.map((i) => i.file.path))];
        const on = groupPaths.filter((p) => !excluded.has(p)).length;
        return (
          <section key={group} class={`mp-git-group is-${group}`}>
            <header class="mp-git-group__head">
              <Checkbox checked={on === groupPaths.length} indeterminate={on > 0 && on < groupPaths.length} onChange={(v) => setMany(groupPaths, v)} />
              <span class="mp-git-group__title">{GROUP_TITLE(group)}</span>
              <span class="mp-git-group__count">{items.length}</span>
            </header>
            {items.map((entry) => {
              const name = entry.file.path.split("/").pop() ?? entry.file.path;
              const folder = entry.file.path.slice(0, entry.file.path.length - name.length).replace(/\/$/, "");
              return (
                <div
                  key={entry.key}
                  class={`mp-git-file ${entry.key === selectedKey ? "is-selected" : ""} ${excluded.has(entry.file.path) ? "is-excluded" : ""}`}
                  onClick={() => select(entry.key)}
                  onDblClick={() => entry.letter !== "D" && openFile(`${status.root}/${entry.file.path}`)}
                  onContextMenu={(e) => rowMenu(e, entry)}
                  title={entry.file.path}
                >
                  <span onClick={(e) => e.stopPropagation()}>
                    <Checkbox checked={!excluded.has(entry.file.path)} onChange={(v) => toggle(entry.file.path, v)} />
                  </span>
                  <StatusBadge entry={entry} />
                  <span class="mp-git-file__name">{name}</span>
                  <span class="mp-git-file__dir">{entry.file.orig_path ? `← ${entry.file.orig_path}` : folder}</span>
                </div>
              );
            })}
          </section>
        );
      })}

      <section class="mp-git-log">
        <header class="mp-git-group__head">
          <GitCommitHorizontal size={14} />
          <span class="mp-git-group__title">{tr("Verlauf", "History")}</span>
          {logQ.loading ? <Spinner size={11} /> : null}
        </header>
        {logQ.error && !logQ.data ? <ErrorBox error={logQ.error} onRetry={logQ.reload} /> : null}
        {logQ.data && logQ.data.length === 0 ? <div class="faint mp-git-log__empty">{tr("Noch keine Commits.", "No commits yet.")}</div> : null}
        <ol class="mp-git-timeline">
          {(logQ.data ?? []).map((c, i) => (
            <li key={c.sha} class={i === 0 ? "is-head" : ""}>
              <span class="mp-git-timeline__dot" />
              <div class="mp-git-timeline__subject" title={c.subject}>
                {c.subject}
              </div>
              <div class="mp-git-timeline__meta">
                <button type="button" class="mp-git-sha" title={tr(`${c.sha} – klicken zum Kopieren`, `${c.sha} – click to copy`)} onClick={() => void copyText(c.sha, tr("SHA kopiert", "SHA copied"))}>
                  {c.short}
                </button>
                <span class="truncate">{c.author}</span>
                <span title={fmtDateTime(c.date)}>{fmtRelative(c.date)}</span>
              </div>
            </li>
          ))}
        </ol>
        {logQ.data && logQ.data.length >= logLimit && logLimit < 500 ? (
          <button type="button" class="mp-link mp-git-log__more" onClick={() => setLogLimit(Math.min(500, logLimit + 50))}>
            {tr("Ältere Commits laden", "Load older commits")}
          </button>
        ) : null}
      </section>
    </div>
  );

  const diff = selected ? <DiffView key={selected.key} root={status.root} entry={selected} refreshKey={refreshKey} onBack={wide ? undefined : () => select(null)} onClose={wide ? () => select(null) : undefined} /> : null;

  return (
    <div class={`mp-git ${wide ? "is-wide" : "is-narrow"}`} ref={rootRef}>
      {toolbar}
      <div class="mp-git-body">
        {wide ? (
          <>
            {listPane}
            {diff ? (
              <>
                {split.handle}
                <div class="mp-git-diffpane">{diff}</div>
              </>
            ) : placeholder ? (
              <>
                {split.handle}
                <div class="mp-git-diffpane">
                  <EmptyState icon={GitCompare} title={tr("Datei wählen", "Select a file")}>
                    {tr("Klick auf eine Änderung zeigt den Diff; j/k blättert, Doppelklick öffnet die Datei.", "Click a change to see its diff; j/k moves, double-click opens the file.")}
                  </EmptyState>
                </div>
              </>
            ) : null}
          </>
        ) : diff ? (
          <div class="mp-git-diffpane">{diff}</div>
        ) : (
          listPane
        )}
      </div>
    </div>
  );
}

function OutputBox({ output, onClose }: { output: ActionOutput; onClose: () => void }) {
  return (
    <div class={`mp-git-output ${output.failed ? "is-failed" : "is-ok"}`}>
      <header>
        {output.failed ? null : <CircleCheck size={13} />}
        <b>{output.title}</b>
        <span class="faint">{fmtRelative(output.at)}</span>
        <span class="mp-spacer" />
        <IconButton size="sm" icon={Copy} label={tr("Ausgabe kopieren", "Copy output")} onClick={() => void copyText(output.text, tr("Ausgabe kopiert", "Output copied"))} />
        <IconButton size="sm" icon={X} label={tr("Ausblenden", "Dismiss")} onClick={onClose} />
      </header>
      <pre>{output.text || tr("(keine Ausgabe)", "(no output)")}</pre>
    </div>
  );
}

definePanel<Params>({
  kind: "git",
  title: () => tr("Git", "Git"),
  icon: GitBranch,
  component: GitPanel,
  placement: "right",
  feature: "git",
  instanceId: (p) => p.path ?? "active",
  minimumWidth: 260,
  initialWidth: 420,
  menu: { group: "work", order: 30, label: () => tr("Git", "Git"), description: () => tr("Status, Diff, Commit, Push/Pull und Verlauf des Repos", "Status, diff, commit, push/pull and history of the repo") },
});
