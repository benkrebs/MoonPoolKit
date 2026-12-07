// Dockview integration: renders registered Preact panels into dockview groups, custom tabs and group header actions,
// layout persistence (localStorage + per-user copy on the web service) and the open/focus logic panels use through
// shell/actions.ts.

import { signal } from "@preact/signals";
import { render, type ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import {
  createDockview,
  themeAbyssSpaced,
  type DockviewApi,
  type DockviewGroupPanel,
  type DockviewPanelApi,
  type GroupPanelPartInitParameters,
  type IContentRenderer,
  type IDockviewPanel,
  type IHeaderActionsRenderer,
  type ITabRenderer,
  type IWatermarkRenderer,
  type PanelUpdateEvent,
  type TabPartInitParameters,
} from "dockview-core";
import { AppWindow, LayoutGrid, Maximize2, Minimize2, PictureInPicture2, Plus, X } from "lucide-preact";
import { get, put } from "../api/http.ts";
import { tr } from "../i18n.ts";
import { openMenu, type MenuItem } from "../ui/overlay.tsx";
import { panelDef, panelDefs, type PanelContext, type PanelDef, type Placement } from "./panels.ts";

const LAYOUT_KEY = "moonpool.web.layout.v1";
const LAYOUT_VERSION = 1;

let api: DockviewApi | null = null;
/** Bumped on every layout change (panels added/removed/moved) so menus can re-read the open panels. */
export const layoutTick = signal(0);

export function dockApi(): DockviewApi | null {
  return api;
}

// ---- panel content --------------------------------------------------------------------------

type Params = Record<string, unknown>;

function PanelHost({ def, renderer }: { def: PanelDef<Params>; renderer: PanelRenderer }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    renderer.rerender = () => setTick((t) => t + 1);
    return () => {
      renderer.rerender = null;
    };
  }, [renderer]);
  const Component = def.component;
  return <Component ctx={renderer.context()} />;
}

class PanelRenderer implements IContentRenderer {
  readonly element = document.createElement("div");
  rerender: (() => void) | null = null;
  private params: Params = {};
  private panelApi: DockviewPanelApi | null = null;
  private readonly disposers: (() => void)[] = [];
  private readonly kind: string;

  constructor(kind: string) {
    this.kind = kind;
    this.element.className = "mp-dock-panel";
  }

  init(parameters: GroupPanelPartInitParameters): void {
    this.params = (parameters.params ?? {}) as Params;
    this.panelApi = parameters.api;
    const a = parameters.api;
    for (const event of [a.onDidVisibilityChange, a.onDidActiveChange, a.onDidActiveGroupChange]) {
      const d = event(() => this.rerender?.());
      this.disposers.push(() => d.dispose());
    }
    const def = panelDef(this.kind);
    render(def ? <PanelHost def={def} renderer={this} /> : <UnknownPanel kind={this.kind} />, this.element);
  }

  update(event: PanelUpdateEvent): void {
    this.params = { ...this.params, ...(event.params as Params) };
    this.rerender?.();
  }

  context(): PanelContext<Params> {
    const a = this.panelApi!;
    return {
      id: a.id,
      params: this.params,
      visible: a.isVisible,
      active: a.isActive && a.isGroupActive,
      setTitle: (title) => {
        if (a.title !== title) a.setTitle(title);
      },
      updateParams: (patch) => {
        a.updateParameters({ ...this.params, ...patch });
      },
      close: () => a.close(),
      focus: () => a.setActive(),
    };
  }

  dispose(): void {
    for (const d of this.disposers) d();
    render(null, this.element);
  }
}

function UnknownPanel({ kind }: { kind: string }) {
  return (
    <div class="mp-empty">
      <div class="mp-empty__title">{tr("Panel nicht verfügbar", "Panel not available")}</div>
      <div class="mp-empty__text">{kind}</div>
    </div>
  );
}

// ---- tabs -----------------------------------------------------------------------------------

