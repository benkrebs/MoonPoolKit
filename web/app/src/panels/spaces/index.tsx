// Spaces (iOS HomeView, R4): every session → workspace → tab → pane as a tree or flat list, with agent status,
// token usage, last activity, sorting, status/text/"Neu" filters, live previews and herdr management.

import "./spaces.css";
import type { JSX } from "preact";
import {
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleDot,
  Copy,
  Ellipsis,
  FolderOpen,
  GitBranch,
  Layers,
  List,
  ListTree,
  Locate,
  MessageSquareWarning,
  MoonStar,
  Pencil,
  Plus,
  ScrollText,
  Search,
  Sparkles,
  SquareSplitHorizontal,
  SquareSplitVertical,
  SquareTerminal,
  X,
  Zap,
} from "lucide-preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { socket } from "../../api/socket.ts";
import type { PaneRef, WorkspaceInfo } from "../../api/types.ts";
import { fmtCompact, fmtCost, fmtRelative, tr } from "../../i18n.ts";
import { agentIcon, filterLabel, sortLabel, statusLabel, totalsText, totalsTitle } from "../../lib/spaces-labels.ts";
import {
  agentStatus,
  baseName,
  buildTabs,
  groupWorkspaces,
  lastActivity,
  matches,
  metricsFor,
  newCounts,
  newItems,
  paneFolder,
  paneOwnTitle,
  rowKey,
  SORT_MODES,
  sortTabs,
  STATUS_FILTERS,
  statusCounts,
  sumTotals,
  tabPaths,
  tabStatus,
  tabTitle,
  tildePath,
  type PaneRow,
  type SortMode,
  type StatusFilter,
  type TabGroup,
  type Totals,
  type WorkspaceGroup,
} from "../../lib/spaces-model.ts";
import { recentPanes, touchRecent } from "../../lib/spaces-recent.ts";
import { openAutark, openFeedback, openFolder, openGit, openIssues, openPane, selectPane } from "../../shell/actions.ts";
import { definePanel, type PanelProps } from "../../shell/panels.ts";
import { activePane, allPanes, connection, features, home, notices, paneKey, previews, sessions } from "../../state/store.ts";
import { AnsiLines, Button, EmptyState, IconButton, Input, Pill, Spinner, StatusDot, Toolbar } from "../../ui/controls.tsx";
import { useNow, useStoredState } from "../../ui/hooks.ts";
import { openMenu, toast, type MenuItem } from "../../ui/overlay.tsx";
import { newSpaceDialog } from "./NewSpaceDialog.tsx";
import { closePane, closeTab, closeWorkspace, focusInHerdr, renameTab, renameWorkspace, splitPane, startAgentDialog } from "./ops.tsx";

interface Params {
  /** Status filter (also set by the top bar's agent pills). */
  filter?: StatusFilter | null;
}

type Layout = "compact" | "enriched";

const PREVIEW_OWNER = "spaces";
const PREVIEW_LINES = 5;

const refOf = (row: PaneRow): PaneRef => ({ session: row.session, paneId: row.pane.pane_id });
const domId = (key: string): string => `mp-spaces-pane-${key.replace(/[^A-Za-z0-9_-]/g, "_")}`;

async function copyPath(path: string | null): Promise<void> {
  if (!path) return;
  try {
    await navigator.clipboard.writeText(path);
    toast(tr("Pfad kopiert.", "Path copied."), "success");
  } catch {
    toast(path, "info");
  }
}

function TotalsBadge({ totals, withCost = true }: { totals: Totals; withCost?: boolean }) {
  if (totals.count === 0) return null;
  return (
    <span class="mp-spaces-tokens num" title={totalsTitle(totals)}>
      <Zap size={11} />
      <span class="mp-spaces-tokens__total">{totalsText(totals, false)}</span>
      {withCost && totals.cost !== null ? <span class="mp-spaces-tokens__cost">· {fmtCost(totals.cost)}</span> : null}
    </span>
  );
}

function NewBadges({ paths }: { paths: Set<string> }) {
  const c = newCounts(notices.value, paths);
  const first = [...paths][0];
  return (
    <>
      {c.issues > 0 ? (
        <Pill tone="new" icon={CircleDot} title={tr(`${c.issues} neue Issues`, `${c.issues} new issues`)} onClick={() => openIssues(first)}>
          {c.issues}
        </Pill>
      ) : null}
      {c.feedback > 0 ? (
        <Pill tone="new" icon={MessageSquareWarning} title={tr(`${c.feedback} neues Beta-Feedback`, `${c.feedback} new beta feedback`)} onClick={() => openFeedback(first)}>
          {c.feedback}
        </Pill>
      ) : null}
    </>
  );
}

