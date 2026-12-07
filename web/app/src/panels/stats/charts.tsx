// Hand-rolled responsive SVG charts (no dependencies): stacked time series, time-positioned bars, line charts,
// donut, heatmap, composition bar, ranking rows and a ring gauge. Width follows the container (ResizeObserver).

import type { ComponentChildren, RefObject } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { fmtCompact, tr } from "../../i18n.ts";
import { bandPath, bucketAt, clamp, closeArea, linePath, niceTicks, stepPath, type PivotRow, type TokenSums } from "../../lib/stats.ts";
import { COLORS, TOKEN_COLORS, weekdayShort } from "./style.ts";

/** Observed content width of an element. */
export function useWidth<T extends HTMLElement>(): [RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      setWidth((prev) => (Math.abs(prev - w) >= 1 ? w : prev));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, Math.floor(width)];
}

interface Tip {
  x: number;
  y: number;
  content: ComponentChildren;
}

function Tooltip({ tip, width }: { tip: Tip | null; width: number }) {
  if (!tip) return null;
  const right = tip.x > width * 0.6;
  return (
    <div class={`mp-stats-tip ${right ? "is-left" : ""}`} style={{ left: `${tip.x}px`, top: `${tip.y}px` }}>
      {tip.content}
    </div>
  );
}

export interface LegendItem {
  key: string;
  label: string;
  color: string;
  value?: string;
  off?: boolean;
  dashed?: boolean;
}

/** Legend with optional toggles (click hides/shows a series). */
export function Legend({ items, onToggle }: { items: LegendItem[]; onToggle?: (key: string) => void }) {
  return (
    <div class="mp-stats-legend">
      {items.map((it) => (
        <button
          key={it.key}
          type="button"
          class={`mp-stats-legend__item ${it.off ? "is-off" : ""} ${onToggle ? "" : "is-static"}`}
          onClick={onToggle ? () => onToggle(it.key) : undefined}
          title={onToggle ? tr("Ein-/ausblenden", "Show/hide") : undefined}
        >
          <i class={it.dashed ? "is-dashed" : ""} style={{ background: it.dashed ? "transparent" : it.color, borderColor: it.color }} />
          <span>{it.label}</span>
          {it.value ? <b class="num">{it.value}</b> : null}
        </button>
      ))}
    </div>
  );
}

const PAD = { left: 50, right: 10, top: 10, bottom: 22 };

function YAxis({ ticks, y, w, format }: { ticks: number[]; y: (v: number) => number; w: number; format: (v: number) => string }) {
  return (
    <g class="mp-stats-axis">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.left} x2={w - PAD.right} y1={y(t)} y2={y(t)} class={t === 0 ? "is-base" : ""} />
          <text x={PAD.left - 6} y={y(t)} dy="0.32em" text-anchor="end">
            {format(t)}
          </text>
        </g>
      ))}
    </g>
  );
}

function XLabels({ ticks, x, h, format }: { ticks: number[]; x: (t: number) => number; h: number; format: (t: number) => string }) {
  return (
    <g class="mp-stats-axis">
      {ticks.map((t, i) => (
        <text key={`${t}-${i}`} x={x(t)} y={h - 6} text-anchor={i === 0 && ticks.length > 1 ? "start" : "middle"}>
          {format(t)}
        </text>
      ))}
    </g>
  );
}

/** Evenly spread ticks over a time domain. */
function timeTicks(x0: number, x1: number, width: number, minGap = 90): number[] {
  const n = Math.max(1, Math.min(8, Math.floor(width / minGap)));
  const out: number[] = [];
  for (let i = 0; i <= n; i++) out.push(x0 + ((x1 - x0) * i) / n);
  return out.slice(0, n);
}

// ---- stacked series ------------------------------------------------------------------------------------------

