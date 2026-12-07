// Helpers shared by the Git, Issues and Board panels: folder resolution for `DirParams` (an explicit `path` pins
// the folder, otherwise the panel follows the active pane's folder), the folder button, element width and a
// resizable split.

import type { JSX } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Crosshair, Folder, FolderOpen, Pin, SquarePen } from "lucide-preact";
import type { DirParams } from "../../shell/actions.ts";
import { openFolder } from "../../shell/actions.ts";
import type { PanelContext } from "../../shell/panels.ts";
import { activeDir, home } from "../../state/store.ts";
import { tr } from "../../i18n.ts";
import { useStoredState } from "../../ui/hooks.ts";
import { openMenu, promptDialog } from "../../ui/overlay.tsx";
import "./shared.css";

export interface PanelDir {
  /** Folder in use (explicit path or the active folder), null when none is known yet. */
  dir: string | null;
  /** True while the panel follows `activeDir`. */
  following: boolean;
  setFollow(follow: boolean): void;
  setPath(path: string): void;
}

export function usePanelDir<P extends DirParams>(ctx: PanelContext<P>): PanelDir {
  const explicit = ctx.params.path || null;
  const dir = explicit ?? activeDir.value;
  return {
    dir,
    following: !explicit,
    setFollow: (follow) => ctx.updateParams({ path: follow ? undefined : (dir ?? undefined) } as Partial<P>),
    setPath: (path) => ctx.updateParams({ path } as Partial<P>),
  };
}

/** `/Users/me/dev/x` → `~/dev/x`. */
export function tildePath(path: string): string {
  const h = home.value;
  return h && h !== "~" && (path === h || path.startsWith(`${h}/`)) ? `~${path.slice(h.length)}` : path;
}

export function baseName(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.split("/").pop() || trimmed || "/";
}

/** Toolbar button: folder (or repo) name; menu to follow the active folder, pin, pick another or open it. */
export function DirButton({ pd, label }: { pd: PanelDir; label?: string }) {
  const name = label ?? (pd.dir ? baseName(pd.dir) : tr("Kein Ordner", "No folder"));
  const title = `${pd.dir ? tildePath(pd.dir) : tr("Kein Ordner ausgewählt", "No folder selected")}\n${pd.following ? tr("Folgt dem aktiven Bereich", "Follows the active pane") : tr("Festgehalten", "Pinned")}`;
  const choose = async (): Promise<void> => {
    const value = await promptDialog({
      title: tr("Ordner wählen", "Choose folder"),
      message: tr("Pfad eines Ordners im Repository (~ erlaubt).", "Path of a folder inside the repository (~ allowed)."),
      initial: pd.dir ?? "",
      placeholder: "~/dev/project",
      confirm: tr("Öffnen", "Open"),
    });
    const path = value?.trim();
    if (path) pd.setPath(path);
  };
  return (
    <button
      type="button"
      class={`mp-issues-dir ${pd.following ? "is-following" : "is-pinned"}`}
      title={title}
      onClick={(e) =>
        openMenu(e.currentTarget as HTMLElement, [
          { label: tr("Aktivem Bereich folgen", "Follow active pane"), icon: Crosshair, checked: pd.following, onSelect: () => pd.setFollow(true) },
          { label: tr("Ordner festhalten", "Pin this folder"), icon: Pin, checked: !pd.following, disabled: !pd.dir, onSelect: () => pd.setFollow(false) },
          { label: tr("Anderen Ordner wählen…", "Choose another folder…"), icon: SquarePen, onSelect: () => void choose() },
          { label: tr("Im Dateibrowser öffnen", "Open in file browser"), icon: FolderOpen, disabled: !pd.dir, separator: true, onSelect: () => pd.dir && openFolder(pd.dir) },
        ])
      }
    >
      {pd.following ? <Crosshair size={13} class="mp-issues-dir__mode" /> : <Pin size={13} class="mp-issues-dir__mode" />}
      <Folder size={14} />
      <span class="mp-issues-dir__name">{name}</span>
    </button>
  );
}

/** Width of an element (ResizeObserver); 0 until measured. */
export function useElementWidth<T extends HTMLElement>(): [{ current: T | null }, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.getBoundingClientRect().width);
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w !== undefined) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

/**
 * Width of the first pane of a horizontal split, persisted under `key`, plus the drag handle. The width is clamped
 * to [min, container − minRest].
 */
export function useSplit(key: string, initial: number, min: number, container: number, minRest = 280): { width: number; handle: JSX.Element } {
  const [stored, setStored] = useStoredState<number>(`split.${key}`, initial);
  const [drag, setDrag] = useState<number | null>(null);
  const max = Math.max(min, container - minRest);
  const width = Math.round(Math.max(min, Math.min(drag ?? stored, max)));
  const onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = width;
    let current = startW;
    const move = (ev: PointerEvent): void => {
      current = Math.max(min, Math.min(startW + ev.clientX - startX, max));
      setDrag(current);
    };
    const up = (): void => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      setDrag(null);
      setStored(Math.round(current));
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const handle = (
    <div
      class={`mp-issues-split ${drag !== null ? "is-dragging" : ""}`}
      role="separator"
      aria-orientation="vertical"
      title={tr("Ziehen zum Ändern der Breite, Doppelklick zum Zurücksetzen", "Drag to resize, double-click to reset")}
      onPointerDown={onPointerDown}
      onDblClick={() => setStored(initial)}
    />
  );
  return { width, handle };
}
