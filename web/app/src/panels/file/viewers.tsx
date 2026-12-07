// Non-text viewers: image (zoom/fit/pan), PDF, video/audio, HTML (raw link iframe + live preview), info cards.

import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { LucideIcon } from "lucide-preact";
import { AudioWaveform, Download, ExternalLink, Grid3x3, Maximize, RefreshCw, Scan, ZoomIn, ZoomOut } from "lucide-preact";
import { fileUrl, post } from "../../api/http.ts";
import { fmtNumber, tr } from "../../i18n.ts";
import { ErrorBox, IconButton, Spinner } from "../../ui/controls.tsx";
import { useAsync } from "../../ui/hooks.ts";

// ---- image --------------------------------------------------------------------------------------

const ZOOMS = [0.05, 0.1, 0.25, 0.33, 0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 3, 4, 6, 8, 12, 16];

export function ImageView({ src, name }: { src: string; name: string }) {
  const stage = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [checker, setChecker] = useState(false);
  const [error, setError] = useState(false);
  const anchor = useRef<{ x: number; y: number; px: number; py: number; ratio: number } | null>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  useEffect(() => setError(false), [src]);

  const effective = (): number => {
    if (zoom !== "fit") return zoom;
    const el = img.current;
    return el && natural && natural.w > 0 ? el.clientWidth / natural.w : 1;
  };

  /** Zooms to `next`, keeping the point under (clientX, clientY) (default: viewport centre) fixed. */
  const zoomTo = (next: number, clientX?: number, clientY?: number): void => {
    const s = stage.current;
    const z = Math.max(0.02, Math.min(32, next));
    if (s) {
      const rect = s.getBoundingClientRect();
      const px = (clientX ?? rect.left + rect.width / 2) - rect.left;
      const py = (clientY ?? rect.top + rect.height / 2) - rect.top;
      anchor.current = { x: s.scrollLeft + px, y: s.scrollTop + py, px, py, ratio: z / effective() };
    }
    setZoom(z);
  };

  useLayoutEffect(() => {
    const s = stage.current;
    const a = anchor.current;
    if (!s || !a) return;
    anchor.current = null;
    s.scrollLeft = a.x * a.ratio - a.px;
    s.scrollTop = a.y * a.ratio - a.py;
  }, [zoom]);

  const step = (dir: 1 | -1): void => {
    const cur = effective();
    const next = dir > 0 ? ZOOMS.find((z) => z > cur + 0.001) : [...ZOOMS].reverse().find((z) => z < cur - 0.001);
    zoomTo(next ?? cur);
  };

  const pct = Math.round(effective() * 100);
  const style =
    zoom === "fit" || !natural
      ? { maxWidth: "100%", maxHeight: "100%" }
      : { width: `${natural.w * zoom}px`, height: `${natural.h * zoom}px`, maxWidth: "none", maxHeight: "none" };

  return (
    <div class="mp-file-img">
      <div
        ref={stage}
        class={`mp-file-img__stage ${checker ? "is-checker" : ""} ${zoom !== "fit" ? "is-zoomed" : ""}`}
        onWheel={(e) => {
          if (!(e.ctrlKey || e.metaKey)) return;
          e.preventDefault();
          zoomTo(effective() * Math.exp(-e.deltaY * 0.0025), e.clientX, e.clientY);
        }}
        onPointerDown={(e) => {
          const s = stage.current;
          if (!s || zoom === "fit" || e.button !== 0) return;
          drag.current = { x: e.clientX, y: e.clientY, left: s.scrollLeft, top: s.scrollTop };
          s.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const s = stage.current;
          const d = drag.current;
          if (!s || !d) return;
          s.scrollLeft = d.left - (e.clientX - d.x);
          s.scrollTop = d.top - (e.clientY - d.y);
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onDblClick={(e) => (zoom === "fit" ? zoomTo(1, e.clientX, e.clientY) : setZoom("fit"))}
      >
        {error ? (
          <ErrorBox error={tr("Bild konnte nicht geladen werden", "Image could not be loaded")} />
        ) : (
          <img
            ref={img}
            src={src}
            alt={name}
            draggable={false}
            style={style}
            onLoad={(e) => {
              const el = e.currentTarget as HTMLImageElement;
              setNatural({ w: el.naturalWidth, h: el.naturalHeight });
            }}
            onError={() => setError(true)}
          />
        )}
      </div>
      <div class="mp-file-img__hud">
        {natural ? (
          <span class="mp-file-img__dim num">
            {fmtNumber(natural.w)} × {fmtNumber(natural.h)}
          </span>
        ) : null}
        <IconButton size="sm" icon={ZoomOut} label={tr("Verkleinern", "Zoom out")} onClick={() => step(-1)} />
        <button type="button" class="mp-file-img__pct num" title={tr("Originalgröße", "Actual size")} onClick={() => zoomTo(1)}>
          {pct}%
        </button>
        <IconButton size="sm" icon={ZoomIn} label={tr("Vergrößern", "Zoom in")} onClick={() => step(1)} />
        <IconButton size="sm" icon={Maximize} label={tr("Einpassen", "Fit")} active={zoom === "fit"} onClick={() => setZoom("fit")} />
        <IconButton size="sm" icon={Scan} label="100 %" active={zoom === 1} onClick={() => zoomTo(1)} />
        <IconButton size="sm" icon={Grid3x3} label={tr("Transparenz-Raster", "Transparency grid")} active={checker} onClick={() => setChecker(!checker)} />
      </div>
    </div>
  );
}

// ---- media --------------------------------------------------------------------------------------

export function MediaView({ src, kind, name }: { src: string; kind: "video" | "audio"; name: string }) {
  if (kind === "video") {
    return (
      <div class="mp-file-media">
        <video class="mp-file-media__video" src={src} controls preload="metadata" />
      </div>
    );
  }
  return (
    <div class="mp-file-media">
      <div class="mp-file-media__audio">
        <div class="mp-file-media__icon">
          <AudioWaveform size={40} strokeWidth={1.4} />
        </div>
        <div class="mp-file-media__name truncate">{name}</div>
        <audio src={src} controls preload="metadata" />
      </div>
    </div>
  );
}

// ---- PDF ----------------------------------------------------------------------------------------

export function PdfView({ path, version }: { path: string; version: string }) {
  const src = `${fileUrl(path)}&v=${encodeURIComponent(version)}`;
  return (
    <div class="mp-file-frame">
      <iframe class="mp-file-frame__iframe is-pdf" src={src} title={path} />
      <div class="mp-file-frame__note">
        <span class="faint">{tr("PDF wird nicht angezeigt?", "PDF not showing?")}</span>
        <a class="mp-link" href={src} target="_blank" rel="noopener noreferrer">
          {tr("In neuem Tab öffnen", "Open in new tab")}
        </a>
        <a class="mp-link" href={fileUrl(path, true)} download>
          {tr("Herunterladen", "Download")}
        </a>
      </div>
    </div>
  );
}

// ---- HTML ---------------------------------------------------------------------------------------

export interface RawLink {
  url: string;
  expires_at?: number | string;
}

export function createRawLink(path: string): Promise<RawLink> {
  return post<RawLink>("/api/fs/link", { path });
}

/** Rendered HTML file through a capability link (relative CSS/JS/images resolve on the gateway). */
export function HtmlView({ path, version }: { path: string; version: string }) {
  const link = useAsync(() => createRawLink(path), [path, version]);
  if (link.error) return <ErrorBox error={link.error} onRetry={link.reload} />;
  if (!link.data) return <CenterSpinner />;
  return (
    <div class="mp-file-frame">
      <iframe
        class="mp-file-frame__iframe"
        src={link.data.url}
        title={path}
        sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads"
        referrerpolicy="no-referrer"
      />
      <div class="mp-file-frame__note">
        <span class="faint">{tr("Isolierte Vorschau (eigener Ursprung)", "Isolated preview (own origin)")}</span>
        <button type="button" class="mp-link" onClick={link.reload}>
          <RefreshCw size={12} /> {tr("Neu laden", "Reload")}
        </button>
        <a class="mp-link" href={link.data.url} target="_blank" rel="noopener noreferrer">
          <ExternalLink size={12} /> {tr("In neuem Tab öffnen", "Open in new tab")}
        </a>
      </div>
    </div>
  );
}

/** Rewrites relative URLs of an HTML document against `base` (absolute URL). */
function rebase(html: string, base: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const attrs: [string, string][] = [
    ["img", "src"],
    ["img", "srcset"],
    ["source", "src"],
    ["source", "srcset"],
    ["video", "src"],
    ["video", "poster"],
    ["audio", "src"],
    ["link", "href"],
    ["script", "src"],
    ["a", "href"],
    ["iframe", "src"],
  ];
  for (const [tag, attr] of attrs) {
    for (const el of doc.querySelectorAll(`${tag}[${attr}]`)) {
      const value = el.getAttribute(attr) ?? "";
      if (!value || value.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(value)) continue;
      try {
        if (attr === "srcset") {
          el.setAttribute(
            attr,
            value
              .split(",")
              .map((part) => {
                const [u, ...rest] = part.trim().split(/\s+/);
                return [u ? new URL(u, base).href : "", ...rest].join(" ");
              })
              .join(", "),
          );
        } else {
          el.setAttribute(attr, new URL(value, base).href);
        }
      } catch {
        // leave invalid URLs alone
      }
    }
  }
  return `<!doctype html>\n${doc.documentElement.outerHTML}`;
}

/** Live preview of edited HTML (no scripts; relative resources resolved through a capability link). */
export function HtmlLivePreview({ path, html }: { path: string; html: string }) {
  const link = useAsync(() => createRawLink(path), [path]);
  const base = link.data ? new URL(link.data.url, location.origin).href : null;
  const srcdoc = useMemo(() => (base ? rebase(html, base) : null), [html, base]);
  if (link.error) return <ErrorBox error={link.error} onRetry={link.reload} />;
  if (srcdoc === null) return <CenterSpinner />;
  return (
    <div class="mp-file-frame">
      <iframe class="mp-file-frame__iframe" srcdoc={srcdoc} title={tr("Vorschau", "Preview")} sandbox="allow-same-origin" />
      <div class="mp-file-frame__note">
        <span class="faint">{tr("Live-Vorschau ohne Skripte", "Live preview without scripts")}</span>
      </div>
    </div>
  );
}

// ---- cards --------------------------------------------------------------------------------------

export function CenterSpinner() {
  return (
    <div class="mp-file-center">
      <Spinner size={22} />
    </div>
  );
}

export function InfoCard({ icon: Icon, title, rows, children, tone }: { icon: LucideIcon; title: ComponentChildren; rows: [string, ComponentChildren][]; children?: ComponentChildren; tone?: "warning" }) {
  return (
    <div class="mp-file-center">
      <div class={`mp-file-card ${tone ? `is-${tone}` : ""}`}>
        <div class="mp-file-card__icon">
          <Icon size={30} strokeWidth={1.5} />
        </div>
        <div class="mp-file-card__title">{title}</div>
        <dl class="mp-file-card__rows">
          {rows.map(([k, v]) => (
            <>
              <dt key={`k${k}`}>{k}</dt>
              <dd key={`v${k}`}>{v}</dd>
            </>
          ))}
        </dl>
        {children ? <div class="mp-file-card__actions">{children}</div> : null}
      </div>
    </div>
  );
}

export function DownloadButton({ path, primary }: { path: string; primary?: boolean }) {
  return (
    <a class={`mp-btn mp-btn--${primary ? "primary" : "default"} mp-btn--md`} href={fileUrl(path, true)} download>
      <Download size={16} />
      <span class="mp-btn__label">{tr("Herunterladen", "Download")}</span>
    </a>
  );
}