export interface StackedChartProps {
  rows: PivotRow[];
  keys: string[];
  color: (key: string) => string;
  label: (key: string) => string;
  hidden?: Set<string>;
  mode: "bars" | "area";
  height?: number;
  format: (v: number) => string;
  timeLabel: (t: number) => string;
  tipTime: (t: number) => string;
  /** Previous-period totals per bucket index (dashed overlay). */
  compare?: number[];
  compareLabel?: string;
  onPick?: (row: PivotRow) => void;
}

export function StackedChart({ rows, keys, color, label, hidden, mode, height = 240, format, timeLabel, tipTime, compare, compareLabel, onPick }: StackedChartProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const visible = keys.filter((k) => !hidden?.has(k));
  const n = rows.length;
  const totals = rows.map((r) => visible.reduce((a, k) => a + (r.values[k] ?? 0), 0));
  const maxV = Math.max(0, ...totals, ...(compare ?? []));
  const ticks = niceTicks(maxV || 1, 4);
  const top = ticks[ticks.length - 1] ?? 1;
  const w = Math.max(width, 120);
  const plotW = w - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;
  const y = (v: number): number => PAD.top + plotH - (v / top) * plotH;
  const slot = n > 0 ? plotW / n : plotW;
  const cx = (i: number): number => PAD.left + slot * (i + 0.5);
  const barW = Math.max(1, Math.min(42, slot * 0.72));
  const labelIdx = n > 0 ? timeTicks(0, n, plotW, 80).map((v) => Math.round(v)).filter((v, i, a) => v < n && a.indexOf(v) === i) : [];

  const onMove = (e: MouseEvent): void => {
    const rect = (e.currentTarget as SVGElement).getBoundingClientRect();
    const i = bucketAt(e.clientX - rect.left - PAD.left, plotW, n);
    setHover(i >= 0 ? i : null);
  };

  const hoverRow = hover !== null ? rows[hover] : undefined;
  const tip: Tip | null =
    hoverRow && hover !== null
      ? {
          x: cx(hover),
          y: PAD.top,
          content: (
            <>
              <div class="mp-stats-tip__title">{tipTime(hoverRow.t)}</div>
              {visible
                .filter((k) => (hoverRow.values[k] ?? 0) > 0)
                .map((k) => (
                  <div key={k} class="mp-stats-tip__row">
                    <i style={{ background: color(k) }} />
                    <span>{label(k)}</span>
                    <b class="num">{format(hoverRow.values[k] ?? 0)}</b>
                  </div>
                ))}
              <div class="mp-stats-tip__row is-total">
                <span>{tr("Summe", "Total")}</span>
                <b class="num">{format(totals[hover] ?? 0)}</b>
              </div>
              {compare && compare[hover] !== undefined ? (
                <div class="mp-stats-tip__row is-muted">
                  <span>{compareLabel ?? tr("Vorperiode", "Previous")}</span>
                  <b class="num">{format(compare[hover] ?? 0)}</b>
                </div>
              ) : null}
            </>
          ),
        }
      : null;

  // Stack bottom-up in the order of `keys` (largest provider at the bottom).
  const stacks = rows.map((r) => {
    let acc = 0;
    return visible.map((k) => {
      const v = r.values[k] ?? 0;
      const seg = { key: k, from: acc, to: acc + v };
      acc += v;
      return seg;
    });
  });

  return (
    <div class="mp-stats-chart" ref={ref} style={{ height: `${height}px` }}>
      {width > 0 ? (
        <svg width={w} height={height} onMouseMove={onMove} onMouseLeave={() => setHover(null)} onClick={() => hoverRow && onPick?.(hoverRow)} class={onPick ? "is-clickable" : ""}>
          <YAxis ticks={ticks} y={y} w={w} format={format} />
          {hover !== null ? <rect class="mp-stats-hoverband" x={PAD.left + slot * hover} y={PAD.top} width={slot} height={plotH} /> : null}
          {mode === "bars" ? (
            <g class="mp-stats-anim-grow" key={`bars-${n}-${visible.join(",")}`}>
              {stacks.map((segs, i) =>
                segs.map((s) =>
                  s.to > s.from ? (
                    <rect key={`${i}-${s.key}`} x={cx(i) - barW / 2} y={y(s.to)} width={barW} height={Math.max(0.5, y(s.from) - y(s.to))} rx={Math.min(2, barW / 4)} style={{ fill: color(s.key) }} opacity={hover === null || hover === i ? 1 : 0.55} />
                  ) : null,
                ),
              )}
            </g>
          ) : (
            <g class="mp-stats-anim-reveal" key={`area-${n}-${visible.join(",")}`}>
              {visible.map((k, ki) => {
                const upper: [number, number][] = stacks.map((segs, i) => [cx(i), y(segs[ki]?.to ?? 0)]);
                const lower: [number, number][] = stacks.map((segs, i) => [cx(i), y(segs[ki]?.from ?? 0)]);
                return (
                  <g key={k}>
                    <path d={bandPath(upper, lower)} style={{ fill: color(k) }} opacity={0.32} />
                    <path d={linePath(upper)} style={{ stroke: color(k) }} fill="none" stroke-width={1.6} />
                  </g>
                );
              })}
            </g>
          )}
          {compare && compare.length === n ? <path class="mp-stats-compare" d={linePath(compare.map((v, i) => [cx(i), y(v)]))} /> : null}
          <XLabels ticks={labelIdx} x={(i) => cx(i)} h={height} format={(i) => (rows[i] ? timeLabel(rows[i]!.t) : "")} />
        </svg>
      ) : null}
      <Tooltip tip={tip} width={w} />
    </div>
  );
}

