// GitHub project board (Projects v2): Kanban columns by the status field, drag & drop between columns, new issues
// straight into a column, existing issues added to the project; cards open in the Issues panel.

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  CircleDot,
  Copy,
  ExternalLink,
  Link as LinkIcon,
  ListPlus,
  Plus,
  RefreshCw,
  Search,
  SquareKanban,
  Tag,
  Unlink,
  UserCheck,
} from "lucide-preact";
import { ApiError } from "../../api/http.ts";
import { tr } from "../../i18n.ts";
import {
  boardColumns,
  DEFAULT_FILTER,
  isLocalIssue,
  isNarrowed,
  matchesCard,
  NO_STATUS_ID,
  statusHex,
  type GHBoardColumn,
  type GHIssue,
  type GHIssueFilter,
  type GHProject,
  type GHProjectItem,
  type GHRepo,
  type GHUser,
} from "../../lib/github-model.ts";
import { openIssues, type DirParams } from "../../shell/actions.ts";
import { definePanel, type PanelProps } from "../../shell/panels.ts";
import { Button, EmptyState, IconButton, Input, Pill, Select, Spinner, Toolbar } from "../../ui/controls.tsx";
import { useAsync, useStoredState } from "../../ui/hooks.ts";
import { DialogFrame, openDialog, openMenu, toast, type MenuItem } from "../../ui/overlay.tsx";
import {
  ghAddToProject,
  ghCreateIssue,
  ghErrorMessage,
  ghIssues,
  ghMoveItem,
  ghProject,
  ghProjects,
  ghRepo,
  loadRepoMeta,
  markIssuesSeen,
  repoMeta,
  storedProjectId,
  storeProjectId,
} from "../issues/api.ts";
import { DirButton, usePanelDir } from "../issues/common.tsx";
import { AvatarStack, copyText, GHProblem, IssueStateIcon, LabelPill, openIssueEditor, pickLabels } from "../issues/shared.tsx";
import "./board.css";

type Params = DirParams & { project_id?: string };

const DRAG_TYPE = "application/x-moonpool-board-item";
const STALE_MS = 60_000;

function itemFromIssue(itemId: string, issue: GHIssue, optionId: string | null, repo: string): GHProjectItem {
  return {
    id: itemId,
    status_option_id: optionId,
    content: { type: "Issue", id: issue.id, number: issue.number, title: issue.title, state: issue.state, url: issue.url, repo, labels: issue.labels, assignees: issue.assignees },
  };
}

