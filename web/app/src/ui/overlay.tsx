// App-wide overlays: toasts, modal dialogs (confirm / prompt / custom) and dropdown menus. All are rendered by
// <OverlayHost/> mounted once in the workbench, so panels just call the functions.

import { signal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { LucideIcon } from "lucide-preact";
import { AlertTriangle, Check, Info, X } from "lucide-preact";
import { tr } from "../i18n.ts";
import { Button } from "./controls.tsx";

// ---- toasts ---------------------------------------------------------------------------------

export type ToastKind = "info" | "success" | "error";

interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

const toasts = signal<ToastItem[]>([]);
let toastId = 1;

export function toast(message: unknown, kind: ToastKind = "info", ms = kind === "error" ? 6000 : 3500): void {
  const text = message instanceof Error ? message.message : String(message);
  const id = toastId++;
  toasts.value = [...toasts.value.slice(-4), { id, kind, message: text }];
  window.setTimeout(() => {
    toasts.value = toasts.value.filter((t) => t.id !== id);
  }, ms);
}

/** Runs `fn`, shows a toast on failure (and on success when `success` is given); returns the result or undefined. */
export async function attempt<T>(fn: () => Promise<T>, success?: string): Promise<T | undefined> {
  try {
    const result = await fn();
    if (success) toast(success, "success");
    return result;
  } catch (e) {
    toast(e, "error");
    return undefined;
  }
}

// ---- dialogs --------------------------------------------------------------------------------

interface DialogState {
  id: number;
  render: (close: (value: unknown) => void) => ComponentChildren;
  resolve: (value: unknown) => void;
  wide?: boolean;
}

const dialogs = signal<DialogState[]>([]);
let dialogId = 1;

/** Opens a modal; `render` gets `close(value)`. Resolves with the value (undefined on Escape/backdrop). */
export function openDialog<T>(render: (close: (value: T | undefined) => void) => ComponentChildren, opts: { wide?: boolean } = {}): Promise<T | undefined> {
  const { promise, resolve } = Promise.withResolvers<T | undefined>();
  const id = dialogId++;
  const close = (value: unknown): void => {
    dialogs.value = dialogs.value.filter((d) => d.id !== id);
    resolve(value as T | undefined);
  };
  dialogs.value = [...dialogs.value, { id, render: render as DialogState["render"], resolve: close, wide: opts.wide }];
  return promise;
}

export function DialogFrame({ title, icon: Icon, children, footer, onClose }: { title: ComponentChildren; icon?: LucideIcon; children?: ComponentChildren; footer?: ComponentChildren; onClose?: () => void }) {
  return (
    <div class="mp-dialog__frame">
      <header class="mp-dialog__head">
        {Icon ? <Icon size={16} /> : null}
        <h2>{title}</h2>
        {onClose ? (
          <button type="button" class="mp-iconbtn mp-iconbtn--sm mp-btn--ghost" aria-label={tr("Schließen", "Close")} onClick={onClose}>
            <X size={14} />
          </button>
        ) : null}
      </header>
      <div class="mp-dialog__body">{children}</div>
      {footer ? <footer class="mp-dialog__foot">{footer}</footer> : null}
    </div>
  );
}

export function confirmDialog(opts: { title: string; message?: ComponentChildren; confirm?: string; danger?: boolean }): Promise<boolean> {
  return openDialog<boolean>((close) => (
    <DialogFrame
      title={opts.title}
      icon={opts.danger ? AlertTriangle : Info}
      onClose={() => close(false)}
      footer={
        <>
          <Button variant="ghost" onClick={() => close(false)}>
            {tr("Abbrechen", "Cancel")}
          </Button>
          <Button variant={opts.danger ? "danger" : "primary"} autoFocus onClick={() => close(true)}>
            {opts.confirm ?? tr("OK", "OK")}
          </Button>
        </>
      }
    >
      {opts.message ? <div class="mp-dialog__message">{opts.message}</div> : null}
    </DialogFrame>
  )).then((v) => v === true);
}

function PromptBody({ initial, placeholder, multiline, onSubmit }: { initial: string; placeholder?: string; multiline?: boolean; onSubmit: (v: string) => void }) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <form
      id="mp-prompt-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(value);
      }}
    >
      {multiline ? (
        <textarea ref={ref} class="mp-textarea" rows={6} value={value} placeholder={placeholder} onInput={(e) => setValue(e.currentTarget.value)} />
      ) : (
        <label class="mp-input">
          <input ref={ref} value={value} placeholder={placeholder} onInput={(e) => setValue(e.currentTarget.value)} />
        </label>
      )}
    </form>
  );
}