// ---- bars on a time axis -------------------------------------------------------------------------------------

export interface TimeBar {
  start: number;
  end: number;
  value: number;
  color: string;
  opacity?: number;
  /** Dashed outline (estimated values). */
  outline?: boolean;
  tip: ComponentChildren;
}

export interface RefLine {
  y: number;
  label?: string;
  color: string;
  dash?: boolean;
  strong?: boolean;
}

export interface TimeBarsProps {
  bars: TimeBar[];
  x0: number;
  x1: number;
  yMax?: number;
  height?: number;
  format: (v: number) => string;
  timeLabel: (t: number) => string;
  lines?: RefLine[];
  markers?: { x: number; color: string; label?: string }[];
  minBarWidth?: number;
  hideYAxis?: boolean;
}

export function TimeBars({ bars, x0, x1, yMax, height = 160, format, timeLabel, lines = [], markers = [], minBarWidth = 2, hideYAxis }: TimeBarsProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const w = Math.max(width, 120);
  const left = hideYAxis ? 8 : PAD.left;
  const plotW = w - left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;
  const maxV = yMax ?? Math.max(0, ...bars.map((b) => b.value), ...lines.map((l) => l.y));
  const ticks = niceTicks(maxV || 1, 4);
  const top = yMax ?? ticks[ticks.length - 1] ?? 1;
  const span = Math.max(1, x1 - x0);
  const x = (t: number): number => left + ((t - x0) / span) * plotW;
  const y = (v: number): number => PAD.top + plotH - (clamp(v, 0, top) / top) * plotH;
  const geo = bars.map((b) => {
    const xa = x(b.start);
    const xb = x(b.end);
    const bw = Math.max(minBarWidth, (xb - xa) * 0.78);
    return { x: (xa + xb) / 2 - bw / 2, w: bw, cx: (xa + xb) / 2 };
  });

  const onMove = (e: MouseEvent): void => {
    const rect = (e.currentTarget as SVGElement).getBoundingClientRect();
    const mx = e.clientX - rect.left;
    let best = -1;
    let dist = Infinity;
    geo.forEach((g, i) => {
      const d = Math.abs(g.cx - mx);
      if (d < dist) {
        dist = d;
        best = i;
      }
    });
    setHover(best >= 0 && dist < 40 ? best : null);
  };
  const hb = hover !== null ? bars[hover] : undefined;
  const hg = hover !== null ? geo[hover] : undefined;
  const ticksX = timeTicks(x0, x1, plotW);

  return (
    <div class="mp-stats-chart" ref={ref} style={{ height: `${height}px` }}>
      {width > 0 ? (
        <svg width={w} height={height} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
          {hideYAxis ? (
            <line class="mp-stats-baseline" x1={left} x2={w - PAD.right} y1={y(0)} y2={y(0)} />
          ) : (
            <YAxis ticks={yMax !== undefined ? niceTicks(yMax, 4).filter((t) => t <= yMax) : ticks} y={y} w={w} format={format} />
          )}
          <g class="mp-stats-anim-grow" key={`tb-${bars.length}-${x0}`}>
            {bars.map((b, i) => {
              const g = geo[i]!;
              const h = Math.max(b.value > 0 ? 1 : 0, y(0) - y(b.value));
              return (
                <rect
                  key={i}
                  x={g.x}
                  y={y(0) - h}
                  width={g.w}
                  height={h}
                  rx={Math.min(2, g.w / 4)}
                  style={{ fill: b.outline ? "transparent" : b.color, stroke: b.outline ? b.color : undefined }}
                  stroke-dasharray={b.outline ? "3 2" : undefined}
                  opacity={(b.opacity ?? 1) * (hover === null || hover === i ? 1 : 0.6)}
                />
              );
            })}
          </g>
          {lines.map((l, i) => (
            <g key={`l${i}`} class="mp-stats-refline">
              <line x1={left} x2={w - PAD.right} y1={y(l.y)} y2={y(l.y)} style={{ stroke: l.color }} stroke-width={l.strong ? 1.5 : 1} stroke-dasharray={l.dash ? "5 3" : undefined} />
              {l.label ? (
                <text x={w - PAD.right - 2} y={y(l.y) - 4} text-anchor="end" style={{ fill: l.color }}>
                  {l.label}
                </text>
              ) : null}
            </g>
          ))}
          {markers.map((m, i) =>
            m.x >= x0 && m.x <= x1 ? (
              <g key={`m${i}`} class="mp-stats-marker">
                <line x1={x(m.x)} x2={x(m.x)} y1={PAD.top} y2={y(0)} style={{ stroke: m.color }} />
                {m.label ? (
                  <text x={x(m.x) + 3} y={PAD.top + 8} style={{ fill: m.color }}>
                    {m.label}
                  </text>
                ) : null}
              </g>
            ) : null,
          )}
          <XLabels ticks={ticksX} x={x} h={height} format={timeLabel} />
        </svg>
      ) : null}
      <Tooltip tip={hb && hg ? { x: hg.cx, y: PAD.top, content: hb.tip } : null} width={w} />
    </div>
  );
}

