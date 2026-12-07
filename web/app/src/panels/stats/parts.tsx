// Small building blocks of the statistics sections: cards, KPI tiles, filter chips, placeholders.

import type { ComponentChildren } from "preact";
import type { LucideIcon } from "lucide-preact";
import { X } from "lucide-preact";
import { tr } from "../../i18n.ts";
import type { Trend } from "../../lib/stats.ts";
import { Spinner } from "../../ui/controls.tsx";

export function Card({ title, icon: Icon, subtitle, tint, actions, children, class: cls, span }: { title?: ComponentChildren; icon?: LucideIcon; subtitle?: ComponentChildren; tint?: string; actions?: ComponentChildren; children?: ComponentChildren; class?: string; span?: 1 | 2 | 3 }) {
  return (
    <section class={`mp-stats-card ${span ? `is-span-${span}` : ""} ${cls ?? ""}`} style={tint ? { "--mp-stats-tint": tint } : undefined}>
      {title || actions ? (
        <header class="mp-stats-card__head">
          {Icon ? (
            <span class="mp-stats-card__icon">
              <Icon size={13} strokeWidth={2.4} />
            </span>
          ) : null}
          <div class="mp-stats-card__titles">
            <h3>{title}</h3>
            {subtitle ? <small>{subtitle}</small> : null}
          </div>
          {actions ? <div class="mp-stats-card__actions">{actions}</div> : null}
        </header>
      ) : null}
      <div class="mp-stats-card__body">{children}</div>
    </section>
  );
}

/** Trend wording: rising usage is "warm" (foam), falling is "calm" (done). */
export function TrendBadge({ trend, suffix, inverse }: { trend: Trend | null; suffix?: string; inverse?: boolean }) {
  if (!trend) return null;
  const tone = trend.dir === "flat" ? "flat" : (trend.dir === "up") !== !!inverse ? "up" : "down";
  return (
    <span class={`mp-stats-trend is-${tone}`}>
      {trend.dir === "up" ? "▲" : trend.dir === "down" ? "▼" : "■"} {trend.text}
      {suffix ? <span class="mp-stats-trend__suffix"> {suffix}</span> : null}
    </span>
  );
}

export function Kpi({ value, caption, detail, tint, big, icon: Icon }: { value: ComponentChildren; caption: ComponentChildren; detail?: ComponentChildren; tint?: string; big?: boolean; icon?: LucideIcon }) {
  return (
    <div class={`mp-stats-kpi ${big ? "is-big" : ""}`} style={tint ? { "--mp-stats-tint": tint } : undefined}>
      <div class="mp-stats-kpi__caption">
        {Icon ? <Icon size={12} strokeWidth={2.4} /> : null}
        {caption}
      </div>
      <div class="mp-stats-kpi__value num">{value}</div>
      {detail ? <div class="mp-stats-kpi__detail">{detail}</div> : null}
    </div>
  );
}

export function Chip({ icon: Icon, text, color, onRemove }: { icon?: LucideIcon; text: string; color?: string; onRemove: () => void }) {
  return (
    <button type="button" class="mp-stats-chip" style={color ? { "--mp-stats-tint": color } : undefined} onClick={onRemove} title={tr(`Filter „${text}“ entfernen`, `Remove filter "${text}"`)}>
      {Icon ? <Icon size={12} strokeWidth={2.4} /> : null}
      <span class="truncate">{text}</span>
      <X size={11} strokeWidth={2.6} />
    </button>
  );
}

export function Placeholder({ icon: Icon, title, children }: { icon?: LucideIcon; title: ComponentChildren; children?: ComponentChildren }) {
  return (
    <div class="mp-stats-placeholder">
      {Icon ? <Icon size={22} strokeWidth={1.7} /> : null}
      <b>{title}</b>
      {children ? <span>{children}</span> : null}
    </div>
  );
}

export function Loading({ label }: { label?: string }) {
  return (
    <div class="mp-stats-loading">
      <Spinner size={18} />
      <span>{label ?? tr("Wird geladen …", "Loading …")}</span>
    </div>
  );
}