function Panel({ ctx }: PanelProps<Params>) {
  const all = allPanes.value as PaneRow[];
  const sessionList = sessions.value;
  const sessionOrder = sessionList.map((s) => s.name);
  const homeDir = home.value;
  const active = activePane.value;
  const activeKey = active ? paneKey(active) : null;
  const recent = recentPanes.value;
  const notes = notices.value;
  const feats = features.value;
  const now = useNow(30_000);

  const [search, setSearch] = useState("");
  const [newOnly, setNewOnly] = useState(false);
  const [sort, setSort] = useStoredState<SortMode>("spaces.sort", "herdr");
  const [grouped, setGrouped] = useStoredState<boolean>("spaces.grouped", true);
  const [layout, setLayout] = useStoredState<Layout>("spaces.layout", "compact");
  const [collapsed, setCollapsed] = useStoredState<string[]>("spaces.collapsed", []);
  const [visibleKeys, setVisibleKeys] = useState<string[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLDivElement>(null);
  const enriched = layout === "enriched";
  const rawFilter = ctx.params.filter;
  const status: StatusFilter | null = rawFilter && STATUS_FILTERS.includes(rawFilter) ? rawFilter : null;

  // ---- model ----------------------------------------------------------------------------------
  const counts = useMemo(() => statusCounts(all), [all]);
  const allTabs = useMemo(() => buildTabs(all, sessionOrder), [all, sessionOrder.join("|")]);
  const inboxAvailable = feats.has("inbox") || notes !== null;
  const newTotal = useMemo(() => {
    const paths = new Set<string>();
    for (const t of allTabs) for (const p of tabPaths(t, homeDir)) paths.add(p);
    return newItems(notes, paths);
  }, [allTabs, notes, homeDir]);

  const filtering = search.trim() !== "" || status !== null || newOnly;
  const sorted = useMemo(() => {
    const matching = search.trim() !== "" || status !== null ? all.filter((r) => matches(r, search, status)) : all;
    let tabs = buildTabs(matching, sessionOrder);
    if (newOnly) tabs = tabs.filter((t) => newItems(notes, tabPaths(t, homeDir)) > 0);
    return sortTabs(tabs, sort, metricsFor(tabs, sort, (k) => recent[k]));
  }, [all, search, status, newOnly, notes, sort, recent, homeDir, sessionOrder.join("|")]);
  const groups = useMemo(() => groupWorkspaces(sorted), [sorted]);
  const overall = useMemo(() => sumTotals(all), [all]);
  const collapsedSet = useMemo(() => new Set(collapsed), [collapsed]);

  /** Pane rows in display order (keyboard navigation, previews). */
  const order = useMemo(() => {
    const out: PaneRow[] = [];
    if (grouped) {
      for (const g of groups) if (filtering || !collapsedSet.has(g.id)) for (const t of g.tabs) out.push(...t.panes);
    } else for (const t of sorted) out.push(...t.panes);
    return out;
  }, [grouped, groups, sorted, collapsedSet, filtering]);
  const orderSig = order.map(rowKey).join(",");

  // ---- previews (only visible rows, only while enriched and shown) ---------------------------
  useEffect(() => {
    if (!enriched || !ctx.visible) {
      setVisibleKeys([]);
      return;
    }
    const root = listRef.current;
    if (!root) return;
    const seen = new Set<string>();
    let timer = 0;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const k = (e.target as HTMLElement).dataset.paneKey;
          if (!k) continue;
          if (e.isIntersecting) seen.add(k);
          else seen.delete(k);
        }
        clearTimeout(timer);
        timer = window.setTimeout(() => setVisibleKeys([...seen].sort()), 120);
      },
      { root, rootMargin: "160px 0px" },
    );
    for (const el of root.querySelectorAll<HTMLElement>("[data-pane-key]")) io.observe(el);
    return () => {
      io.disconnect();
      clearTimeout(timer);
    };
  }, [enriched, ctx.visible, orderSig]);

  const sentPreviews = useRef(new Map<string, string>());
  useEffect(() => {
    const bySession = new Map<string, string[]>();
    for (const k of visibleKeys) {
      const i = k.indexOf("|");
      const s = k.slice(0, i);
      bySession.set(s, [...(bySession.get(s) ?? []), k.slice(i + 1)]);
    }
    const sent = sentPreviews.current;
    for (const s of new Set([...sent.keys(), ...bySession.keys()])) {
      const ids = bySession.get(s) ?? [];
      const sig = ids.join(",");
      if ((sent.get(s) ?? "") === sig) continue;
      socket.setPreviews(PREVIEW_OWNER, s, ids, PREVIEW_LINES);
      if (ids.length) sent.set(s, sig);
      else sent.delete(s);
    }
  }, [visibleKeys.join(",")]);
  useEffect(
    () => () => {
      socket.clearPreviews(PREVIEW_OWNER);
      sentPreviews.current.clear();
    },
    [],
  );

  // ---- actions --------------------------------------------------------------------------------
  const setFilter = (s: StatusFilter): void => ctx.updateParams({ filter: status === s ? null : s });
  const resetFilters = (): void => {
    setSearch("");
    setNewOnly(false);
    ctx.updateParams({ filter: null });
  };
  const toggleCollapsed = (id: string, value?: boolean): void => {
    const isCollapsed = collapsedSet.has(id);
    const next = value ?? !isCollapsed;
    if (next === isCollapsed) return;
    setCollapsed(next ? [...collapsed, id] : collapsed.filter((c) => c !== id));
  };
  // All workspaces collapsed → expand all (tabs visible); otherwise collapse all.
  const allCollapsed = groups.length > 0 && groups.every((g) => collapsedSet.has(g.id));
  const toggleAll = (): void => {
    const ids = new Set(groups.map((g) => g.id));
    const others = collapsed.filter((c) => !ids.has(c));
    setCollapsed(allCollapsed ? others : [...others, ...ids]);
  };

  const open = (row: PaneRow): void => {
    touchRecent(rowKey(row));
    openPane(refOf(row));
  };

  const defaultSession = (): string | undefined => active?.session ?? sessionList.find((s) => s.default)?.name ?? sessionList.find((s) => s.status === "up")?.name ?? sessionOrder[0];

  const newWorkspace = (session = defaultSession()): void => {
    if (!session) {
      toast(tr("Keine Session verbunden.", "No session connected."), "error");
      return;
    }
    void newSpaceDialog(session, null);
  };
  const newTab = (session: string, ws: WorkspaceInfo | undefined): void => {
    if (ws) void newSpaceDialog(session, ws);
  };

  const workspaceOf = (row: PaneRow | undefined): { session: string; ws: WorkspaceInfo } | null => (row?.workspace ? { session: row.session, ws: row.workspace } : null);

  const newMenu = (anchor: HTMLElement): void => {
    const activeRow = all.find((r) => rowKey(r) === activeKey);
    const target = workspaceOf(activeRow);
    const up = sessionList.filter((s) => s.status === "up");
    const items: MenuItem[] =
      up.length > 1
        ? up.map((s) => ({ label: tr(`Neuer Workspace in „${s.name}“ …`, `New workspace in “${s.name}” …`), icon: Layers, onSelect: () => newWorkspace(s.name) }))
        : [{ label: tr("Neuer Workspace …", "New workspace …"), icon: Layers, onSelect: () => newWorkspace() }];
    items.push({
      label: target ? tr(`Neuer Tab in „${target.ws.label || target.ws.number || ""}“ …`, `New tab in “${target.ws.label || target.ws.number || ""}” …`) : tr("Neuer Tab (erst Pane wählen)", "New tab (pick a pane first)"),
      icon: Plus,
      separator: true,
      disabled: !target,
      onSelect: () => target && newTab(target.session, target.ws),
    });
    openMenu(anchor, items, { alignRight: true });
  };

  const paneMenu = (row: PaneRow, tab: TabGroup, anchor: HTMLElement | MouseEvent): void => {
    selectPane(refOf(row));
    const dir = paneFolder(row.pane);
    const c = newCounts(notes, new Set(dir ? [dir] : []));
    const items: MenuItem[] = [
      { label: tr("Terminal öffnen", "Open terminal"), icon: SquareTerminal, hint: "↵", onSelect: () => open(row) },
      { label: tr("Ordner öffnen", "Open folder"), icon: FolderOpen, disabled: !dir, onSelect: () => dir && openFolder(dir) },
      { label: tr("Git", "Git"), icon: GitBranch, disabled: !dir, onSelect: () => openGit(dir ?? undefined) },
      { label: tr("GitHub-Issues", "GitHub issues"), icon: CircleDot, hint: c.issues ? tr(`${c.issues} neu`, `${c.issues} new`) : undefined, disabled: !dir, onSelect: () => openIssues(dir ?? undefined) },
    ];
    if (feats.has("beta-feedback"))
      items.push({ label: tr("Beta-Feedback", "Beta feedback"), icon: MessageSquareWarning, hint: c.feedback ? tr(`${c.feedback} neu`, `${c.feedback} new`) : undefined, disabled: !dir, onSelect: () => openFeedback(dir ?? undefined) });
    if (feats.has("autark")) items.push({ label: tr("Autark-Modus", "Autark mode"), icon: MoonStar, disabled: !dir, onSelect: () => openAutark(dir ?? undefined) });
    items.push({ label: tr("Pfad kopieren", "Copy path"), icon: Copy, disabled: !dir, onSelect: () => void copyPath(dir) });
    if (!agentStatus(row.pane)) items.push({ label: tr("Agent starten …", "Start agent …"), icon: Sparkles, separator: true, onSelect: () => void startAgentDialog(row) });
    items.push(
      { label: tr("Rechts teilen", "Split right"), icon: SquareSplitHorizontal, separator: agentStatus(row.pane) !== null, onSelect: () => void splitPane(row, "right") },
      { label: tr("Unten teilen", "Split down"), icon: SquareSplitVertical, onSelect: () => void splitPane(row, "down") },
      { label: tr("In herdr fokussieren", "Focus in herdr"), icon: Locate, onSelect: () => void focusInHerdr(row) },
      { label: tr("Tab umbenennen …", "Rename tab …"), icon: Pencil, separator: true, onSelect: () => void renameTab(row.session, row.tab) },
      { label: tr("Workspace umbenennen …", "Rename workspace …"), icon: Pencil, onSelect: () => void renameWorkspace(row.session, row.workspace) },
      { label: tr("Neuer Tab im Workspace …", "New tab in workspace …"), icon: Plus, disabled: !row.workspace, onSelect: () => newTab(row.session, row.workspace) },
      { label: tr("Pane schließen", "Close pane"), icon: X, danger: true, separator: true, hint: tr("Entf", "Del"), onSelect: () => void closePane(row) },
      { label: tr("Tab schließen", "Close tab"), icon: X, danger: true, onSelect: () => void closeTab(tab) },
    );
    openMenu(anchor, items);
  };

  const tabMenu = (t: TabGroup, anchor: HTMLElement | MouseEvent): void => {
    const first = t.panes[0];
    openMenu(anchor, [
      { label: tr("Terminal öffnen", "Open terminal"), icon: SquareTerminal, disabled: !first, onSelect: () => first && open(first) },
      { label: tr("Tab umbenennen …", "Rename tab …"), icon: Pencil, onSelect: () => void renameTab(t.session, t.tab) },
      { label: tr("Neuer Tab im Workspace …", "New tab in workspace …"), icon: Plus, disabled: !t.workspace, onSelect: () => newTab(t.session, t.workspace) },
      { label: tr("Tab schließen", "Close tab"), icon: X, danger: true, separator: true, onSelect: () => void closeTab(t) },
    ]);
  };

  const workspaceMenu = (g: WorkspaceGroup, anchor: HTMLElement | MouseEvent): void => {
    const dir = g.tabs[0]?.panes[0] ? paneFolder(g.tabs[0].panes[0].pane) : null;
    openMenu(anchor, [
      { label: tr("Neuer Tab …", "New tab …"), icon: Plus, onSelect: () => newTab(g.session, g.workspace) },
      { label: tr("Workspace umbenennen …", "Rename workspace …"), icon: Pencil, onSelect: () => void renameWorkspace(g.session, g.workspace) },
      { label: tr("Ordner öffnen", "Open folder"), icon: FolderOpen, disabled: !dir, onSelect: () => dir && openFolder(dir) },
      { label: tr("Git", "Git"), icon: GitBranch, disabled: !dir, onSelect: () => openGit(dir ?? undefined) },
      { label: collapsedSet.has(g.id) ? tr("Aufklappen", "Expand") : tr("Zuklappen", "Collapse"), icon: collapsedSet.has(g.id) ? ChevronDown : ChevronRight, separator: true, onSelect: () => toggleCollapsed(g.id) },
      { label: tr("Workspace schließen", "Close workspace"), icon: X, danger: true, separator: true, onSelect: () => void closeWorkspace(g) },
    ]);
  };

  // ---- keyboard -------------------------------------------------------------------------------
  const tabOfRow = (row: PaneRow): TabGroup | undefined => sorted.find((t) => t.session === row.session && t.panes.includes(row));

  const onListKey = (e: KeyboardEvent): void => {
    if ((e.target as HTMLElement).closest("input, textarea, select")) return;
    const i = order.findIndex((r) => rowKey(r) === activeKey);
    const cur = order[i];
    const select = (row: PaneRow | undefined): void => {
      if (!row) return;
      selectPane(refOf(row));
      document.getElementById(domId(rowKey(row)))?.scrollIntoView({ block: "nearest" });
    };
    switch (e.key) {
      case "ArrowDown":
        select(order[i < 0 ? 0 : Math.min(order.length - 1, i + 1)]);
        break;
      case "ArrowUp":
        select(order[i < 0 ? 0 : Math.max(0, i - 1)]);
        break;
      case "Home":
        select(order[0]);
        break;
      case "End":
        select(order.at(-1));
        break;
      case "Enter":
        if (cur) open(cur);
        break;
      case "Delete":
      case "Backspace":
        if (cur) void closePane(cur);
        break;
      case "ArrowLeft":
      case "ArrowRight":
        if (!grouped || !cur) return;
        toggleCollapsed(`${cur.session}|${cur.pane.workspace_id}`, e.key === "ArrowLeft");
        break;
      case "ContextMenu": {
        const tab = cur && tabOfRow(cur);
        const el = cur && document.getElementById(domId(rowKey(cur)));
        if (cur && tab && el) paneMenu(cur, tab, el);
        break;
      }
      case "/":
        searchRef.current?.querySelector("input")?.focus();
        break;
      default:
        if (e.key === "F10" && e.shiftKey && cur) {
          const tab = tabOfRow(cur);
          const el = document.getElementById(domId(rowKey(cur)));
          if (tab && el) paneMenu(cur, tab, el);
          break;
        }
        return;
    }
    e.preventDefault();
  };

  // ---- rows -----------------------------------------------------------------------------------
  const paneRow = (row: PaneRow, tab: TabGroup, context: string | null): JSX.Element => {
    const key = rowKey(row);
    const st = agentStatus(row.pane);
    const dir = paneFolder(row.pane);
    const usage = row.stats?.usage ?? null;
    const totals = sumTotals([row]);
    const activity = row.stats?.last_activity ?? null;
    const Icon = agentIcon(row.pane.agent);
    const isActive = key === activeKey;
    const lines = enriched ? previews.value[key] : undefined;
    return (
      <div
        key={key}
        id={domId(key)}
        data-pane-key={key}
        role="option"
        aria-selected={isActive}
        class={`mp-spaces-pane is-${st ?? "shell"} ${isActive ? "is-active" : ""} ${row.pane.focused ? "is-focused" : ""}`}
        onClick={() => {
          selectPane(refOf(row));
          listRef.current?.focus({ preventScroll: true });
        }}
        onDblClick={() => open(row)}
        onContextMenu={(e) => paneMenu(row, tab, e)}
      >
        <div class="mp-spaces-pane__grid">
          <span class="mp-spaces-icon" title={row.pane.agent ? `${row.pane.agent} · ${statusLabel(st)}` : tr("Shell", "Shell")}>
            <Icon size={14} />
            {st ? <StatusDot status={st} /> : null}
          </span>
          <span class="mp-spaces-pane__main">
            <span class="mp-spaces-pane__title">
              <span class="truncate">{paneOwnTitle(row.pane)}</span>
              {st === "blocked" || st === "done" ? <span class={`mp-spaces-chip is-${st}`}>{statusLabel(st)}</span> : null}
            </span>
            <span class="mp-spaces-pane__sub">
              {context ? <span class="mp-spaces-pane__ctx truncate">{context}</span> : null}
              {row.pane.agent ? <span class={`mp-spaces-agentname is-${st}`}>{row.pane.agent}</span> : null}
              {st && st !== "blocked" && st !== "done" ? <span class="faint">{statusLabel(st)}</span> : null}
              <span class="mp-spaces-narrow truncate" title={dir ?? ""}>
                {baseName(dir)}
              </span>
              {usage?.context ? <span class="mp-spaces-narrow faint">{tr("Kontext", "ctx")} {fmtCompact(usage.context)}</span> : null}
              {activity ? <span class="mp-spaces-narrow faint">{fmtRelative(activity, now)}</span> : null}
            </span>
          </span>
          <span class="mp-spaces-col mp-spaces-col--folder truncate" title={dir ?? ""}>
            {tildePath(dir, homeDir)}
          </span>
          <span class="mp-spaces-col mp-spaces-col--num num" title={totalsTitle(totals)}>
            {usage ? fmtCompact(totals.total) : ""}
          </span>
          <span class="mp-spaces-col mp-spaces-col--num num">{usage?.cost !== null && usage?.cost !== undefined ? fmtCost(usage.cost) : ""}</span>
          <span class="mp-spaces-col mp-spaces-col--num num">{usage?.context ? fmtCompact(usage.context) : ""}</span>
          <span class="mp-spaces-col mp-spaces-col--time" title={activity ? new Date(activity).toLocaleString() : ""}>
            {activity ? fmtRelative(activity, now) : ""}
          </span>
          <span class="mp-spaces-narrow mp-spaces-pane__tokens">
            <TotalsBadge totals={totals} withCost={false} />
          </span>
          <IconButton
            size="sm"
            icon={Ellipsis}
            class="mp-spaces-more"
            label={tr("Aktionen", "Actions")}
            onClick={(e: MouseEvent) => {
              e.stopPropagation();
              paneMenu(row, tab, e.currentTarget as HTMLElement);
            }}
          />
        </div>
        {enriched ? (
          lines && lines.length > 0 ? (
            <AnsiLines lines={lines} class="mp-spaces-preview" />
          ) : (
            <div class="mp-spaces-preview is-empty faint">{feats.has("previews") ? tr("Warte auf Ausgabe …", "Waiting for output …") : tr("Vorschau nicht unterstützt", "Previews not supported")}</div>
          )
        ) : null}
      </div>
    );
  };

  const tabHeader = (t: TabGroup): JSX.Element => {
    const label = t.tab?.label?.trim();
    const number = t.tab?.number ?? "";
    const caption = label && label !== String(number) ? `Tab ${number} · ${label}` : `Tab ${number}`;
    const ts = tabStatus(t);
    return (
      <div key={`tab-${t.id}`} class="mp-spaces-tab" onContextMenu={(e) => tabMenu(t, e)}>
        {ts ? <StatusDot status={ts} /> : <span class="mp-spaces-tab__bullet" />}
        <span class="mp-spaces-tab__caption truncate">{caption}</span>
        {t.panes.length > 1 ? <span class="faint mp-spaces-tab__count">· {t.panes.length} Panes</span> : null}
        <NewBadges paths={tabPaths(t, homeDir)} />
        <TotalsBadge totals={sumTotals(t.panes)} />
        <IconButton
          size="sm"
          icon={Ellipsis}
          class="mp-spaces-more"
          label={tr("Tab-Aktionen", "Tab actions")}
          onClick={(e: MouseEvent) => {
            e.stopPropagation();
            tabMenu(t, e.currentTarget as HTMLElement);
          }}
        />
      </div>
    );
  };

  const workspaceHeader = (g: WorkspaceGroup): JSX.Element => {
    const rows = g.tabs.flatMap((t) => t.panes);
    const isCollapsed = !filtering && collapsedSet.has(g.id);
    const paths = new Set<string>();
    for (const t of g.tabs) for (const p of tabPaths(t, homeDir)) paths.add(p);
    const activity = lastActivity(rows);
    const st = g.tabs.map(tabStatus).filter((s): s is string => s !== null);
    const counts = statusCounts(rows);
    return (
      <div key={`ws-${g.id}`} class={`mp-spaces-ws ${isCollapsed ? "is-collapsed" : ""}`} onContextMenu={(e) => workspaceMenu(g, e)}>
        <button type="button" class="mp-spaces-ws__toggle" aria-expanded={!isCollapsed} onClick={() => toggleCollapsed(g.id)}>
          {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          <span class="mp-spaces-ws__label truncate">{g.workspace?.label || tr(`Workspace ${g.workspace?.number ?? ""}`, `Workspace ${g.workspace?.number ?? ""}`)}</span>
        </button>
        <span class="mp-spaces-ws__meta faint">
          {g.tabs.length} {g.tabs.length === 1 ? "Tab" : "Tabs"}
        </span>
        {isCollapsed && st.length > 0 ? (
          <span class="mp-spaces-ws__dots">
            {STATUS_FILTERS.filter((s) => counts[s] > 0).map((s) => (
              <span key={s} class="mp-spaces-ws__dot" title={`${counts[s]} ${statusLabel(s)}`}>
                <StatusDot status={s} pulse={false} />
                {counts[s]}
              </span>
            ))}
          </span>
        ) : null}
        <NewBadges paths={paths} />
        {activity ? <span class="mp-spaces-ws__time faint">{fmtRelative(activity, now)}</span> : null}
        <TotalsBadge totals={sumTotals(rows)} />
        <IconButton size="sm" icon={Plus} class="mp-spaces-more" label={tr("Neuer Tab", "New tab")} onClick={() => newTab(g.session, g.workspace)} />
        <IconButton
          size="sm"
          icon={Ellipsis}
          class="mp-spaces-more"
          label={tr("Workspace-Aktionen", "Workspace actions")}
          onClick={(e: MouseEvent) => {
            e.stopPropagation();
            workspaceMenu(g, e.currentTarget as HTMLElement);
          }}
        />
      </div>
    );
  };

  const sessionHeader = (name: string, rows: PaneRow[]): JSX.Element => {
    const s = sessionList.find((x) => x.name === name);
    const up = s?.status === "up";
    return (
      <div key={`session-${name}`} class="mp-spaces-session">
        <span class={`mp-spaces-session__state ${up ? "is-up" : ""}`} />
        <span class="mp-spaces-session__name">{name}</span>
        {!up ? <Pill tone={s?.status === "connecting" ? "info" : "danger"}>{s?.status === "connecting" ? tr("verbindet", "connecting") : tr("getrennt", "down")}</Pill> : null}
        <span class="mp-spacer" />
        <TotalsBadge totals={sumTotals(rows)} />
        <IconButton size="sm" icon={Plus} label={tr("Neuer Workspace", "New workspace")} disabled={!up} onClick={() => newWorkspace(name)} />
      </div>
    );
  };

  const body: JSX.Element[] = [];
  if (grouped) {
    // Sessions in order of their first (best) workspace, then workspaces → tabs → panes.
    const bySession = new Map<string, WorkspaceGroup[]>();
    for (const g of groups) bySession.set(g.session, [...(bySession.get(g.session) ?? []), g]);
    const showSessions = sessionList.length > 1 || sessionList.some((s) => s.status !== "up");
    const names = [...bySession.keys()];
    if (showSessions && !filtering) for (const s of sessionOrder) if (!names.includes(s)) names.push(s);
    for (const name of names) {
      const wsGroups = bySession.get(name) ?? [];
      if (showSessions) body.push(sessionHeader(name, wsGroups.flatMap((g) => g.tabs.flatMap((t) => t.panes))));
      for (const g of wsGroups) {
        body.push(workspaceHeader(g));
        if (!filtering && collapsedSet.has(g.id)) continue;
        const items: JSX.Element[] = [];
        for (const t of g.tabs) {
          items.push(tabHeader(t));
          for (const r of t.panes) items.push(paneRow(r, t, null));
        }
        body.push(
          <div key={`wsbody-${g.id}`} class="mp-spaces-ws__body">
            {items}
          </div>,
        );
      }
    }
  } else {
    const multi = sessionList.length > 1;
    for (const t of sorted) {
      const ctxLabel = `${multi ? `${t.session} › ` : ""}${t.workspace?.label || `WS ${t.workspace?.number ?? ""}`} › ${tabTitle(t) !== paneOwnTitle(t.panes[0]!.pane) ? tabTitle(t) : `Tab ${t.tab?.number ?? ""}`}`;
      for (const r of t.panes) body.push(paneRow(r, t, ctxLabel));
    }
  }

  // ---- render ---------------------------------------------------------------------------------
  const toolbar = (
    <div class="mp-spaces-head">
      <Toolbar class="mp-spaces-toolbar">
        <div ref={searchRef} class="grow mp-spaces-search">
          <Input
            icon={Search}
            value={search}
            placeholder={tr("Suchen: Titel, Agent, Ordner …", "Search: title, agent, folder …")}
            onValue={setSearch}
            onKeyDown={(e: KeyboardEvent) => {
              if (e.key === "Escape") setSearch("");
              if (e.key === "ArrowDown" || e.key === "Enter") {
                e.preventDefault();
                const first = order[0];
                if (first && e.key === "Enter") open(first);
                else if (first) selectPane(refOf(first));
                listRef.current?.focus();
              }
            }}
          />
        </div>
        <IconButton
          icon={ArrowUpDown}
          label={`${tr("Sortierung", "Sort")}: ${sortLabel(sort)}`}
          active={sort !== "herdr"}
          onClick={(e: MouseEvent) =>
            openMenu(
              e.currentTarget as HTMLElement,
              SORT_MODES.map((m) => ({ label: sortLabel(m), checked: m === sort, onSelect: () => setSort(m) })),
              { alignRight: true },
            )
          }
        />
        <IconButton icon={grouped ? ListTree : List} label={grouped ? tr("Nach Workspace gruppiert", "Grouped by workspace") : tr("Flache Liste", "Flat list")} active={grouped} onClick={() => setGrouped(!grouped)} />
        {grouped && groups.length > 0 ? (
          <IconButton
            icon={allCollapsed ? ChevronsUpDown : ChevronsDownUp}
            label={allCollapsed ? tr("Alle aufklappen (Tabs zeigen)", "Expand all (show tabs)") : tr("Alle zuklappen", "Collapse all")}
            disabled={filtering}
            onClick={toggleAll}
          />
        ) : null}
        <IconButton icon={ScrollText} label={enriched ? tr("Angereichert (Live-Vorschau)", "Enriched (live preview)") : tr("Kompakt", "Compact")} active={enriched} onClick={() => setLayout(enriched ? "compact" : "enriched")} />
        <IconButton icon={Plus} variant="primary" label={tr("Neu …", "New …")} onClick={(e: MouseEvent) => newMenu(e.currentTarget as HTMLElement)} />
      </Toolbar>
      <div class="mp-spaces-filters">
        {STATUS_FILTERS.map((s) => (
          <button key={s} type="button" class={`mp-spaces-filter is-${s} ${status === s ? "is-on" : ""}`} aria-pressed={status === s} title={filterLabel(s)} onClick={() => setFilter(s)}>
            <StatusDot status={s} pulse={false} />
            <span class="mp-spaces-filter__label">{filterLabel(s)}</span>
            <span class="num">{counts[s]}</span>
          </button>
        ))}
        {inboxAvailable ? (
          <button type="button" class={`mp-spaces-filter is-new ${newOnly ? "is-on" : ""}`} aria-pressed={newOnly} title={tr("Tabs mit neuen Issues / neuem Beta-Feedback", "Tabs with new issues / beta feedback")} onClick={() => setNewOnly(!newOnly)}>
            <span class="mp-spaces-filter__label">{tr("Neu", "New")}</span>
            <span class="num">{newTotal}</span>
          </button>
        ) : null}
        <span class="mp-spacer" />
        <TotalsBadge totals={overall} />
      </div>
    </div>
  );

  let content: JSX.Element;
  if (sessionList.length === 0) {
    content =
      connection.value !== "open" ? (
        <EmptyState icon={Layers} title={tr("Verbinde …", "Connecting …")}>
          <Spinner />
        </EmptyState>
      ) : (
        <EmptyState icon={Layers} title={tr("Keine Sessions", "No sessions")}>
          {tr("Das Gateway meldet keine herdr-Session.", "The gateway reports no herdr session.")}
        </EmptyState>
      );
  } else if (all.length === 0 && !filtering) {
    content = (
      <>
        {grouped ? <div class="mp-spaces-list">{body}</div> : null}
        <EmptyState
          icon={Layers}
          title={tr("Keine Workspaces", "No workspaces")}
          action={
            <Button variant="primary" icon={Plus} onClick={() => newWorkspace()}>
              {tr("Neuer Workspace", "New workspace")}
            </Button>
          }
        />
      </>
    );
  } else if (sorted.length === 0) {
    content = (
      <EmptyState
        icon={Search}
        title={newOnly && !search && !status ? tr("Nichts Neues", "Nothing new") : tr("Keine Treffer", "No matches")}
        action={
          <Button variant="ghost" icon={X} onClick={resetFilters}>
            {tr("Filter zurücksetzen", "Reset filters")}
          </Button>
        }
      >
        {newOnly && !search && !status ? tr("Keine neuen Issues oder Beta-Feedback hinter den Tabs.", "No new issues or beta feedback behind the tabs.") : null}
      </EmptyState>
    );
  } else {
    content = (
      <div class={`mp-spaces-list ${grouped ? "is-tree" : "is-flat"}`}>
        <div class="mp-spaces-colhead" aria-hidden="true">
          <span />
          <span>{tr("Pane", "Pane")}</span>
          <span>{tr("Ordner", "Folder")}</span>
          <span class="num">Tokens</span>
          <span class="num">{tr("Kosten", "Cost")}</span>
          <span class="num">{tr("Kontext", "Context")}</span>
          <span>{tr("Aktivität", "Activity")}</span>
          <span />
        </div>
        {body}
      </div>
    );
  }

  return (
    <div class={`mp-spaces ${enriched ? "is-enriched" : ""}`}>
      {toolbar}
      <div ref={listRef} class="mp-spaces-body" tabIndex={0} role="listbox" aria-label={tr("Panes", "Panes")} onKeyDown={onListKey}>
        {content}
      </div>
    </div>
  );
}

definePanel<Params>({
  kind: "spaces",
  title: () => tr("Spaces", "Spaces"),
  icon: Layers,
  component: Panel,
  placement: "left",
  singleton: true,
  minimumWidth: 260,
  initialWidth: 380,
  menu: {
    group: "work",
    order: 10,
    label: () => tr("Spaces", "Spaces"),
    description: () => tr("Alle Workspaces, Tabs und Panes mit Agent-Status", "All workspaces, tabs and panes with agent status"),
  },
});
