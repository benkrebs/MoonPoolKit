// GitHub issues of a repository: filtered list, master-detail with Markdown thread, label/assignee editing,
// comments with image uploads, new issues; NEW badges from the background scan.

import { CircleDot, Copy, ExternalLink, Funnel, MessageSquare, Plus, RefreshCw, Search, Tag, UserCheck } from "lucide-preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { fmtDateTime, fmtRelative, tr } from "../../i18n.ts";
import { DEFAULT_FILTER, imageSrc, isNarrowed, matchesIssue, settledOptionIds, statusByIssue, type GHIssue, type GHIssueFilter, type GHProject, type GHStatusOption, type GHUser } from "../../lib/github-model.ts";
import type { IssuesParams } from "../../shell/actions.ts";
import { definePanel, type PanelProps } from "../../shell/panels.ts";
import { notices } from "../../state/store.ts";
import { Button, EmptyState, ErrorBox, IconButton, Input, Pill, Segmented, Spinner, Toolbar } from "../../ui/controls.tsx";
import { useAsync, useDebounced, useNow, useStoredState } from "../../ui/hooks.ts";
import { openMenu } from "../../ui/overlay.tsx";
import { ghCreateIssue, ghIssues, ghProject, ghProjects, ghRepo, loadRepoMeta, markIssuesSeen, repoMeta, storedProjectId, storeProjectId } from "./api.ts";
import { DirButton, useElementWidth, usePanelDir, useSplit } from "./common.tsx";
import { IssueDetail } from "./detail.tsx";
import { AvatarStack, copyText, GHProblem, IssueStateIcon, LabelPill, NewBadge, openImage, openIssueEditor, pickLabels, StatusPill } from "./shared.tsx";
import "./issues.css";

type Params = IssuesParams;

const WIDE = 760;