// ---- line chart ----------------------------------------------------------------------------------------------

export interface LineSeries {
  points: [number, number][];
  color: string;
  step?: boolean;
  area?: boolean;
  dash?: boolean;
  /** Extend a step line to this x. */
  extendTo?: number;
  dots?: { color: string }[];
}

export interface LineChartProps {
  series: LineSeries[];
  x0: number;
  x1: number;
  yMax: number;
  yTicks?: number[];
  height?: number;
  format: (v: number) => string;
  timeLabel: (t: number) => string;
  tipTime: (t: number) => string;
  bands?: { start: number; end: number; color: string }[];
  vlines?: { x: number; color: string; label?: string; dash?: boolean }[];
  hlines?: RefLine[];
  /** Series index used for the hover readout. */
  readout?: number;
}

export function LineChart({ series, x0, x1, yMax, yTicks, height = 170, format, timeLabel, tipTime, bands = [], vlines = [], hlines = [], readout = 0 }: LineChartProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hoverX, setHoverX] = useState<number | null>(null);
  const w = Math.max(width, 120);
  const plotW = w - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;
  const span = Math.max(1, x1 - x0);
  const x = (t: number): number => PAD.left + ((t - x0) / span) * plotW;
  const y = (v: number): number => PAD.top + plotH - (clamp(v, 0, yMax) / yMax) * plotH;
  const ticks = yTicks ?? niceTicks(yMax, 4).filter((t) => t <= yMax);

  const onMove = (e: MouseEvent): void => {
    const rect = (e.currentTarget as SVGElement).getBoundingClientRect();
    const px = clamp(e.clientX - rect.left, PAD.left, w - PAD.right);
    setHoverX(x0 + ((px - PAD.left) / plotW) * span);
  };

  // Value of the readout series at the hover position: last point at or before it.
  const rs = series[readout];
  let tip: Tip | null = null;
  if (hoverX !== null && rs && rs.points.length > 0) {
    let idx = -1;
    for (let i = 0; i < rs.points.length; i++) {
      if (rs.points[i]![0] <= hoverX) idx = i;
      else break;
    }
    if (idx >= 0) {
      const [pt, pv] = rs.points[idx]!;
      const px = rs.step ? x(hoverX) : x(pt);
      tip = {
        x: px,
        y: PAD.top,
        content: (
          <>
            <div class="mp-stats-tip__title">{tipTime(rs.step ? hoverX : pt)}</div>
            <div class="mp-stats-tip__row">
              <i style={{ background: rs.color }} />
              <b class="num">{format(pv)}</b>
            </div>
          </>
        ),
      };
    }
  }

  return (
    <div class="mp-stats-chart" ref={ref} style={{ height: `${height}px` }}>
      {width > 0 ? (
        <svg width={w} height={height} onMouseMove={onMove} onMouseLeave={() => setHoverX(null)}>
          {bands.map((b, i) => (
            <rect key={`b${i}`} x={x(Math.max(b.start, x0))} y={PAD.top} width={Math.max(1, x(Math.min(b.end, x1)) - x(Math.max(b.start, x0)))} height={plotH} style={{ fill: b.color }} />
          ))}
          <YAxis ticks={ticks} y={y} w={w} format={format} />
          {vlines.map((v, i) =>
            v.x >= x0 && v.x <= x1 ? (
              <g key={`v${i}`} class="mp-stats-marker">
                <line x1={x(v.x)} x2={x(v.x)} y1={PAD.top} y2={PAD.top + plotH} style={{ stroke: v.color }} stroke-dasharray={v.dash ? "2 3" : undefined} />
                {v.label ? (
                  <text x={x(v.x) + 3} y={PAD.top + 8} style={{ fill: v.color }}>
                    {v.label}
                  </text>
                ) : null}
              </g>
            ) : null,
          )}
          <g class="mp-stats-anim-reveal" key={`ln-${series.map((s) => s.points.length).join(",")}-${x0}`}>
            {series.map((s, si) => {
              const pts: [number, number][] = s.points.map(([t, v]) => [x(t), y(v)]);
              if (pts.length === 0) return null;
              const endX = s.extendTo !== undefined ? x(Math.min(s.extendTo, x1)) : undefined;
              const top = s.step ? stepPath(pts, endX) : linePath(pts);
              const lastX = endX ?? pts[pts.length - 1]![0];
              return (
                <g key={si}>
                  {s.area ? <path d={closeArea(top, pts[0]![0], lastX, y(0))} style={{ fill: s.color }} opacity={0.18} /> : null}
                  <path d={top} fill="none" style={{ stroke: s.color }} stroke-width={1.6} stroke-dasharray={s.dash ? "4 3" : undefined} stroke-linejoin="round" />
                  {s.dots?.map((d, di) => (pts[di] ? <circle key={di} cx={pts[di]![0]} cy={pts[di]![1]} r={2.6} style={{ fill: d.color }} /> : null))}
                </g>
              );
            })}
          </g>
          {hlines.map((l, i) => (
            <g key={`h${i}`} class="mp-stats-refline">
              <line x1={PAD.left} x2={w - PAD.right} y1={y(l.y)} y2={y(l.y)} style={{ stroke: l.color }} stroke-dasharray={l.dash ? "3 3" : undefined} />
              {l.label ? (
                <text x={w - PAD.right - 2} y={y(l.y) - 4} text-anchor="end" style={{ fill: l.color }}>
                  {l.label}
                </text>
              ) : null}
            </g>
          ))}
          {hoverX !== null ? <line class="mp-stats-cursor" x1={x(hoverX)} x2={x(hoverX)} y1={PAD.top} y2={PAD.top + plotH} /> : null}
          <XLabels ticks={timeTicks(x0, x1, plotW)} x={x} h={height} format={timeLabel} />
        </svg>
      ) : null}
      <Tooltip tip={tip} width={w} />
    </div>
  );
}

