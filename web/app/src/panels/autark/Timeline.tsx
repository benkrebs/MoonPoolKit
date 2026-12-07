// 24h strip on the gateway clock (from the current full hour): allowed windows (drag to create), one row of
// projected 5h quota windows per provider (click to take over as a window) and the "now" marker.

import { Trash2 } from "lucide-preact";
import { useRef, useState } from "preact/hooks";
import { tr } from "../../i18n.ts";
import {
  axisFrom,
  axisPosition,
  covered,
  DAY_MINUTES,
  formatHHMM,
  minuteAt,
  spanSegments,
  windowFromDrag,
  windowFromSpan,
  windowSegments,
  type Segment,
  type Span,
  type TimeWindow,
} from "../../lib/autarkTime.ts";
import { openMenu } from "../../ui/overlay.tsx";
import type { QuotaProvider, QuotaWindow } from "./types.ts";

const SHORT_WINDOW_MS = 12 * 3_600_000;

function pct(minute: number): string {
  return `${(Math.max(0, Math.min(DAY_MINUTES, minute)) / DAY_MINUTES) * 100}%`;
}

function width(seg: Segment): string {
  return `${((seg.end - seg.start) / DAY_MINUTES) * 100}%`;
}

export function Timeline({
  windows,
  allIn,
  quota,
  effectiveProvider,
  timezone,
  nowMs,
  onAdd,
  onRemove,
}: {
  windows: TimeWindow[];
  allIn: boolean;
  quota: QuotaProvider[];
  effectiveProvider: string | null;
  timezone: string;
  nowMs: number;
  onAdd: (w: TimeWindow) => void;
  onRemove: (index: number) => void;
}) {
  const axis = axisFrom(nowMs, timezone);
  const trackRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ a: number; b: number } | null>(null);
  const [hover, setHover] = useState<number | null>(null);

  const rows = quota
    .map((p) => ({ provider: p, window: p.windows.find((w: QuotaWindow) => w.projected.length > 0 && (w.window_ms ?? 0) <= SHORT_WINDOW_MS) }))
    .filter((r): r is { provider: QuotaProvider; window: QuotaWindow } => !!r.window)
    .sort((a, b) => Number(b.provider.provider === effectiveProvider) - Number(a.provider.provider === effectiveProvider));

  const allowed: { seg: Segment; index: number }[] = allIn ? [{ seg: { start: 0, end: DAY_MINUTES }, index: -1 }] : windows.flatMap((w, index) => windowSegments(w, axis).map((seg) => ({ seg, index })));
  const allowedSegs = allowed.map((a) => a.seg);
  const marks = Array.from({ length: 8 }, (_, i) => i * 3).map((hour) => ({ hour, x: axisPosition(axis, hour * 60) }));
  const nowPos = (nowMs - axis.startMs) / 60_000;

  const posFromEvent = (e: PointerEvent): number => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return 0;
    return Math.max(0, Math.min(DAY_MINUTES, ((e.clientX - rect.left) / rect.width) * DAY_MINUTES));
  };

  const onDown = (e: PointerEvent): void => {
    if (allIn || e.button !== 0) return;
    if ((e.target as HTMLElement).closest(".mp-autark-tl__seg")) return;
    const p = posFromEvent(e);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ a: p, b: p });
  };
  const onMove = (e: PointerEvent): void => {
    const p = posFromEvent(e);
    setHover(p);
    if (drag) setDrag({ a: drag.a, b: p });
  };
  const onUp = (): void => {
    if (!drag) return;
    const w = windowFromDrag(axis, drag.a, drag.b);
    setDrag(null);
    if (w) onAdd(w);
  };

  const preview = drag ? windowFromDrag(axis, drag.a, drag.b) : null;
  const previewSegs = preview ? windowSegments(preview, axis) : [];
  const spanLabel = (span: Span): string => {
    const w = windowFromSpan(span, timezone);
    return `${w.start}–${w.end}`;
  };

  return (
    <div class="mp-autark-tl">
      <div class="mp-autark-tl__row is-axis">
        <span class="mp-autark-tl__label" />
        <div class="mp-autark-tl__axis">
          {marks.map((m) => (
            <span key={m.hour} class={`mp-autark-tl__mark ${m.hour % 6 === 0 ? "is-major" : ""} ${m.hour === 0 ? "is-midnight" : ""}`} style={{ left: pct(m.x) }}>
              {String(m.hour).padStart(2, "0")}
            </span>
          ))}
        </div>
      </div>

      <div class="mp-autark-tl__row">
        <span class="mp-autark-tl__label">{tr("Erlaubt", "Allowed")}</span>
        <div
          ref={trackRef}
          class={`mp-autark-tl__track is-allowed ${allIn ? "" : "is-draggable"}`}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={() => setDrag(null)}
          onPointerLeave={() => setHover(null)}
          title={allIn ? undefined : tr("Ziehen, um ein Zeitfenster anzulegen", "Drag to create a time window")}
        >
          {marks.map((m) => (
            <span key={m.hour} class={`mp-autark-tl__grid ${m.hour === 0 ? "is-midnight" : ""}`} style={{ left: pct(m.x) }} />
          ))}
          {allowed.map(({ seg, index }, i) => {
            const w = windows[index];
            return (
              <span
                key={i}
                class="mp-autark-tl__seg is-allowed"
                style={{ left: pct(seg.start), width: width(seg) }}
                title={w ? `${w.start}–${w.end}` : tr("All in", "All in")}
                onContextMenu={(e) => {
                  if (index < 0) return;
                  e.preventDefault();
                  openMenu(e, [{ label: tr("Zeitfenster entfernen", "Remove time window"), icon: Trash2, danger: true, onSelect: () => onRemove(index) }]);
                }}
              >
                {w && seg.end - seg.start > 120 ? <span class="mp-autark-tl__seglabel">{`${w.start}–${w.end}`}</span> : null}
              </span>
            );
          })}
          {previewSegs.map((seg, i) => (
            <span key={`p${i}`} class="mp-autark-tl__seg is-preview" style={{ left: pct(seg.start), width: width(seg) }}>
              {i === 0 && preview ? <span class="mp-autark-tl__seglabel">{`${preview.start}–${preview.end}`}</span> : null}
            </span>
          ))}
          {hover !== null && !drag && !allIn ? (
            <span class="mp-autark-tl__hover" style={{ left: pct(hover) }}>
              <span>{formatHHMM(Math.round(minuteAt(axis, hover) / 15) * 15)}</span>
            </span>
          ) : null}
          <span class="mp-autark-tl__now" style={{ left: pct(nowPos) }} />
        </div>
      </div>

      {rows.map(({ provider, window }) => (
        <div key={provider.provider} class="mp-autark-tl__row">
          <span class={`mp-autark-tl__label ${provider.provider === effectiveProvider ? "is-agent" : ""}`} title={provider.name}>
            {provider.name} {window.label}
          </span>
          <div class="mp-autark-tl__track">
            {marks.map((m) => (
              <span key={m.hour} class={`mp-autark-tl__grid ${m.hour === 0 ? "is-midnight" : ""}`} style={{ left: pct(m.x) }} />
            ))}
            {window.projected.map((span, i) =>
              spanSegments(span, axis).map((seg, j) => (
                <button
                  key={`${i}-${j}`}
                  type="button"
                  class={`mp-autark-tl__seg is-projected ${i % 2 === 0 ? "is-even" : "is-odd"} ${covered(spanSegments(span, axis), allowedSegs) ? "is-covered" : ""}`}
                  style={{ left: pct(seg.start), width: width(seg) }}
                  title={tr(`5h-Fenster ${spanLabel(span)} als Zeitfenster übernehmen`, `Take over 5h window ${spanLabel(span)} as time window`)}
                  onClick={() => onAdd(windowFromSpan(span, timezone))}
                />
              )),
            )}
            <span class="mp-autark-tl__now" style={{ left: pct(nowPos) }} />
          </div>
        </div>
      ))}
      {rows.length === 0 ? <div class="faint mp-autark-hint">{tr("Keine projizierten 5h-Fenster (Kontingent unbekannt).", "No projected 5h windows (quota unknown).")}</div> : null}
    </div>
  );
}
