// Special-key bar (iOS KeyBar): herdr key names, sticky ⌃, auto-repeat for arrows and ⌫. Keys fire on pointer down
// so the composer / terminal keeps the focus.

import { useEffect, useRef } from "preact/hooks";
import { tr } from "../../i18n.ts";
import type { TerminalInput } from "../../lib/terminal-input.ts";

interface KeyDef {
  id: string;
  label: string;
  title: string;
  /** null = the sticky ⌃ modifier. */
  input: TerminalInput | null;
  repeats?: boolean;
  /** Visual group break before this key. */
  gap?: boolean;
}

const named = (name: string, label: string, title: string, extra: Partial<KeyDef> = {}): KeyDef => ({ id: name, label, title, input: { keys: [name] }, ...extra });
const text = (id: string, value: string, label = value, title = value, extra: Partial<KeyDef> = {}): KeyDef => ({ id, label, title, input: { text: value }, ...extra });

function keys(): KeyDef[] {
  return [
    named("esc", "esc", tr("Escape", "Escape")),
    named("tab", "⇥", tr("Tab", "Tab")),
    named("shift+tab", "⇧⇥", tr("Umschalt-Tab", "Shift-Tab")),
    { id: "ctrl", label: "⌃", title: tr("Control (für die nächste Taste)", "Control (for the next key)"), input: null },
    named("ctrl+c", "⌃C", tr("Control-C (abbrechen)", "Control-C (interrupt)")),
    named("ctrl+d", "⌃D", tr("Control-D", "Control-D")),
    named("ctrl+l", "⌃L", tr("Control-L (Bildschirm leeren)", "Control-L (clear)")),
    named("ctrl+r", "⌃R", tr("Control-R (Verlauf suchen)", "Control-R (history search)")),
    named("left", "←", tr("Pfeil links", "Left"), { repeats: true, gap: true }),
    named("up", "↑", tr("Pfeil hoch", "Up"), { repeats: true }),
    named("down", "↓", tr("Pfeil runter", "Down"), { repeats: true }),
    named("right", "→", tr("Pfeil rechts", "Right"), { repeats: true }),
    named("backspace", "⌫", tr("Löschen", "Backspace"), { repeats: true }),
    named("enter", "⏎", tr("Return", "Return")),
    text("1", "1", "1", "1", { gap: true }),
    text("2", "2"),
    text("3", "3"),
    text("y", "y"),
    text("n", "n"),
    text("slash", "/", "/", tr("Schrägstrich", "Slash")),
    text("tilde", "~", "~", tr("Tilde", "Tilde")),
    text("pipe", "|", "|", tr("Senkrechter Strich", "Pipe")),
    text("space", " ", "␣", tr("Leerzeichen", "Space")),
  ];
}

const REPEAT_DELAY_MS = 350;
const REPEAT_INTERVAL_MS = 60;

export function KeyBar({ ctrl, onToggleCtrl, onKey }: { ctrl: boolean; onToggleCtrl: () => void; onKey: (input: TerminalInput) => void }) {
  const timers = useRef<{ delay: number; interval: number }>({ delay: 0, interval: 0 });
  const onKeyRef = useRef(onKey);
  onKeyRef.current = onKey;
  const stop = (): void => {
    clearTimeout(timers.current.delay);
    clearInterval(timers.current.interval);
  };
  useEffect(() => stop, []);
  return (
    <div class="mp-terminal-keys" role="toolbar" aria-label={tr("Sondertasten", "Special keys")}>
      {keys().map((k) => (
        <button
          key={k.id}
          type="button"
          class={`mp-terminal-key ${k.gap ? "has-gap" : ""} ${k.input === null && ctrl ? "is-on" : ""} ${k.label.length > 2 ? "is-wide" : ""}`}
          title={k.title}
          aria-label={k.title}
          aria-pressed={k.input === null ? ctrl : undefined}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            if (k.input === null) {
              onToggleCtrl();
              return;
            }
            const input = k.input;
            onKeyRef.current(input);
            if (!k.repeats) return;
            stop();
            timers.current.delay = window.setTimeout(() => {
              timers.current.interval = window.setInterval(() => onKeyRef.current(input), REPEAT_INTERVAL_MS);
            }, REPEAT_DELAY_MS);
          }}
          onPointerUp={stop}
          onPointerCancel={stop}
          onPointerLeave={stop}
          onClick={(e) => {
            // Keyboard activation (Enter/Space on a focused key); pointer presses already fired.
            if (e.detail !== 0) return;
            if (k.input === null) onToggleCtrl();
            else onKeyRef.current(k.input);
          }}
        >
          {k.label}
        </button>
      ))}
    </div>
  );
}