// ---- donut ---------------------------------------------------------------------------------------------------

export function Donut({ parts, size = 140, center }: { parts: { key: string; value: number; color: string; label: string }[]; size?: number; center?: ComponentChildren }) {
  const [hover, setHover] = useState<string | null>(null);
  const total = parts.reduce((a, p) => a + Math.max(0, p.value), 0);
  const r = size / 2;
  const inner = r * 0.64;
  const gap = parts.length > 1 ? 0.025 : 0;
  let angle = -Math.PI / 2;
  const arc = (a0: number, a1: number, ro: number, ri: number): string => {
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const p = (a: number, rad: number): string => `${(r + rad * Math.cos(a)).toFixed(2)},${(r + rad * Math.sin(a)).toFixed(2)}`;
    return `M${p(a0, ro)}A${ro},${ro} 0 ${large} 1 ${p(a1, ro)}L${p(a1, ri)}A${ri},${ri} 0 ${large} 0 ${p(a0, ri)}Z`;
  };
  return (
    <div class="mp-stats-donut" style={{ width: `${size}px`, height: `${size}px` }}>
      <svg width={size} height={size} class="mp-stats-anim-spin">
        {total <= 0 ? <circle cx={r} cy={r} r={(r + inner) / 2} fill="none" stroke={COLORS.grid} stroke-width={r - inner} /> : null}
        {total > 0
          ? parts.map((p) => {
              const sweep = (Math.max(0, p.value) / total) * Math.PI * 2;
              const a0 = angle + (sweep > gap * 2 ? gap : 0);
              const a1 = angle + sweep - (sweep > gap * 2 ? gap : 0);
              angle += sweep;
              if (sweep <= 0) return null;
              const full = sweep >= Math.PI * 2 - 1e-6;
              return full ? (
                <circle key={p.key} cx={r} cy={r} r={(r + inner) / 2} fill="none" style={{ stroke: p.color }} stroke-width={r - inner} />
              ) : (
                <path key={p.key} d={arc(a0, a1, hover === p.key ? r : r - 3, inner)} style={{ fill: p.color }} opacity={hover && hover !== p.key ? 0.5 : 1} onMouseEnter={() => setHover(p.key)} onMouseLeave={() => setHover(null)}>
                  <title>{p.label}</title>
                </path>
              );
            })
          : null}
      </svg>
      <div class="mp-stats-donut__center">{center}</div>
    </div>
  );
}