function TabView({ kind, panelApi, initialTitle }: { kind: string; panelApi: DockviewPanelApi; initialTitle: string }) {
  const [title, setTitle] = useState(panelApi.title ?? initialTitle);
  useEffect(() => {
    const d = panelApi.onDidTitleChange((e) => setTitle(e.title));
    return () => d.dispose();
  }, [panelApi]);
  const def = panelDef(kind);
  const Icon = def?.icon ?? AppWindow;
  return (
    <div
      class="mp-tab"
      title={title}
      onMouseDown={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          panelApi.close();
        }
      }}
    >
      <Icon size={13} class="mp-tab__icon" />
      <span class="mp-tab__title">{title}</span>
      <button
        type="button"
        class="mp-tab__close"
        aria-label={tr("Schließen", "Close")}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          panelApi.close();
        }}
      >
        <X size={12} />
      </button>
    </div>
  );
}

class TabRenderer implements ITabRenderer {
  readonly element = document.createElement("div");
  private readonly kind: string;

  constructor(kind: string) {
    this.kind = kind;
    this.element.className = "mp-tab-host";
  }

  init(parameters: TabPartInitParameters): void {
    render(<TabView kind={this.kind} panelApi={parameters.api} initialTitle={parameters.title} />, this.element);
  }

  dispose(): void {
    render(null, this.element);
  }
}

// ---- group header actions --------------------------------------------------------------------

function GroupActions({ group }: { group: DockviewGroupPanel }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const ds = [group.api.onDidLocationChange(() => setTick((t) => t + 1)), api?.onDidMaximizedGroupChange?.(() => setTick((t) => t + 1))];
    return () => ds.forEach((d) => d?.dispose());
  }, [group]);
  const maximized = group.api.isMaximized();
  const floating = group.api.location.type === "floating";
  return (
    <div class="mp-group-actions">
      <button type="button" class="mp-group-action" title={tr("Panel hinzufügen", "Add panel")} onClick={(e) => openMenu(e.currentTarget as HTMLElement, addPanelMenu(group), { alignRight: true })}>
        <Plus size={14} />
      </button>
      {!floating ? (
        <button type="button" class="mp-group-action" title={maximized ? tr("Wiederherstellen", "Restore") : tr("Maximieren", "Maximize")} onClick={() => (maximized ? group.api.exitMaximized() : group.api.maximize())}>
          {maximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
        </button>
      ) : null}
      <button
        type="button"
        class="mp-group-action"
        title={floating ? tr("Andocken", "Dock") : tr("Schwebend", "Float")}
        onClick={() => {
          if (!api) return;
          if (floating) {
            const panel = group.activePanel;
            if (panel) panel.api.moveTo({ group: largestDockedGroup() ?? undefined, position: largestDockedGroup() ? "center" : "right" });
          } else {
            const panel = group.activePanel;
            if (panel) api.addFloatingGroup(panel, { width: 640, height: 480, x: 120, y: 80 });
          }
        }}
      >
        {floating ? <LayoutGrid size={13} /> : <PictureInPicture2 size={13} />}
      </button>
    </div>
  );
}

class HeaderActions implements IHeaderActionsRenderer {
  readonly element = document.createElement("div");
  private readonly group: DockviewGroupPanel;

  constructor(group: DockviewGroupPanel) {
    this.group = group;
  }

  init(): void {
    render(<GroupActions group={this.group} />, this.element);
  }

  dispose(): void {
    render(null, this.element);
  }
}

// ---- watermark (empty layout) -----------------------------------------------------------------

let watermarkContent: () => ComponentChildren = () => null;

/** The workbench supplies the empty-state content (logo, shortcuts). */
export function setWatermark(fn: () => ComponentChildren): void {
  watermarkContent = fn;
}

class Watermark implements IWatermarkRenderer {
  readonly element = document.createElement("div");

  init(): void {
    this.element.className = "mp-watermark";
    render(<>{watermarkContent()}</>, this.element);
  }

