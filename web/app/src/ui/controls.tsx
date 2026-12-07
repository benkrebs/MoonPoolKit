// Design-system controls. Styling lives in styles/components.css (class names `mp-*`); keep markup minimal so panels
// compose them freely.

import type { ComponentChildren, JSX } from "preact";
import type { LucideIcon } from "lucide-preact";
import { parseAnsi, type AnsiStyle } from "../lib/ansi.ts";

type Variant = "default" | "primary" | "ghost" | "danger" | "subtle";
type Size = "sm" | "md";

export interface ButtonProps extends Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "size" | "icon" | "type"> {
  variant?: Variant;
  size?: Size;
  icon?: LucideIcon;
  busy?: boolean;
  type?: "button" | "submit" | "reset";
  disabled?: boolean;
  form?: string;
}

export function Button({ variant = "default", size = "md", icon: Icon, busy, children, class: cls, className, disabled, type = "button", ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      class={`mp-btn mp-btn--${variant} mp-btn--${size} ${busy ? "is-busy" : ""} ${cls ?? className ?? ""}`}
      disabled={disabled || busy}
      {...rest}
    >
      {busy ? <Spinner size={14} /> : Icon ? <Icon size={size === "sm" ? 14 : 16} strokeWidth={2} /> : null}
      {children !== undefined && children !== null && children !== false ? <span class="mp-btn__label">{children}</span> : null}
    </button>
  );
}

export interface IconButtonProps extends Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "icon" | "size"> {
  icon: LucideIcon;
  /** Required: tooltip + accessible name. */
  label: string;
  active?: boolean;
  size?: Size;
  variant?: Variant;
  disabled?: boolean;
  busy?: boolean;
}

export function IconButton({ icon: Icon, label, active, size = "md", variant = "ghost", class: cls, className, busy, disabled, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active === undefined ? undefined : active}
      class={`mp-iconbtn mp-iconbtn--${size} mp-btn--${variant} ${active ? "is-active" : ""} ${cls ?? className ?? ""}`}
      disabled={disabled || busy}
      {...rest}
    >
      {busy ? <Spinner size={size === "sm" ? 12 : 14} /> : <Icon size={size === "sm" ? 14 : 16} strokeWidth={2} />}
    </button>
  );
}

export function Spinner({ size = 16 }: { size?: number }) {
  return <span class="mp-spinner" style={{ width: `${size}px`, height: `${size}px` }} role="status" aria-label="…" />;
}

export interface InputProps extends Omit<JSX.InputHTMLAttributes<HTMLInputElement>, "icon" | "onInput" | "value" | "type"> {
  icon?: LucideIcon;
  value?: string;
  onValue?: (value: string) => void;
  type?: string;
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
}

export function Input({ icon: Icon, value, onValue, class: cls, className, ...rest }: InputProps) {
  return (
    <label class={`mp-input ${Icon ? "has-icon" : ""} ${cls ?? className ?? ""}`}>
      {Icon ? <Icon size={14} class="mp-input__icon" /> : null}
      <input value={value} onInput={(e) => onValue?.((e.currentTarget as HTMLInputElement).value)} {...rest} />
    </label>
  );
}

export interface TextAreaProps extends Omit<JSX.TextareaHTMLAttributes<HTMLTextAreaElement>, "onInput" | "value"> {
  value?: string;
  onValue?: (value: string) => void;
  rows?: number;
  placeholder?: string;
  disabled?: boolean;
}

export function TextArea({ value, onValue, class: cls, className, ...rest }: TextAreaProps) {
  return <textarea class={`mp-textarea ${cls ?? className ?? ""}`} value={value} onInput={(e) => onValue?.((e.currentTarget as HTMLTextAreaElement).value)} {...rest} />;
}

export interface SelectOption<T extends string> {
  value: T;
  label: string;
}

