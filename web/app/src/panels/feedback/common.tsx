// Helpers shared by the feedback, inbox and autark panels (same owner): folder bar, width hook, image lightbox.

import { ChevronLeft, ChevronRight, Download, ExternalLink, FolderOpen, Image as ImageIcon, LocateFixed, Pin } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { ApiError } from "../../api/http.ts";
import { tr } from "../../i18n.ts";
import type { PanelContext } from "../../shell/panels.ts";
import { activeDir, home } from "../../state/store.ts";
import { IconButton } from "../../ui/controls.tsx";
import { DialogFrame, openDialog, promptDialog } from "../../ui/overlay.tsx";
import "./common.css";

export interface DirLike {
  path?: string;
}

/** Folder a `DirParams` panel works on: its own path, else the active folder. */
export function useDir<P extends DirLike>(ctx: PanelContext<P>): { dir: string | null; following: boolean } {
  const own = ctx.params.path;
  return { dir: own || activeDir.value || null, following: !own };
}

export function baseName(p: string): string {
  return p.replace(/\/+$/, "").split("/").pop() || p;
}

/** "~/dev/MoonPool" for paths under the gateway home. */
export function tildePath(p: string): string {
  const h = home.value;
  if (h && h !== "~" && (p === h || p.startsWith(`${h}/`))) return `~${p.slice(h.length)}`;
  return p;
}

/** Folder chip + follow/pin toggle + manual folder entry for the toolbar. */
export function DirBar<P extends DirLike>({ ctx, dir, following, label }: { ctx: PanelContext<P>; dir: string | null; following: boolean; label?: string }) {
  const choose = async (): Promise<void> => {
    const value = await promptDialog({ title: tr("Ordner wählen", "Choose folder"), initial: dir ?? home.value, placeholder: "~/dev/project", confirm: tr("Öffnen", "Open") });
    if (value?.trim()) ctx.updateParams({ path: value.trim() } as Partial<P>);
  };
  return (
    <div class="mp-feedback-dirbar">
      <button type="button" class="mp-feedback-dirchip" title={dir ?? ""} onClick={() => void choose()}>
        <FolderOpen size={13} />
        <span class="truncate">{label ?? (dir ? tildePath(dir) : tr("Kein Ordner", "No folder"))}</span>
      </button>
      {following ? (
        <IconButton
          size="sm"
          icon={LocateFixed}
          active
          label={tr("Folgt dem aktiven Pane – klicken zum Festhalten", "Follows the active pane – click to pin")}
          disabled={!dir}
          onClick={() => dir && ctx.updateParams({ path: dir } as Partial<P>)}
        />
      ) : (
        <IconButton size="sm" icon={Pin} active label={tr("Festgehalten – klicken, um dem aktiven Pane zu folgen", "Pinned – click to follow the active pane")} onClick={() => ctx.updateParams({ path: undefined } as Partial<P>)} />
      )}
    </div>
  );
}

/** Current content width of an element (container-driven layout decisions in JS). */
export function useWidth<T extends HTMLElement>(): [preact.RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      setWidth(Math.round(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

/** Error text with a hint for the well-known feedback/autark error codes. */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.message || e.code;
  return e instanceof Error ? e.message : String(e);
}


// ---- lightbox -------------------------------------------------------------------------------

function LightboxView({ urls, start, title, close }: { urls: string[]; start: number; title?: string; close: () => void }) {
  const [index, setIndex] = useState(Math.max(0, Math.min(urls.length - 1, start)));
  const [failed, setFailed] = useState<Record<number, boolean>>({});
  const step = (d: number): void => setIndex((i) => (i + d + urls.length) % urls.length);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "ArrowRight") step(1);
      else if (e.key === "ArrowLeft") step(-1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urls.length]);
  const url = urls[index] ?? "";
  return (
    <DialogFrame
      title={`${title ?? tr("Screenshot", "Screenshot")}${urls.length > 1 ? ` · ${index + 1}/${urls.length}` : ""}`}
      icon={ImageIcon}
      onClose={close}
      footer={
        <>
          <a class="mp-btn mp-btn--ghost mp-btn--sm" href={url} target="_blank" rel="noreferrer noopener">
            <ExternalLink size={14} />
            <span class="mp-btn__label">{tr("In neuem Tab", "Open in new tab")}</span>
          </a>
          <a class="mp-btn mp-btn--ghost mp-btn--sm" href={url} download target="_blank" rel="noreferrer noopener">
            <Download size={14} />
            <span class="mp-btn__label">{tr("Laden", "Download")}</span>
          </a>
        </>
      }
    >
      <div class="mp-feedback-lightbox">
        {urls.length > 1 ? <IconButton class="mp-feedback-lightbox__nav is-prev" icon={ChevronLeft} label={tr("Vorheriges", "Previous")} onClick={() => step(-1)} /> : null}
        {failed[index] ? (
          <div class="mp-feedback-lightbox__fail muted">{tr("Bild nicht ladbar (Link abgelaufen?)", "Image could not be loaded (link expired?)")}</div>
        ) : (
          <img src={url} alt="" referrerpolicy="no-referrer" onError={() => setFailed((f) => ({ ...f, [index]: true }))} />
        )}
        {urls.length > 1 ? <IconButton class="mp-feedback-lightbox__nav is-next" icon={ChevronRight} label={tr("Nächstes", "Next")} onClick={() => step(1)} /> : null}
      </div>
      {urls.length > 1 ? (
        <div class="mp-feedback-lightbox__strip">
          {urls.map((u, i) => (
            <button key={u} type="button" class={i === index ? "is-on" : ""} onClick={() => setIndex(i)}>
              <img src={u} alt="" loading="lazy" referrerpolicy="no-referrer" />
            </button>
          ))}
        </div>
      ) : null}
    </DialogFrame>
  );
}

export function openLightbox(urls: string[], start = 0, title?: string): void {
  if (urls.length === 0) return;
  void openDialog<void>((close) => <LightboxView urls={urls} start={start} title={title} close={() => close(undefined)} />, { wide: true });
}

/** Square image thumbnail (opens the lightbox for the whole set). */
export function Thumb({ urls, index = 0, size = 56, more }: { urls: string[]; index?: number; size?: number; more?: number }) {
  const [broken, setBroken] = useState(false);
  const url = urls[index];
  if (!url) return null;
  return (
    <button
      type="button"
      class="mp-feedback-thumb"
      style={{ width: `${size}px`, height: `${size}px` }}
      title={tr("Vergrößern", "Enlarge")}
      onClick={(e) => {
        e.stopPropagation();
        openLightbox(urls, index);
      }}
    >
      {broken ? <ImageIcon size={16} class="faint" /> : <img src={url} alt="" loading="lazy" referrerpolicy="no-referrer" onError={() => setBroken(true)} />}
      {more ? <span class="mp-feedback-thumb__more">+{more}</span> : null}
    </button>
  );
}