export function promptDialog(opts: { title: string; message?: ComponentChildren; initial?: string; placeholder?: string; confirm?: string; multiline?: boolean }): Promise<string | undefined> {
  return openDialog<string>((close) => (
    <DialogFrame
      title={opts.title}
      onClose={() => close(undefined)}
      footer={
        <>
          <Button variant="ghost" onClick={() => close(undefined)}>
            {tr("Abbrechen", "Cancel")}
          </Button>
          <Button variant="primary" type="submit" form="mp-prompt-form">
            {opts.confirm ?? tr("OK", "OK")}
          </Button>
        </>
      }
    >
      {opts.message ? <div class="mp-dialog__message">{opts.message}</div> : null}
      <PromptBody initial={opts.initial ?? ""} placeholder={opts.placeholder} multiline={opts.multiline} onSubmit={(v) => close(v)} />
    </DialogFrame>
  ));
}

// ---- menus ----------------------------------------------------------------------------------

export interface MenuItem {
  label: string;
  icon?: LucideIcon;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  onSelect?: () => void;
  /** Renders a separator before this item. */
  separator?: boolean;
}

interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
  /** Align the menu's right edge to x (anchor at the right). */
  alignRight?: boolean;
}

const menu = signal<MenuState | null>(null);

/** Opens a menu below `anchor` (an element) or at a mouse event position (context menu). */
export function openMenu(anchor: HTMLElement | MouseEvent, items: MenuItem[], opts: { alignRight?: boolean } = {}): void {
  if (anchor instanceof MouseEvent) {
    anchor.preventDefault();
    menu.value = { x: anchor.clientX, y: anchor.clientY, items };
    return;
  }
  const r = anchor.getBoundingClientRect();
  menu.value = { x: opts.alignRight ? r.right : r.left, y: r.bottom + 4, items, alignRight: opts.alignRight };
}

function MenuView({ state }: { state: MenuState }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: state.x, top: state.y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = state.alignRight ? state.x - w : state.x;
    let top = state.y;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    if (top + h > window.innerHeight - 8) top = Math.max(8, state.y - h - 8);
    setPos({ left, top });
    el.querySelector<HTMLButtonElement>("button:not([disabled])")?.focus();
  }, [state]);
  const close = (): void => {
    menu.value = null;
  };
  return (
    <div class="mp-menu-backdrop" onMouseDown={close} onContextMenu={(e) => (e.preventDefault(), close())}>
      <div
        ref={ref}
        class="mp-menu"
        role="menu"
        style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") close();
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button:not([disabled])") ?? [])];
            const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
            buttons[(i + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
          }
        }}
      >
        {state.items.map((item, i) => (
          <>
            {item.separator && i > 0 ? <div class="mp-menu__sep" role="separator" /> : null}
            <button
              key={i}
              type="button"
              role="menuitem"
              class={`mp-menu__item ${item.danger ? "is-danger" : ""}`}
              disabled={item.disabled}
              onClick={() => {
                close();
                item.onSelect?.();
              }}
            >
              <span class="mp-menu__icon">{item.checked ? <Check size={14} /> : item.icon ? <item.icon size={14} /> : null}</span>
              <span class="mp-menu__label">{item.label}</span>
              {item.hint ? <span class="mp-menu__hint">{item.hint}</span> : null}
            </button>
          </>
        ))}
      </div>
    </div>
  );
}

// ---- host -----------------------------------------------------------------------------------

const TOAST_ICONS: Record<ToastKind, LucideIcon> = { info: Info, success: Check, error: AlertTriangle };

export function OverlayHost() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      const top = dialogs.value.at(-1);
      if (top) {
        e.stopPropagation();
        top.resolve(undefined);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return (
    <>
      {dialogs.value.map((d) => (
        <div key={d.id} class="mp-dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && d.resolve(undefined)}>
          <div class={`mp-dialog ${d.wide ? "is-wide" : ""}`} role="dialog" aria-modal="true">
            {d.render(d.resolve)}
          </div>
        </div>
      ))}
      {menu.value ? <MenuView state={menu.value} /> : null}
      <div class="mp-toasts" aria-live="polite">
        {toasts.value.map((t) => {
          const Icon = TOAST_ICONS[t.kind];
          return (
            <div key={t.id} class={`mp-toast mp-toast--${t.kind}`}>
              <Icon size={16} />
              <span>{t.message}</span>
            </div>
          );
        })}
      </div>
    </>
  );
}