function BoardPanel({ ctx }: PanelProps<Params>) {
  const pd = usePanelDir(ctx);
  const dir = pd.dir;

  const repoQ = useAsync((signal) => ghRepo(dir!, signal), [dir], { enabled: !!dir });
  const repo = repoQ.error ? undefined : repoQ.data;
  const full = repo?.full_name ?? null;
  useEffect(() => {
    if (full && dir) void loadRepoMeta(full, dir);
  }, [full]);
  const meta = full ? repoMeta.value[full] : undefined;

  // ---- projects ----
  const projectsQ = useAsync((signal) => ghProjects(dir!, signal), [full], { enabled: !!full && !!dir });
  const explicit = ctx.params.project_id;
  const projectId: string | null = explicit === "" ? null : (explicit ?? (full ? storedProjectId(full) : null) ?? projectsQ.data?.find((p) => p.linked)?.id ?? null);
  const selectProject = (id: string | null): void => {
    if (full) storeProjectId(full, id);
    ctx.updateParams({ project_id: id ?? "" });
  };
  const projQ = useAsync((signal) => ghProject(projectId!, signal), [projectId], { enabled: !!projectId });
  const project: GHProject | undefined = projQ.data && projQ.data.id === projectId ? projQ.data : undefined;
  const projRef = useRef(project);
  projRef.current = project;
  const loadedAt = useRef(0);
  useEffect(() => {
    if (projQ.data) loadedAt.current = Date.now();
  }, [projQ.data]);
  useEffect(() => {
    if (ctx.active && projectId && loadedAt.current && Date.now() - loadedAt.current > STALE_MS) projQ.reload();
  }, [ctx.active]);

  const summary = projectsQ.data?.find((p) => p.id === projectId);
  useEffect(() => {
    const name = project?.title ?? summary?.title;
    ctx.setTitle(name ? tr(`Board · ${name}`, `Board · ${name}`) : repo ? tr(`Board · ${repo.name}`, `Board · ${repo.name}`) : tr("Board", "Board"));
  }, [project?.title, summary?.title, repo?.name]);

  // ---- filter ----
  const [filter, setFilterState] = useStoredState<GHIssueFilter>("board.filter", DEFAULT_FILTER);
  const setFilter = (change: Partial<GHIssueFilter>): void => setFilterState({ ...filter, ...change });
  const columns = useMemo(() => (project ? boardColumns(project, (i) => matchesCard(filter, i.content, repo?.viewer_login)) : []), [project, filter, repo?.viewer_login]);

  // ---- mutations ----
  const setProject = (p: GHProject): void => projQ.setData(p);

  const move = async (itemId: string, target: GHBoardColumn): Promise<void> => {
    const p = projRef.current;
    const field = p?.status_field;
    if (!p || !field) return;
    const item = p.items.find((i) => i.id === itemId);
    const optionId = target.option?.id ?? null;
    if (!item || item.status_option_id === optionId || (optionId === null && target.id === NO_STATUS_ID && !item.status_option_id)) return;
    const previous = item.status_option_id;
    setProject({ ...p, items: p.items.map((i) => (i.id === itemId ? { ...i, status_option_id: optionId } : i)) });
    try {
      await ghMoveItem(p.id, itemId, field.id, optionId);
    } catch (e) {
      const cur = projRef.current;
      if (cur) setProject({ ...cur, items: cur.items.map((i) => (i.id === itemId ? { ...i, status_option_id: previous } : i)) });
      toast(ghErrorMessage(e), "error");
    }
  };

  /** Adds an issue to the project (and into `column`); returns false when GitHub refused. */
  const addIssue = async (issue: GHIssue, column: GHBoardColumn | null): Promise<boolean> => {
    const p = projRef.current;
    if (!p || !full) return false;
    const itemId = await ghAddToProject(p.id, issue.id);
    const optionId = column?.option?.id ?? null;
    if (optionId && p.status_field) await ghMoveItem(p.id, itemId, p.status_field.id, optionId);
    const cur = projRef.current ?? p;
    if (!cur.items.some((i) => i.id === itemId)) setProject({ ...cur, items: [...cur.items, itemFromIssue(itemId, issue, optionId, full)] });
    return true;
  };

  const newIssue = async (column: GHBoardColumn | null): Promise<void> => {
    if (!repo || !full || !dir) return;
    await openIssueEditor({
      mode: "create",
      repo: full,
      repoUrl: repo.url,
      path: dir,
      heading: column ? tr(`${repo.full_name} · Spalte „${column.option?.name ?? "Ohne Status"}“`, `${repo.full_name} · column "${column.option?.name ?? "No status"}"`) : repo.full_name,
      onSave: async (d) => {
        const issue = await ghCreateIssue(dir, d);
        void markIssuesSeen(full, issue.number);
        try {
          await addIssue(issue, column);
          toast(tr(`#${issue.number} angelegt.`, `#${issue.number} created.`), "success");
        } catch (e) {
          toast(tr(`Issue #${issue.number} angelegt, aber nicht ins Projekt übernommen: ${ghErrorMessage(e)}`, `Issue #${issue.number} created but not added to the project: ${ghErrorMessage(e)}`), "error");
        }
      },
    });
  };

  const addExisting = async (): Promise<void> => {
    if (!project || !dir || !repo) return;
    await openDialog<true>((close) => <AddIssueDialog repo={repo} dir={dir} project={project} columns={boardColumns(project)} onAdd={addIssue} close={close} />, { wide: true });
  };

  // ---- drag & drop ----
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropCol, setDropCol] = useState<string | null>(null);
  const canMove = !!project?.status_field;

  const open = (item: GHProjectItem): void => {
    const c = item.content;
    if (isLocalIssue(c, full) && c.number !== undefined) openIssues(dir ?? undefined, c.number);
    else if (c.url) window.open(c.url, "_blank", "noopener");
  };

  const cardMenu = (e: MouseEvent, item: GHProjectItem, column: GHBoardColumn): void => {
    const c = item.content;
    const items: MenuItem[] = [];
    if (isLocalIssue(c, full)) items.push({ label: tr("Im Issues-Panel öffnen", "Open in Issues panel"), icon: CircleDot, onSelect: () => open(item) });
    if (c.url) {
      items.push({ label: tr("Auf GitHub öffnen", "Open on GitHub"), icon: ExternalLink, onSelect: () => window.open(c.url, "_blank", "noopener") });
      items.push({ label: tr("Link kopieren", "Copy link"), icon: Copy, onSelect: () => void copyText(c.url!) });
    }
    if (canMove) {
      const targets = columns.filter((col) => col.id !== column.id);
      targets.forEach((t, i) =>
        items.push({
          label: tr(`Nach „${t.option?.name ?? "Ohne Status"}“`, `To "${t.option?.name ?? "No status"}"`),
          icon: i === 0 ? ArrowLeftRight : undefined,
          separator: i === 0,
          onSelect: () => void move(item.id, t),
        }),
      );
      if (column.option && !columns.some((col) => col.id === NO_STATUS_ID)) {
        items.push({ label: tr("Nach „Ohne Status“", 'To "No status"'), onSelect: () => void move(item.id, { option: null, id: NO_STATUS_ID, items: [], total: 0 }) });
      }
    }
    openMenu(e, items);
  };

  // ---- render ----
  const projectMenu = (e: MouseEvent): void => {
    const list = projectsQ.data ?? [];
    const linked = list.filter((p) => p.linked);
    const others = list.filter((p) => !p.linked);
    const items: MenuItem[] = [];
    if (linked.length > 0) {
      items.push({ label: tr("Mit dem Repo verknüpft", "Linked to the repository"), disabled: true });
      for (const p of linked) items.push({ label: p.title, hint: `#${p.number}${p.closed ? tr(" · geschlossen", " · closed") : ""}`, checked: p.id === projectId, icon: LinkIcon, onSelect: () => selectProject(p.id) });
    }
    if (others.length > 0) {
      items.push({ label: tr("Weitere Projekte", "Other projects"), disabled: true, separator: linked.length > 0 });
      for (const p of others) items.push({ label: p.title, hint: p.owner, checked: p.id === projectId, onSelect: () => selectProject(p.id) });
    }
    if (projectId) items.push({ label: tr("Kein Projekt anzeigen", "Show no project"), icon: Unlink, separator: true, onSelect: () => selectProject(null) });
    items.push({ label: tr("Projektliste aktualisieren", "Refresh project list"), icon: RefreshCw, separator: !projectId, onSelect: () => projectsQ.reload() });
    openMenu(e.currentTarget as HTMLElement, items);
  };

  const labelsByName = new Map((meta?.labels ?? []).map((l) => [l.name, l]));

  const toolbar = (
    <Toolbar class="mp-board-toolbar">
      <DirButton pd={pd} label={repo?.name} />
      {repo ? (
        <button type="button" class="mp-board-picker" onClick={projectMenu} disabled={!projectsQ.data && !projectsQ.error} title={tr("Projekt wählen", "Choose project")}>
          <SquareKanban size={14} />
          <span class="mp-board-picker__name">{project?.title ?? summary?.title ?? (projectsQ.loading ? tr("Projekte laden …", "Loading projects …") : tr("Projekt wählen", "Choose project"))}</span>
          <ChevronDown size={13} />
        </button>
      ) : null}
      <span class="mp-spacer" />
      {projQ.loading || projectsQ.loading ? <Spinner size={13} /> : null}
      {project ? (
        <>
          <Button size="sm" variant="subtle" icon={ListPlus} onClick={() => void addExisting()} title={tr("Vorhandenes Issue ins Projekt übernehmen", "Add an existing issue to the project")} class="mp-board-tbbtn">
            {tr("Issue hinzufügen", "Add issue")}
          </Button>
          <Button size="sm" variant="primary" icon={Plus} onClick={() => void newIssue(columns[0] ?? null)} title={tr("Neues Issue in der ersten Spalte", "New issue in the first column")} class="mp-board-tbbtn">
            {tr("Neu", "New")}
          </Button>
        </>
      ) : null}
      <IconButton icon={RefreshCw} label={tr("Board aktualisieren", "Refresh board")} disabled={!repo} onClick={() => (projectId ? projQ.reload() : projectsQ.reload())} />
      {project?.url ? <IconButton icon={ExternalLink} label={tr("Projekt auf GitHub öffnen", "Open project on GitHub")} onClick={() => window.open(project.url, "_blank", "noopener")} /> : null}
    </Toolbar>
  );

  const filterBar = project ? (
    <div class="mp-board-filters">
      <Input class="mp-board-search" icon={Search} value={filter.q} onValue={(q) => setFilter({ q })} placeholder={tr("Karten filtern (Titel, #, Label, @)", "Filter cards (title, #, label, @)")} />
      <Pill icon={UserCheck} active={filter.mine} tone={filter.mine ? "accent" : "neutral"} onClick={() => setFilter({ mine: !filter.mine })}>
        {tr("Mir zugewiesen", "Assigned to me")}
      </Pill>
      <Pill
        icon={Tag}
        active={filter.labels.length > 0}
        tone={filter.labels.length > 0 ? "accent" : "neutral"}
        onClick={async () => {
          if (!full || !dir) return;
          const next = await pickLabels(full, dir, filter.labels);
          if (next) setFilter({ labels: next });
        }}
      >
        {filter.labels.length > 0 ? `${tr("Labels", "Labels")} (${filter.labels.length})` : tr("Labels", "Labels")}
      </Pill>
      {filter.labels.map((n) => (
        <LabelPill key={n} label={labelsByName.get(n) ?? { name: n, color: "8b949e" }} onRemove={() => setFilter({ labels: filter.labels.filter((x) => x !== n) })} />
      ))}
      {isNarrowed(filter) ? (
        <button type="button" class="mp-link mp-board-filters__reset" onClick={() => setFilter({ labels: [], mine: false, q: "" })}>
          {tr("Filter zurücksetzen", "Reset filters")}
        </button>
      ) : null}
      <span class="mp-spacer" />
      <span class="faint mp-board-filters__total">{tr(`${project.items.length} Karten`, `${project.items.length} cards`)}</span>
    </div>
  ) : null;

  const content = (() => {
    if (!dir) {
      return (
        <EmptyState icon={SquareKanban} title={tr("Kein Ordner ausgewählt", "No folder selected")}>
          {tr("Wähle einen Bereich (Pane) oder einen Ordner in einem GitHub-Repository.", "Select a pane or a folder inside a GitHub repository.")}
        </EmptyState>
      );
    }
    if (repoQ.error) return <GHProblem error={repoQ.error} dir={dir} onRetry={repoQ.reload} />;
    if (!repo) {
      return (
        <div class="mp-board-center">
          <Spinner size={20} />
          <span class="muted">{tr("Repo wird gelesen …", "Reading repository …")}</span>
        </div>
      );
    }
    if (!projectId) {
      if (projectsQ.error) return <ProjectsError error={projectsQ.error} onRetry={projectsQ.reload} />;
      if (!projectsQ.data) {
        return (
          <div class="mp-board-center">
            <Spinner size={20} />
          </div>
        );
      }
      if (projectsQ.data.length === 0) {
        return (
          <EmptyState icon={SquareKanban} title={tr("Keine Projekte", "No projects")}>
            {tr("Der Owner des Repos hat keine offenen GitHub-Projekte. Lege eines auf github.com an.", "The repository owner has no open GitHub projects. Create one on github.com.")}
          </EmptyState>
        );
      }
      return (
        <EmptyState
          icon={LinkIcon}
          title={tr("Projekt wählen", "Choose a project")}
          action={
            <Button variant="primary" icon={SquareKanban} onClick={projectMenu}>
              {tr("Projekt wählen", "Choose project")}
            </Button>
          }
        >
          {tr("Wähle oben ein Projekt – die Auswahl wird für dieses Repo gespeichert.", "Pick a project above – the choice is remembered for this repository.")}
        </EmptyState>
      );
    }
    if (!project) {
      if (projQ.error) return <ProjectsError error={projQ.error} onRetry={projQ.reload} board />;
      return (
        <div class="mp-board-center">
          <Spinner size={20} />
          <span class="muted">{tr("Board wird geladen …", "Loading board …")}</span>
        </div>
      );
    }
    return (
      <>
        {filterBar}
        {!project.status_field ? (
          <div class="mp-board-banner">
            {tr("Dieses Projekt hat kein Status-Feld – Spalten gibt es erst mit einem Single-Select-Feld „Status“.", 'This project has no status field – columns need a single-select field "Status".')}
          </div>
        ) : null}
        <div class="mp-board-columns">
          {columns.map((column) => (
            <BoardColumn
              key={column.id}
              column={column}
              narrowed={isNarrowed(filter)}
              repo={repo}
              users={meta?.users}
              canMove={canMove}
              dragId={dragId}
              dropTarget={dropCol === column.id}
              onDragState={(id) => {
                setDragId(id);
                if (!id) setDropCol(null);
              }}
              onDropTarget={(on) => setDropCol((cur) => (on ? column.id : cur === column.id ? null : cur))}
              onDrop={(id) => {
                setDropCol(null);
                setDragId(null);
                void move(id, column);
              }}
              onNew={() => void newIssue(column)}
              onOpen={open}
              onMenu={(e, item) => cardMenu(e, item, column)}
            />
          ))}
        </div>
      </>
    );
  })();

  return (
    <div class="mp-board">
      {toolbar}
      <div class="mp-board-body">{content}</div>
    </div>
  );
}