  dispose(): void {
    render(null, this.element);
  }
}

// ---- open / place panels --------------------------------------------------------------------

function largestDockedGroup(): DockviewGroupPanel | null {
  if (!api) return null;
  let best: DockviewGroupPanel | null = null;
  let area = -1;
  for (const g of api.groups) {
    if (g.api.location.type !== "grid") continue;
    const a = g.width * g.height;
    if (a > area) {
      area = a;
      best = g;
    }
  }
  return best;
}

function placementOf(panel: IDockviewPanel): Placement {
  return panelDef(panel.api.component)?.placement ?? "center";
}

/** Group to put a new panel with this placement into (a group already holding such panels). */
function groupFor(placement: Placement): DockviewGroupPanel | null {
  if (!api) return null;
  const active = api.activeGroup;
  if (active && active.api.location.type === "grid" && active.panels.some((p) => placementOf(p) === placement)) return active;
  for (const g of api.groups) {
    if (g.api.location.type !== "grid") continue;
    if (g.panels.some((p) => placementOf(p) === placement)) return g;
  }
  return null;
}

export interface OpenOptions {
  /** Always add a new instance (multi-instance panels only). */
  newInstance?: boolean;
  /** Don't activate the panel (open in the background). */
  inactive?: boolean;
  /** Put it into this group (tab) instead of the placement default. */
  group?: DockviewGroupPanel;
  /** Explicit title instead of `def.title(params)`. */
  title?: string;
}

/** Opens (or focuses) a panel; returns its id, or null when the kind is unknown or the dock is not ready. */
export function openPanel<P extends object>(kind: string, params?: Partial<P>, opts: OpenOptions = {}): string | null {
  const def = panelDef(kind) as PanelDef<P> | undefined;
  if (!api || !def) return null;
  const full = { ...(def.defaults?.() ?? {}), ...(params ?? {}) } as P;
  const id = def.singleton ? kind : def.instanceId && !opts.newInstance ? `${kind}:${def.instanceId(full)}` : `${kind}:${crypto.randomUUID().slice(0, 8)}`;
  const existing = api.getPanel(id);
  if (existing) {
    if (params && Object.keys(params).length > 0) existing.api.updateParameters({ ...(existing.params ?? {}), ...params });
    if (!opts.inactive) {
      existing.api.setActive();
      existing.group.api.setActive?.();
    }
    return id;
  }
  const placement = def.placement ?? "center";
  const target = opts.group ?? groupFor(placement) ?? (placement === "center" ? largestDockedGroup() : null);
  const base = {
    id,
    component: kind,
    tabComponent: kind,
    title: opts.title ?? def.title(full),
    params: full as unknown as Params,
    inactive: opts.inactive,
    minimumWidth: def.minimumWidth,
    minimumHeight: def.minimumHeight,
  };
  if (target) {
    api.addPanel({ ...base, position: { referenceGroup: target } });
  } else {
    const direction = placement === "center" ? "right" : placement === "bottom" ? "below" : placement;
    api.addPanel({
      ...base,
      position: { direction },
      initialWidth: placement === "left" || placement === "right" ? (def.initialWidth ?? 340) : undefined,
      initialHeight: placement === "bottom" ? (def.initialHeight ?? 280) : undefined,
    });
  }
  return id;
}

export function closePanel(id: string): void {
  api?.getPanel(id)?.api.close();
}

export function isOpen(id: string): boolean {
  return !!api?.getPanel(id);
}

/** Panels currently in the layout (for menus/command palette). */
export function openPanels(): IDockviewPanel[] {
  return api?.panels ?? [];
}