// ---- heatmap -------------------------------------------------------------------------------------------------

export function Heatmap({ rows, format }: { rows: { weekday: number; cells: { hour: number; total: number; cost: number; requests: number; v: number }[] }[]; format: (total: number, cost: number, requests: number) => string }) {
  return (
    <div class="mp-stats-heat">
      {rows.map((r) => (
        <div key={r.weekday} class="mp-stats-heat__row">
          <span class="mp-stats-heat__day">{weekdayShort(r.weekday)}</span>
          {r.cells.map((c) => (
            <span
              key={c.hour}
              class="mp-stats-heat__cell"
              style={{ background: c.v > 0 ? `rgba(31, 232, 242, ${(0.12 + 0.88 * c.v).toFixed(3)})` : undefined }}
              title={`${weekdayShort(r.weekday)} ${c.hour}–${c.hour + 1} ${tr("Uhr", "h")}: ${format(c.total, c.cost, c.requests)}`}
            />
          ))}
        </div>
      ))}
      <div class="mp-stats-heat__row is-axis">
        <span class="mp-stats-heat__day" />
        {[...Array(24).keys()].map((h) => (
          <span key={h} class="mp-stats-heat__hour">
            {h % 3 === 0 ? h : ""}
          </span>
        ))}
      </div>
    </div>
  );
}