function IssuesPanel({ ctx }: PanelProps<Params>) {
  const pd = usePanelDir(ctx);
  const dir = pd.dir;
  const number = ctx.params.number ?? null;
  const [rootRef, width] = useElementWidth<HTMLDivElement>();
  const wide = width === 0 || width >= WIDE;
  useNow(60_000);

  // ---- repo ----
  const repoQ = useAsync((signal) => ghRepo(dir!, signal), [dir], { enabled: !!dir });
  const repo = repoQ.error ? undefined : repoQ.data;
  const full = repo?.full_name ?? null;
  useEffect(() => {
    if (full && dir) void loadRepoMeta(full, dir);
  }, [full]);
  const meta = full ? repoMeta.value[full] : undefined;

  useEffect(() => {
    ctx.setTitle(repo ? (number ? `#${number} · ${repo.name}` : tr(`Issues · ${repo.name}`, `Issues · ${repo.name}`)) : tr("Issues", "Issues"));
  }, [repo?.name, number]);

  // ---- filter + list ----
  const [filter, setFilterState] = useStoredState<GHIssueFilter>("issues.filter", DEFAULT_FILTER);
  const setFilter = (change: Partial<GHIssueFilter>): void => setFilterState({ ...filter, ...change });
  const debounced = useDebounced(filter, 350);
  const listQ = useAsync((signal) => ghIssues(dir!, debounced, signal), [full, JSON.stringify(debounced)], { enabled: !!full && !!dir });

  // Coming back to the panel after a while: refresh the list.
  const listLoadedAt = useRef(0);
  useEffect(() => {
    if (listQ.data) listLoadedAt.current = Date.now();
  }, [listQ.data]);
  useEffect(() => {
    if (ctx.active && listLoadedAt.current && Date.now() - listLoadedAt.current > 60_000) listQ.reload();
  }, [ctx.active]);

  // ---- project (status pills, "only active") ----
  const [projectId, setProjectId] = useState<string | null>(null);
  useEffect(() => {
    setProjectId(null);
    if (!full || !dir) return;
    const stored = storedProjectId(full);
    if (stored) {
      setProjectId(stored);
      return;
    }
    let cancelled = false;
    ghProjects(dir)
      .then((projects) => {
        const linked = projects.find((p) => p.linked);
        if (!cancelled && linked) {
          storeProjectId(full, linked.id);
          setProjectId(linked.id);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [full]);
  const projQ = useAsync((signal) => ghProject(projectId!, signal), [projectId], { enabled: !!projectId });
  const project: GHProject | undefined = projQ.error ? undefined : projQ.data;
  const status = useMemo(() => statusByIssue(project), [project]);
  const settled = useMemo(() => settledOptionIds(project), [project]);
  const [hideSettled, setHideSettled] = useStoredState("issues.hideSettled", true);

  // ---- NEW badges + seen marking ----
  const newNumbers = (full && notices.value?.github.find((g) => g.repo.toLowerCase() === full.toLowerCase())?.new.map((i) => i.number)) || [];
  const newSig = newNumbers.join(",");
  const [fresh, setFresh] = useState<Set<number>>(() => new Set());
  const marked = useRef<string | null>(null);
  useEffect(() => {
    setFresh(new Set());
    marked.current = null;
  }, [full]);
  useEffect(() => {
    if (!full || !ctx.visible) return;
    if (newNumbers.length > 0) setFresh((prev) => new Set([...prev, ...newNumbers]));
    if (newNumbers.length > 0 || marked.current !== full) {
      marked.current = full;
      void markIssuesSeen(full);
    }
  }, [full, ctx.visible, newSig]);

  // ---- derived list ----
  const all = listQ.data ?? [];
  const filtered = all.filter((i) => matchesIssue(filter, i, repo?.viewer_login));
  const hideActive = hideSettled && filter.state !== "closed" && settled.size > 0;
  const isSettled = (i: GHIssue): boolean => {
    const opt = status.get(i.id);
    return i.state === "open" && !!opt && settled.has(opt.id);
  };
  const shown = (hideActive ? filtered.filter((i) => !isSettled(i)) : filtered).sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0));
  const hiddenCount = hideActive ? filtered.length - shown.length : 0;

  const upsert = (issue: GHIssue): void => {
    const list = listQ.data ?? [];
    const at = list.findIndex((i) => i.id === issue.id || i.number === issue.number);
    listQ.setData(at >= 0 ? list.map((i, k) => (k === at ? issue : i)) : [issue, ...list]);
  };
  const removeIssue = (n: number): void => {
    listQ.setData((listQ.data ?? []).filter((i) => i.number !== n));
    if (number === n) ctx.updateParams({ number: undefined });
  };
  const select = (n: number | null): void => ctx.updateParams({ number: n ?? undefined });

  const newIssue = async (): Promise<void> => {
    if (!repo || !full || !dir) return;
    await openIssueEditor({
      mode: "create",
      repo: full,
      repoUrl: repo.url,
      path: dir,
      heading: repo.full_name,
      onSave: async (d) => {
        const issue = await ghCreateIssue(dir, d);
        upsert(issue);
        // Your own issue is not news for the background scan.
        void markIssuesSeen(full, issue.number);
        select(issue.number);
      },
    });
  };

  // ---- keyboard ----
  useEffect(() => {
    if (!ctx.active || !repo) return;
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null;
      if (t && (t.closest("input, textarea, select, [contenteditable=true]") || t.closest(".mp-dialog"))) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        rootRef.current?.querySelector<HTMLInputElement>(".mp-issues-search input")?.focus();
      } else if (e.key === "n" || e.key === "c") {
        e.preventDefault();
        void newIssue();
      } else if (e.key === "j" || e.key === "k" || e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (shown.length === 0) return;
        e.preventDefault();
        const at = shown.findIndex((i) => i.number === number);
        const down = e.key === "j" || e.key === "ArrowDown";
        const next = at < 0 ? 0 : Math.max(0, Math.min(shown.length - 1, at + (down ? 1 : -1)));
        select(shown[next]!.number);
      } else if (e.key === "Escape" && number !== null && !wide) {
        select(null);
      } else if (e.key === "r") {
        listQ.reload();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const split = useSplit("issues.list", 420, 280, width, 360);

  // ---- render ----
  if (!dir) {
    return (
      <div class="mp-issues" ref={rootRef}>
        <Toolbar>
          <DirButton pd={pd} />
        </Toolbar>
        <EmptyState icon={CircleDot} title={tr("Kein Ordner ausgewählt", "No folder selected")}>
          {tr("Wähle einen Bereich (Pane) oder einen Ordner in einem GitHub-Repository.", "Select a pane or a folder inside a GitHub repository.")}
        </EmptyState>
      </div>
    );
  }

  const toolbar = (
    <Toolbar class="mp-issues-toolbar">
      <DirButton pd={pd} label={repo?.name} />
      {repo ? (
        <a class="mp-issues-repo" href={repo.url} target="_blank" rel="noopener noreferrer" title={tr("Auf GitHub öffnen", "Open on GitHub")}>
          <span class="faint">{repo.owner}/</span>
          <b>{repo.name}</b>
          <ExternalLink size={12} />
        </a>
      ) : null}
      <span class="mp-spacer" />
      {repoQ.loading || listQ.loading ? <Spinner size={14} /> : null}
      <IconButton
        icon={RefreshCw}
        label={tr("Neu laden (r)", "Reload (r)")}
        disabled={!repo}
        onClick={() => {
          repoQ.reload();
          listQ.reload();
          projQ.reload();
          if (full) void loadRepoMeta(full, dir, true);
        }}
      />
      {repo ? (
        <IconButton
          icon={Copy}
          label={tr("Repo-Link kopieren", "Copy repo link")}
          onClick={() => void copyText(repo.url)}
        />
      ) : null}
      <Button variant="primary" size="sm" icon={Plus} disabled={!repo} onClick={() => void newIssue()} title={tr("Neues Issue (n)", "New issue (n)")} class="mp-issues-newbtn">
        {tr("Neues Issue", "New issue")}
      </Button>
    </Toolbar>
  );

  if (repoQ.error) {
    return (
      <div class="mp-issues" ref={rootRef}>
        {toolbar}
        <GHProblem error={repoQ.error} dir={dir} onRetry={repoQ.reload} />
      </div>
    );
  }
  if (!repo) {
    return (
      <div class="mp-issues" ref={rootRef}>
        {toolbar}
        <div class="mp-issues-loading">
          <Spinner size={20} />
          <span class="muted">{tr("Repo wird gelesen …", "Reading repository …")}</span>
        </div>
      </div>
    );
  }

  // Wide enough: keep the list narrow and show a hint where the detail goes.
  const placeholder = wide && number === null && width >= 1000;
  const labelsByName = new Map((meta?.labels ?? []).map((l) => [l.name, l]));
  const filterBar = (
    <div class="mp-issues-filters">
      <Segmented
        size="sm"
        value={filter.state}
        onValue={(state) => setFilter({ state })}
        options={[
          { value: "open", label: tr("Offen", "Open") },
          { value: "closed", label: tr("Geschlossen", "Closed") },
          { value: "all", label: tr("Alle", "All") },
        ]}
      />
      <Input
        class="mp-issues-search"
        icon={Search}
        value={filter.q}
        onValue={(q) => setFilter({ q })}
        placeholder={tr("Suchen (Titel, Text) – /", "Search (title, body) – /")}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setFilter({ q: "" });
            (e.currentTarget as HTMLInputElement).blur();
          }
        }}
      />
      <Pill icon={UserCheck} active={filter.mine} tone={filter.mine ? "accent" : "neutral"} onClick={() => setFilter({ mine: !filter.mine })} title={tr("Nur mir zugewiesene Issues", "Only issues assigned to me")}>
        {tr("Mir zugewiesen", "Assigned to me")}
      </Pill>
      <Pill
        icon={Tag}
        active={filter.labels.length > 0}
        tone={filter.labels.length > 0 ? "accent" : "neutral"}
        title={tr("Nach Labels filtern (alle müssen passen)", "Filter by labels (all must match)")}
        onClick={async () => {
          const next = await pickLabels(full!, dir, filter.labels);
          if (next) setFilter({ labels: next });
        }}
      >
        {filter.labels.length > 0 ? tr(`Labels (${filter.labels.length})`, `Labels (${filter.labels.length})`) : tr("Labels", "Labels")}
      </Pill>
      {filter.labels.map((n) => (
        <LabelPill key={n} label={labelsByName.get(n) ?? { name: n, color: "8b949e" }} onRemove={() => setFilter({ labels: filter.labels.filter((x) => x !== n) })} />
      ))}
      {settled.size > 0 && filter.state !== "closed" ? (
        <Pill
          icon={Funnel}
          active={hideSettled}
          tone={hideSettled ? "info" : "neutral"}
          onClick={() => setHideSettled(!hideSettled)}
          title={tr("Offene Issues ausblenden, die auf dem Board in Review/Done oder später liegen", "Hide open issues that sit in Review/Done or later on the board")}
        >
          {tr("Nur aktive", "Active only")}
          {hiddenCount > 0 ? <span class="mp-issues-filters__count">−{hiddenCount}</span> : null}
        </Pill>
      ) : null}
      {isNarrowed(filter) ? (
        <button type="button" class="mp-link mp-issues-filters__reset" onClick={() => setFilter({ labels: [], mine: false, q: "" })}>
          {tr("Filter zurücksetzen", "Reset filters")}
        </button>
      ) : null}
    </div>
  );

  const list = (
    <div class="mp-issues-listpane" style={wide && (number !== null || placeholder) ? { width: `${split.width}px` } : undefined}>
      {filterBar}
      <div class="mp-issues-list" role="listbox" aria-label={tr("Issues", "Issues")}>
        {!repo.has_issues ? <div class="mp-issues-banner">{tr("Issues sind in diesem Repository auf GitHub deaktiviert.", "Issues are disabled for this repository on GitHub.")}</div> : null}
        {listQ.error && !listQ.data ? <ErrorBox error={listQ.error} onRetry={listQ.reload} /> : null}
        {listQ.error && listQ.data ? <ErrorBox error={listQ.error} onRetry={listQ.reload} /> : null}
        {!listQ.data && listQ.loading ? (
          <div class="mp-issues-loading">
            <Spinner size={18} />
          </div>
        ) : null}
        {listQ.data && shown.length === 0 && !listQ.loading ? (
          <EmptyState icon={CircleDot} title={isNarrowed(filter) || hiddenCount > 0 ? tr("Keine Treffer", "No matches") : tr("Keine Issues", "No issues")}>
            {isNarrowed(filter) || hiddenCount > 0
              ? tr("Kein Issue passt zum Filter.", "No issue matches the filter.")
              : filter.state === "open"
                ? tr("Keine offenen Issues.", "No open issues.")
                : filter.state === "closed"
                  ? tr("Keine geschlossenen Issues.", "No closed issues.")
                  : tr("Dieses Repo hat noch keine Issues.", "This repository has no issues yet.")}
          </EmptyState>
        ) : null}
        {shown.map((issue) => (
          <IssueRow
            key={issue.id || issue.number}
            issue={issue}
            selected={issue.number === number}
            fresh={fresh.has(issue.number)}
            status={status.get(issue.id)}
            users={meta?.users}
            onSelect={() => select(issue.number)}
            onMenu={(e) =>
              openMenu(e, [
                { label: tr("Öffnen", "Open"), icon: MessageSquare, onSelect: () => select(issue.number) },
                { label: tr("Auf GitHub öffnen", "Open on GitHub"), icon: ExternalLink, onSelect: () => window.open(issue.url, "_blank", "noopener") },
                { label: tr("Link kopieren", "Copy link"), icon: Copy, onSelect: () => void copyText(issue.url) },
              ])
            }
          />
        ))}
        {listQ.data && listQ.data.length >= 100 ? <div class="mp-issues-list__more faint">{tr("Die neuesten 100 Issues – Suche oder Filter grenzen weiter ein.", "The 100 most recent issues – search or filter to narrow down.")}</div> : null}
      </div>
      <div class="mp-issues-list__foot faint">
        {tr(`${shown.length} Issues`, `${shown.length} issues`)}
        {hiddenCount > 0 ? tr(` · ${hiddenCount} in Review/Done ausgeblendet`, ` · ${hiddenCount} in review/done hidden`) : ""}
      </div>
    </div>
  );

  const detail =
    number !== null ? (
      <IssueDetail
        key={`${full}#${number}`}
        repo={repo}
        dir={dir}
        number={number}
        preview={all.find((i) => i.number === number)}
        users={meta?.users}
        labels={meta?.labels}
        onBack={wide ? undefined : () => select(null)}
        onClose={wide ? () => select(null) : undefined}
        onUpsert={upsert}
        onDeleted={removeIssue}
        onIssue={select}
        statusOption={(id) => status.get(id)}
      />
    ) : null;

  return (
    <div class={`mp-issues ${wide ? "is-wide" : "is-narrow"}`} ref={rootRef}>
      {toolbar}
      <div class="mp-issues-body">
        {wide ? (
          <>
            {list}
            {detail ? (
              <>
                {split.handle}
                <div class="mp-issues-detailpane">{detail}</div>
              </>
            ) : placeholder ? (
              <>
                {split.handle}
                <div class="mp-issues-detailpane">
                  <EmptyState icon={MessageSquare} title={tr("Issue wählen", "Select an issue")}>
                    {tr("j/k oder ↑/↓ blättern, n legt ein neues Issue an, / sucht.", "j/k or ↑/↓ to move, n for a new issue, / to search.")}
                  </EmptyState>
                </div>
              </>
            ) : null}
          </>
        ) : detail ? (
          <div class="mp-issues-detailpane">{detail}</div>
        ) : (
          list
        )}
      </div>
    </div>
  );
}

function IssueRow({
  issue,
  selected,
  fresh,
  status,
  users,
  onSelect,
  onMenu,
}: {
  issue: GHIssue;
  selected: boolean;
  fresh: boolean;
  status: GHStatusOption | undefined;
  users: GHUser[] | undefined;
  onSelect: () => void;
  onMenu: (e: MouseEvent) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const first = issue.images[0];
  return (
    <div
      ref={ref}
      role="option"
      aria-selected={selected}
      tabIndex={-1}
      class={`mp-issues-row is-${issue.state} ${selected ? "is-selected" : ""} ${fresh ? "is-fresh" : ""}`}
      onClick={onSelect}
      onContextMenu={onMenu}
    >
      <span class="mp-issues-row__icon">
        <IssueStateIcon state={issue.state} />
      </span>
      <div class="mp-issues-row__main">
        <div class="mp-issues-row__title">{issue.title}</div>
        {issue.labels.length > 0 || status ? (
          <div class="mp-issues-row__labels">
            {status ? <StatusPill option={status} /> : null}
            {issue.labels.map((l) => (
              <LabelPill key={l.name} label={l} />
            ))}
          </div>
        ) : null}
        <div class="mp-issues-row__meta">
          {fresh ? <NewBadge /> : null}
          <span class="num">#{issue.number}</span>
          <span title={fmtDateTime(issue.updated_at)}>{fmtRelative(issue.updated_at)}</span>
          <span class="faint">{issue.author}</span>
          <span class="mp-spacer" />
          <AvatarStack logins={issue.assignees} users={users} size={16} />
          {issue.comments > 0 ? (
            <span class="mp-issues-row__comments">
              <MessageSquare size={11} />
              {issue.comments}
            </span>
          ) : null}
        </div>
      </div>
      {first ? (
        <button
          type="button"
          class="mp-issues-row__thumb"
          title={tr("Bild ansehen", "View image")}
          onClick={(e) => {
            e.stopPropagation();
            openImage(imageSrc(first));
          }}
        >
          <img src={imageSrc(first)} alt="" loading="lazy" />
          {issue.images.length > 1 ? <span>+{issue.images.length - 1}</span> : null}
        </button>
      ) : null}
    </div>
  );
}

definePanel<Params>({
  kind: "issues",
  title: () => tr("Issues", "Issues"),
  icon: CircleDot,
  component: IssuesPanel,
  placement: "center",
  instanceId: (p) => p.path ?? "active",
  minimumWidth: 260,
  menu: { group: "github", order: 10, label: () => tr("Issues", "Issues"), description: () => tr("GitHub-Issues des Repos: Liste, Details, Kommentare, neue Issues", "GitHub issues of the repo: list, details, comments, new issues") },
});