export function addPanelMenu(group?: DockviewGroupPanel): MenuItem[] {
  const groups: { id: string; label: string }[] = [
    { id: "work", label: tr("Arbeiten", "Work") },
    { id: "insight", label: tr("Überblick", "Insight") },
    { id: "github", label: "GitHub" },
    { id: "gateway", label: "Gateway" },
  ];
  const items: MenuItem[] = [];
  for (const g of groups) {
    const defs = panelDefs()
      .filter((d) => d.menu?.group === g.id)
      .sort((a, b) => (a.menu?.order ?? 0) - (b.menu?.order ?? 0));
    defs.forEach((d, i) => {
      items.push({
        label: d.menu!.label(),
        icon: d.icon,
        separator: i === 0,
        hint: d.singleton && isOpen(d.kind) ? "●" : undefined,
        onSelect: () => openPanel(d.kind, undefined, { group, newInstance: !d.singleton }),
      });
    });
  }
  return items;
}

// ---- layout persistence ---------------------------------------------------------------------

interface StoredLayout {
  version: number;
  saved_at: number;
  layout: unknown;
}

let saveTimer: number | undefined;
let remoteTimer: number | undefined;
let restoring = false;

function scheduleSave(): void {
  if (!api || restoring) return;
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    if (!api) return;
    const stored: StoredLayout = { version: LAYOUT_VERSION, saved_at: Date.now(), layout: api.toJSON() };
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(stored));
    } catch {
      // storage full
    }
    window.clearTimeout(remoteTimer);
    remoteTimer = window.setTimeout(() => {
      void put("/app-api/layout", { layout: stored }).catch(() => {});
    }, 2_500);
  }, 600);
}

function localLayout(): StoredLayout | null {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY);
    return raw ? (JSON.parse(raw) as StoredLayout) : null;
  } catch {
    return null;
  }
}

async function remoteLayout(): Promise<StoredLayout | null> {
  try {
    const res = await get<{ layout: StoredLayout | null }>("/app-api/layout");
    return res.layout && typeof res.layout === "object" && res.layout.version === LAYOUT_VERSION ? res.layout : null;
  } catch {
    return null;
  }
}

/** Restores the newest saved layout (browser or server copy); false when none could be applied. */
async function restoreLayout(): Promise<boolean> {
  if (!api) return false;
  const local = localLayout();
  const remote = await remoteLayout();
  const candidates = [local, remote].filter((l): l is StoredLayout => !!l && l.version === LAYOUT_VERSION).sort((a, b) => b.saved_at - a.saved_at);
  for (const c of candidates) {
    try {
      restoring = true;
      api.fromJSON(c.layout as Parameters<DockviewApi["fromJSON"]>[0]);
      return true;
    } catch (e) {
      console.warn("moonpool: layout restore failed", e);
      api.clear();
    } finally {
      restoring = false;
    }
  }
  return false;
}

let defaultLayout: () => void = () => {};

export function setDefaultLayout(fn: () => void): void {
  defaultLayout = fn;
}

export function resetLayout(): void {
  if (!api) return;
  api.clear();
  defaultLayout();
  scheduleSave();
}

/** Creates the dock in `element` and restores the saved layout (or builds the default one). */
export async function mountDock(element: HTMLElement): Promise<DockviewApi> {
  api = createDockview(element, {
    theme: { ...themeAbyssSpaced, name: "moonpool", className: `${themeAbyssSpaced.className} mp-dock-theme`, gap: 6 },
    createComponent: (options) => new PanelRenderer(options.name),
    createTabComponent: (options) => new TabRenderer(options.name),
    createRightHeaderActionComponent: (group) => new HeaderActions(group),
    createWatermarkComponent: () => new Watermark(),
    floatingGroupBounds: "boundedWithinViewport",
    dndEdges: { size: { value: 18, type: "pixels" }, activationSize: { value: 8, type: "percentage" } },
  });
  for (const event of [api.onDidLayoutChange, api.onDidAddPanel, api.onDidRemovePanel]) {
    event(() => {
      layoutTick.value++;
      scheduleSave();
    });
  }
  const restored = await restoreLayout();
  if (!restored) defaultLayout();
  layoutTick.value++;
  return api;
}
