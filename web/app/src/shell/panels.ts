// Panel registry. Every panel module calls `definePanel` at import time; panels/index.ts imports them all.
// The dock renders a panel by its `kind` with the stored `params`, so params must stay JSON-serialisable.

import type { ComponentType } from "preact";
import type { LucideIcon } from "lucide-preact";

/** Where a panel opens when it is not in the layout yet. */
export type Placement = "center" | "left" | "right" | "bottom";

export type MenuGroup = "work" | "insight" | "github" | "gateway";

export interface PanelContext<P> {
  /** Instance id in the layout (stable across reloads). */
  readonly id: string;
  readonly params: P;
  /** Tab is the visible one of its group (not hidden behind another tab). */
  readonly visible: boolean;
  /** Panel is the active panel of the active group (keyboard focus target). */
  readonly active: boolean;
  setTitle(title: string): void;
  /** Merges into the stored params (persisted with the layout) and re-renders. */
  updateParams(patch: Partial<P>): void;
  close(): void;
  /** Makes this panel the active one (selects its tab). */
  focus(): void;
}

export interface PanelProps<P> {
  ctx: PanelContext<P>;
}

export interface PanelDef<P = Record<string, unknown>> {
  kind: string;
  /** Tab title from the params (called on open; panels may update it later via `ctx.setTitle`). */
  title: (params: P) => string;
  icon: LucideIcon;
  component: ComponentType<PanelProps<P>>;
  /** Only one instance; opening it again focuses the existing one (params are merged). */
  singleton?: boolean;
  /** Instance id for multi-instance panels, e.g. `file:/path` so the same file opens once. */
  instanceId?: (params: P) => string;
  placement?: Placement;
  /** Entry in the "add panel" menu / command palette. */
  menu?: { group: MenuGroup; order: number; label: () => string; description?: () => string };
  /** Gateway feature (from `hello.features`) the panel needs; hidden in menus without it. */
  feature?: string;
  minimumWidth?: number;
  minimumHeight?: number;
  /** Initial size when opened as a new column/row. */
  initialWidth?: number;
  initialHeight?: number;
  /** Default params for menu-opened instances. */
  defaults?: () => P;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const registry = new Map<string, PanelDef<any>>();

export function definePanel<P>(def: PanelDef<P>): PanelDef<P> {
  registry.set(def.kind, def);
  return def;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function panelDef(kind: string): PanelDef<any> | undefined {
  return registry.get(kind);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function panelDefs(): PanelDef<any>[] {
  return [...registry.values()];
}