export function Select<T extends string>({ value, options, onValue, label, class: cls, disabled }: { value: T; options: SelectOption<T>[]; onValue: (v: T) => void; label?: string; class?: string; disabled?: boolean }) {
  return (
    <select class={`mp-select ${cls ?? ""}`} value={value} aria-label={label} title={label} disabled={disabled} onChange={(e) => onValue((e.currentTarget as HTMLSelectElement).value as T)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: ComponentChildren; disabled?: boolean }) {
  return (
    <label class={`mp-toggle ${disabled ? "is-disabled" : ""}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange((e.currentTarget as HTMLInputElement).checked)} />
      <span class="mp-toggle__track" aria-hidden="true">
        <span class="mp-toggle__thumb" />
      </span>
      {label ? <span class="mp-toggle__label">{label}</span> : null}
    </label>
  );
}

export function Checkbox({ checked, onChange, label, disabled, indeterminate }: { checked: boolean; onChange: (v: boolean) => void; label?: ComponentChildren; disabled?: boolean; indeterminate?: boolean }) {
  return (
    <label class="mp-check">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        ref={(el) => {
          if (el) el.indeterminate = !!indeterminate;
        }}
        onChange={(e) => onChange((e.currentTarget as HTMLInputElement).checked)}
      />
      {label ? <span>{label}</span> : null}
    </label>
  );
}

/** Segmented control (mutually exclusive buttons). */
export function Segmented<T extends string>({ value, options, onValue, size = "md" }: { value: T; options: { value: T; label: ComponentChildren; title?: string }[]; onValue: (v: T) => void; size?: Size }) {
  return (
    <div class={`mp-seg mp-seg--${size}`} role="tablist">
      {options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={o.value === value} title={o.title} class={o.value === value ? "is-on" : ""} onClick={() => onValue(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export type Tone = "neutral" | "accent" | "success" | "warning" | "danger" | "info" | "new";

export function Pill({ tone = "neutral", children, icon: Icon, title, onClick, active, class: cls }: { tone?: Tone; children?: ComponentChildren; icon?: LucideIcon; title?: string; onClick?: () => void; active?: boolean; class?: string }) {
  const Tag = onClick ? "button" : "span";
  return (
    <Tag type={onClick ? "button" : undefined} class={`mp-pill mp-pill--${tone} ${active ? "is-active" : ""} ${onClick ? "is-clickable" : ""} ${cls ?? ""}`} title={title} onClick={onClick}>
      {Icon ? <Icon size={12} strokeWidth={2.2} /> : null}
      {children}
    </Tag>
  );
}

export function StatusDot({ status, pulse }: { status?: string | null; pulse?: boolean }) {
  return <span class={`mp-dot mp-dot--${status || "unknown"} ${pulse ?? status === "working" ? "is-pulse" : ""}`} aria-hidden="true" />;
}

export function Kbd({ children }: { children: ComponentChildren }) {
  return <kbd class="mp-kbd">{children}</kbd>;
}

/** Usage bar 0…1 (quota windows, context). */
export function Meter({ value, tone, label }: { value: number | null | undefined; tone?: Tone; label?: string }) {
  const v = value === null || value === undefined || !Number.isFinite(value) ? 0 : Math.max(0, Math.min(1, value));
  const auto: Tone = v >= 0.9 ? "danger" : v >= 0.7 ? "warning" : "accent";
  return (
    <span class={`mp-meter mp-meter--${tone ?? auto}`} title={label} role="meter" aria-valuemin={0} aria-valuemax={1} aria-valuenow={v}>
      <span style={{ width: `${v * 100}%` }} />
    </span>
  );
}

function spanStyle(style: AnsiStyle): JSX.CSSProperties | undefined {
  const fg = style.inverse ? (style.bg ?? "var(--term-bg)") : style.fg;
  const bg = style.inverse ? (style.fg ?? "var(--term-fg)") : style.bg;
  if (!fg && !bg && !style.bold && !style.dim && !style.italic && !style.underline && !style.strike) return undefined;
  return {
    color: fg,
    background: bg,
    fontWeight: style.bold ? 700 : undefined,
    opacity: style.dim ? 0.65 : undefined,
    fontStyle: style.italic ? "italic" : undefined,
    textDecoration: [style.underline ? "underline" : "", style.strike ? "line-through" : ""].join(" ").trim() || undefined,
  };
}

/** ANSI-colored monospace lines (previews, logs). */
export function AnsiLines({ lines, class: cls }: { lines: string[]; class?: string }) {
  let carry: AnsiStyle = {};
  return (
    <pre class={`mp-ansi ${cls ?? ""}`}>
      {lines.map((line, i) => {
        const { spans, style } = parseAnsi(line, carry);
        carry = style;
        return (
          <div key={i} class="mp-ansi__line">
            {spans.length === 0 ? " " : spans.map((s, j) => <span key={j} style={spanStyle(s.style)}>{s.text}</span>)}
          </div>
        );
      })}
    </pre>
  );
}

/** Card-like section with optional title row and actions. */
export function Section({ title, icon: Icon, actions, children, class: cls }: { title?: ComponentChildren; icon?: LucideIcon; actions?: ComponentChildren; children?: ComponentChildren; class?: string }) {
  return (
    <section class={`mp-section ${cls ?? ""}`}>
      {title || actions ? (
        <header class="mp-section__head">
          {Icon ? <Icon size={14} /> : null}
          <h3>{title}</h3>
          <div class="mp-section__actions">{actions}</div>
        </header>
      ) : null}
      <div class="mp-section__body">{children}</div>
    </section>
  );
}

/** Horizontal toolbar at the top of a panel. */
export function Toolbar({ children, class: cls }: { children?: ComponentChildren; class?: string }) {
  return <div class={`mp-toolbar ${cls ?? ""}`}>{children}</div>;
}

export function Spacer() {
  return <span class="mp-spacer" />;
}

export function EmptyState({ icon: Icon, title, children, action }: { icon?: LucideIcon; title: ComponentChildren; children?: ComponentChildren; action?: ComponentChildren }) {
  return (
    <div class="mp-empty">
      {Icon ? (
        <div class="mp-empty__icon">
          <Icon size={28} strokeWidth={1.6} />
        </div>
      ) : null}
      <div class="mp-empty__title">{title}</div>
      {children ? <div class="mp-empty__text">{children}</div> : null}
      {action ? <div class="mp-empty__action">{action}</div> : null}
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    <div class="mp-error" role="alert">
      <span>{message}</span>
      {onRetry ? (
        <button type="button" class="mp-link" onClick={onRetry}>
          ↻
        </button>
      ) : null}
    </div>
  );
}

/** Panel body scaffold: optional toolbar, scrolling content, optional footer. */
export function PanelFrame({ toolbar, footer, children, scroll = true, class: cls }: { toolbar?: ComponentChildren; footer?: ComponentChildren; children?: ComponentChildren; scroll?: boolean; class?: string }) {
  return (
    <div class={`mp-panel ${cls ?? ""}`}>
      {toolbar}
      <div class={`mp-panel__body ${scroll ? "is-scroll" : ""}`}>{children}</div>
      {footer ? <div class="mp-panel__footer">{footer}</div> : null}
    </div>
  );
}