// ---- composition / ranking / gauge ---------------------------------------------------------------------------

export function CompositionBar({ tokens, legend = true }: { tokens: Pick<TokenSums, "input" | "output" | "cache_read" | "cache_write">; legend?: boolean }) {
  const parts = [
    { key: "input", label: "Input", value: tokens.input, color: TOKEN_COLORS.input },
    { key: "output", label: "Output", value: tokens.output, color: TOKEN_COLORS.output },
    { key: "cache_read", label: tr("Cache gelesen", "Cache read"), value: tokens.cache_read, color: TOKEN_COLORS.cache_read },
    { key: "cache_write", label: tr("Cache geschrieben", "Cache write"), value: tokens.cache_write, color: TOKEN_COLORS.cache_write },
  ];
  const total = Math.max(1, parts.reduce((a, p) => a + p.value, 0));
  return (
    <div class="mp-stats-comp">
      <div class="mp-stats-comp__bar">
        {parts.map((p) => (p.value > 0 ? <span key={p.key} style={{ flexGrow: p.value / total, background: p.color }} title={`${p.label}: ${fmtCompact(p.value)}`} /> : null))}
      </div>
      {legend ? (
        <div class="mp-stats-comp__legend">
          {parts.map((p) => (
            <span key={p.key}>
              <i style={{ background: p.color }} />
              {p.label}
              <b class="num">{fmtCompact(p.value)}</b>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function RankRow({ title, subtitle, value, max, primary, secondary, color, onClick, active }: { title: ComponentChildren; subtitle?: ComponentChildren; value: number; max: number; primary: string; secondary?: string; color: string; onClick?: () => void; active?: boolean }) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag type={onClick ? "button" : undefined} class={`mp-stats-rank ${onClick ? "is-clickable" : ""} ${active ? "is-active" : ""}`} onClick={onClick}>
      <div class="mp-stats-rank__head">
        <div class="mp-stats-rank__title">
          <span class="truncate">{title}</span>
          {subtitle ? <small class="truncate">{subtitle}</small> : null}
        </div>
        <div class="mp-stats-rank__vals">
          <b class="num">{primary}</b>
          {secondary ? <small class="num">{secondary}</small> : null}
        </div>
      </div>
      <div class="mp-stats-rank__track">
        <span style={{ width: `${max > 0 ? Math.max(1.5, (value / max) * 100) : 0}%`, background: `linear-gradient(90deg, ${color}, ${color}88)` }} />
      </div>
    </Tag>
  );
}

export function Ring({ value, color, size = 46, label }: { value: number; color: string; size?: number; label?: string }) {
  const r = size / 2 - 4;
  const c = 2 * Math.PI * r;
  const v = clamp(value, 0, 1);
  return (
    <div class="mp-stats-ring" style={{ width: `${size}px`, height: `${size}px` }}>
      <svg width={size} height={size}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={COLORS.grid} stroke-width={5} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          style={{ stroke: color, strokeDasharray: `${c * v} ${c}`, transition: "stroke-dasharray 0.6s var(--ease)" }}
          stroke-width={5}
          stroke-linecap="round"
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span class="num">{label ?? Math.round(v * 100)}</span>
    </div>
  );
}