function ProjectsError({ error, onRetry, board }: { error: unknown; onRetry: () => void; board?: boolean }) {
  const scope = error instanceof ApiError && (error.code === "gh_auth" || /scope/i.test(error.message));
  return (
    <EmptyState
      icon={SquareKanban}
      title={board ? tr("Board nicht geladen", "Board not loaded") : tr("Projekte nicht geladen", "Projects not loaded")}
      action={
        <Button icon={RefreshCw} onClick={onRetry}>
          {tr("Erneut versuchen", "Try again")}
        </Button>
      }
    >
      <p>{ghErrorMessage(error)}</p>
      {scope ? <p class="faint">{tr("Für Projekte braucht gh den Scope „project“: „gh auth refresh -s project“ auf dem Rechner ausführen.", 'Projects need the gh scope "project": run "gh auth refresh -s project" on the host.')}</p> : null}
    </EmptyState>
  );
}

function BoardColumn(props: {
  column: GHBoardColumn;
  narrowed: boolean;
  repo: GHRepo;
  users: GHUser[] | undefined;
  canMove: boolean;
  dragId: string | null;
  dropTarget: boolean;
  onDragState: (id: string | null) => void;
  onDropTarget: (on: boolean) => void;
  onDrop: (id: string) => void;
  onNew: () => void;
  onOpen: (item: GHProjectItem) => void;
  onMenu: (e: MouseEvent, item: GHProjectItem) => void;
}) {
  const { column, canMove } = props;
  const color = `#${statusHex(column.option?.color)}`;
  const dragFromHere = props.dragId !== null && column.items.some((i) => i.id === props.dragId);
  return (
    <section
      class={`mp-board-col ${props.dropTarget && !dragFromHere ? "is-target" : ""}`}
      style={{ "--col": color }}
      onDragOver={(e) => {
        if (!canMove || !e.dataTransfer?.types.includes(DRAG_TYPE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        if (!props.dropTarget) props.onDropTarget(true);
      }}
      onDragLeave={(e) => {
        const next = e.relatedTarget as Node | null;
        if (!next || !(e.currentTarget as HTMLElement).contains(next)) props.onDropTarget(false);
      }}
      onDrop={(e) => {
        const id = e.dataTransfer?.getData(DRAG_TYPE);
        if (!id) return;
        e.preventDefault();
        props.onDrop(id);
      }}
    >
      <header class="mp-board-col__head">
        <span class="mp-board-col__dot" />
        <span class="mp-board-col__title" title={column.option?.name ?? tr("Ohne Status", "No status")}>
          {column.option?.name ?? tr("Ohne Status", "No status")}
        </span>
        <span class="mp-board-col__count" title={tr("Karten in dieser Spalte", "Cards in this column")}>
          {props.narrowed && column.items.length !== column.total ? `${column.items.length}/${column.total}` : column.total}
        </span>
        <span class="mp-spacer" />
        <IconButton size="sm" icon={Plus} label={tr(`Neues Issue in „${column.option?.name ?? "Ohne Status"}“`, `New issue in "${column.option?.name ?? "No status"}"`)} onClick={props.onNew} />
      </header>
      <div class="mp-board-col__body">
        {column.items.length === 0 ? <div class="mp-board-col__empty">{props.narrowed ? tr("Keine Treffer", "No matches") : canMove ? tr("Leer – Karten hierher ziehen", "Empty – drop cards here") : tr("Leer", "Empty")}</div> : null}
        {column.items.map((item) => (
          <BoardCard
            key={item.id}
            item={item}
            repo={props.repo}
            users={props.users}
            draggable={canMove}
            dragging={props.dragId === item.id}
            onDragState={props.onDragState}
            onOpen={() => props.onOpen(item)}
            onMenu={(e) => props.onMenu(e, item)}
          />
        ))}
      </div>
    </section>
  );
}

function BoardCard({
  item,
  repo,
  users,
  draggable,
  dragging,
  onDragState,
  onOpen,
  onMenu,
}: {
  item: GHProjectItem;
  repo: GHRepo;
  users: GHUser[] | undefined;
  draggable: boolean;
  dragging: boolean;
  onDragState: (id: string | null) => void;
  onOpen: () => void;
  onMenu: (e: MouseEvent) => void;
}) {
  const c = item.content;
  const local = isLocalIssue(c, repo.full_name);
  const repoPrefix = c.repo && !local ? (c.repo.split("/").pop() ?? c.repo) : "";
  return (
    // A div, not a button: Firefox does not start drags on buttons.
    <div
      role="button"
      tabIndex={0}
      class={`mp-board-card ${dragging ? "is-dragging" : ""} is-${c.type.toLowerCase()}`}
      draggable={draggable}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      onDragStart={(e) => {
        if (!e.dataTransfer) return;
        e.dataTransfer.setData(DRAG_TYPE, item.id);
        if (c.url) e.dataTransfer.setData("text/uri-list", c.url);
        e.dataTransfer.setData("text/plain", c.url ?? c.title);
        e.dataTransfer.effectAllowed = "move";
        onDragState(item.id);
      }}
      onDragEnd={() => onDragState(null)}
      onClick={onOpen}
      onContextMenu={onMenu}
      title={local ? tr("Öffnen im Issues-Panel", "Open in the Issues panel") : c.url ? tr("Auf GitHub öffnen", "Open on GitHub") : c.title}
    >
      <div class="mp-board-card__title">
        <IssueStateIcon state={c.state} type={c.type} size={14} />
        <span>{c.title || tr("(ohne Titel)", "(untitled)")}</span>
      </div>
      {c.labels.length > 0 ? (
        <div class="mp-board-card__labels">
          {c.labels.map((l) => (
            <LabelPill key={l.name} label={l} />
          ))}
        </div>
      ) : null}
      <div class="mp-board-card__meta">
        {c.number !== undefined ? (
          <span class="num">
            {repoPrefix ? `${repoPrefix}` : ""}#{c.number}
          </span>
        ) : c.type === "DraftIssue" ? (
          <span>{tr("Entwurf", "Draft")}</span>
        ) : null}
        <span class="mp-spacer" />
        <AvatarStack logins={c.assignees} users={users} size={18} />
      </div>
    </div>
  );
}

function AddIssueDialog({
  repo,
  dir,
  project,
  columns,
  onAdd,
  close,
}: {
  repo: GHRepo;
  dir: string;
  project: GHProject;
  columns: GHBoardColumn[];
  onAdd: (issue: GHIssue, column: GHBoardColumn | null) => Promise<boolean>;
  close: (v: true | undefined) => void;
}) {
  const [query, setQuery] = useState("");
  const [state, setState] = useState<"open" | "all">("open");
  const [columnId, setColumnId] = useState<string>(columns.find((c) => c.option)?.id ?? columns[0]?.id ?? NO_STATUS_ID);
  const [busy, setBusy] = useState<number | null>(null);
  const [added, setAdded] = useState<Set<number>>(() => new Set());
  const q = useAsync((signal) => ghIssues(dir, { ...DEFAULT_FILTER, state, q: query.trim() }, signal, 200), [state, query.trim()]);
  const inProject = useMemo(() => new Set(project.items.map((i) => i.content.id)), [project]);
  const candidates = (q.data ?? []).filter((i) => !inProject.has(i.id));
  const column = columns.find((c) => c.id === columnId) ?? null;
  const add = async (issue: GHIssue): Promise<void> => {
    setBusy(issue.number);
    try {
      await onAdd(issue, column);
      setAdded(new Set([...added, issue.number]));
      toast(tr(`#${issue.number} ins Projekt übernommen.`, `#${issue.number} added to the project.`), "success");
    } catch (e) {
      toast(ghErrorMessage(e), "error");
    } finally {
      setBusy(null);
    }
  };
  return (
    <DialogFrame
      title={tr(`Issue zu „${project.title}“ hinzufügen`, `Add issue to "${project.title}"`)}
      icon={ListPlus}
      onClose={() => close(undefined)}
      footer={
        <Button variant="primary" onClick={() => close(true)}>
          {tr("Fertig", "Done")}
        </Button>
      }
    >
      <div class="mp-board-add">
        <div class="mp-board-add__bar">
          <Input icon={Search} value={query} onValue={setQuery} placeholder={tr(`Issues in ${repo.full_name} suchen`, `Search issues in ${repo.full_name}`)} autoFocus />
          <Select
            value={state}
            onValue={setState}
            label={tr("Status", "State")}
            options={[
              { value: "open", label: tr("Offen", "Open") },
              { value: "all", label: tr("Alle", "All") },
            ]}
          />
          {project.status_field ? (
            <Select value={columnId} onValue={setColumnId} label={tr("Spalte", "Column")} options={columns.map((c) => ({ value: c.id, label: tr(`→ ${c.option?.name ?? "Ohne Status"}`, `→ ${c.option?.name ?? "No status"}`) }))} />
          ) : null}
        </div>
        <div class="mp-board-add__list">
          {q.loading && !q.data ? (
            <div class="mp-board-center">
              <Spinner size={16} />
            </div>
          ) : null}
          {q.error ? <div class="mp-board-add__error">{ghErrorMessage(q.error)}</div> : null}
          {q.data && candidates.length === 0 ? <div class="faint mp-board-add__empty">{tr("Keine Issues außerhalb des Projekts gefunden.", "No issues outside the project found.")}</div> : null}
          {candidates.map((i) => (
            <div key={i.id} class="mp-board-add__row">
              <IssueStateIcon state={i.state} />
              <span class="num faint">#{i.number}</span>
              <span class="mp-board-add__title">{i.title}</span>
              <span class="mp-board-add__labels">
                {i.labels.slice(0, 3).map((l) => (
                  <LabelPill key={l.name} label={l} />
                ))}
              </span>
              {added.has(i.number) ? (
                <span class="mp-board-add__done">
                  <Check size={13} /> {tr("hinzugefügt", "added")}
                </span>
              ) : (
                <Button size="sm" icon={Plus} busy={busy === i.number} disabled={busy !== null} onClick={() => void add(i)}>
                  {tr("Hinzufügen", "Add")}
                </Button>
              )}
            </div>
          ))}
        </div>
      </div>
    </DialogFrame>
  );
}

definePanel<Params>({
  kind: "board",
  title: () => tr("Board", "Board"),
  icon: SquareKanban,
  component: BoardPanel,
  placement: "center",
  instanceId: (p) => p.path ?? "active",
  minimumWidth: 300,
  menu: { group: "github", order: 20, label: () => tr("Board", "Board"), description: () => tr("GitHub-Projekt als Kanban-Board: Spalten, Drag & Drop, neue Issues", "GitHub project as a Kanban board: columns, drag & drop, new issues") },
});
