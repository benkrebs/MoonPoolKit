// ⌘K / Ctrl+K: jump to panes, open panels, files and folders, run app actions.

import { signal } from "@preact/signals";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { LucideIcon } from "lucide-preact";
import { FileSearch, FolderOpen, Languages, LayoutTemplate, LogOut, Search, SquareTerminal } from "lucide-preact";
import { lang, setLang, tr } from "../i18n.ts";
import { allPanes, features, paneDir, paneTitle } from "../state/store.ts";
import { promptDialog } from "../ui/overlay.tsx";
import { openFile, openFolder, openPane } from "./actions.ts";
import { openPanel, resetLayout } from "./dock.tsx";
import { panelDefs } from "./panels.ts";

export const paletteOpen = signal(false);

interface Command {
  id: string;
  group: string;
  label: string;
  detail?: string;
  icon: LucideIcon;
  hint?: string;
  run: () => void;
}

let logoutHandler: () => void = () => {};

export function setLogoutHandler(fn: () => void): void {
  logoutHandler = fn;
}

function commands(): Command[] {
  const out: Command[] = [];
  for (const e of allPanes.value) {
    out.push({
      id: `pane:${e.session}|${e.pane.pane_id}`,
      group: tr("Panes", "Panes"),
      label: paneTitle(e),
      detail: [e.workspace?.label, paneDir(e.pane)].filter(Boolean).join(" · "),
      icon: SquareTerminal,
      hint: e.pane.agent ? `${e.pane.agent} · ${e.pane.agent_status ?? ""}` : undefined,
      run: () => openPane({ session: e.session, paneId: e.pane.pane_id }),
    });
  }
  for (const d of panelDefs()) {
    if (!d.menu || (d.feature && !features.value.has(d.feature))) continue;
    out.push({ id: `panel:${d.kind}`, group: tr("Panels", "Panels"), label: d.menu.label(), detail: d.menu.description?.(), icon: d.icon, run: () => openPanel(d.kind, undefined, { newInstance: !d.singleton }) });
  }
  out.push(
    {
      id: "open-file",
      group: tr("Aktionen", "Actions"),
      label: tr("Datei öffnen…", "Open file…"),
      icon: FileSearch,
      run: async () => {
        const path = await promptDialog({ title: tr("Datei öffnen", "Open file"), placeholder: "~/dev/projekt/README.md" });
        if (path) openFile(path.trim());
      },
    },
    {
      id: "open-folder",
      group: tr("Aktionen", "Actions"),
      label: tr("Ordner öffnen…", "Open folder…"),
      icon: FolderOpen,
      run: async () => {
        const path = await promptDialog({ title: tr("Ordner öffnen", "Open folder"), placeholder: "~/dev/projekt" });
        if (path) openFolder(path.trim());
      },
    },
    { id: "reset-layout", group: tr("Aktionen", "Actions"), label: tr("Layout zurücksetzen", "Reset layout"), icon: LayoutTemplate, run: resetLayout },
    { id: "lang", group: tr("Aktionen", "Actions"), label: lang.value === "de" ? "Switch to English" : "Auf Deutsch umstellen", icon: Languages, run: () => setLang(lang.value === "de" ? "en" : "de") },
    { id: "logout", group: tr("Aktionen", "Actions"), label: tr("Abmelden", "Sign out"), icon: LogOut, run: () => logoutHandler() },
  );
  return out;
}

/** Match quality: every term must occur; hits in the label weigh more than hits in detail/hint, word starts more. */
function score(cmd: Command, terms: string[]): number {
  const label = cmd.label.toLowerCase();
  const rest = `${cmd.detail ?? ""} ${cmd.hint ?? ""}`.toLowerCase();
  let s = 0;
  for (const t of terms) {
    const inLabel = label.indexOf(t);
    const hay = inLabel >= 0 ? label : rest;
    const i = inLabel >= 0 ? inLabel : rest.indexOf(t);
    if (i < 0) return -1;
    const start = i === 0 ? 3 : hay[i - 1] === " " || hay[i - 1] === "/" ? 2 : 1;
    s += inLabel >= 0 ? start + 4 : start;
  }
  return s;
}

export function CommandPalette() {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const open = paletteOpen.value;

  useEffect(() => {
    if (open) {
      setQuery("");
      setIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  const results = useMemo(() => {
    if (!open) return [];
    const all = commands();
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return all;
    return all
      .map((c) => ({ c, s: score(c, terms) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .map((x) => x.c);
  }, [open, query, allPanes.value]);

  useEffect(() => {
    listRef.current?.querySelector(".is-active")?.scrollIntoView({ block: "nearest" });
  }, [index]);

  if (!open) return null;
  const close = (): void => {
    paletteOpen.value = false;
  };
  const run = (c: Command | undefined): void => {
    if (!c) return;
    close();
    c.run();
  };
  let lastGroup = "";
  return (
    <div class="mp-palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div class="mp-palette" role="dialog" aria-modal="true" aria-label={tr("Befehle", "Commands")}>
        <div class="mp-palette__input">
          <Search size={18} class="muted" />
          <input
            ref={inputRef}
            value={query}
            placeholder={tr("Pane, Panel oder Aktion suchen…", "Search panes, panels or actions…")}
            onInput={(e) => {
              setQuery(e.currentTarget.value);
              setIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") close();
              else if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex((i) => Math.min(results.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                run(results[index]);
              }
            }}
          />
        </div>
        <div class="mp-palette__list" ref={listRef}>
          {results.length === 0 ? <div class="mp-palette__group">{tr("Keine Treffer", "No results")}</div> : null}
          {results.map((c, i) => {
            const header = c.group !== lastGroup ? <div class="mp-palette__group">{c.group}</div> : null;
            lastGroup = c.group;
            return (
              <>
                {header}
                <div key={c.id} class={`mp-palette__item ${i === index ? "is-active" : ""}`} onMouseMove={() => setIndex(i)} onClick={() => run(c)}>
                  <c.icon size={16} />
                  <div class="col" style={{ gap: 0 }}>
                    <span class="truncate">{c.label}</span>
                    {c.detail ? <span class="faint truncate" style={{ fontSize: "var(--fs-xs)" }}>{c.detail}</span> : null}
                  </div>
                  {c.hint ? <span class="hint">{c.hint}</span> : null}
                </div>
              </>
            );
          })}
        </div>
      </div>
    </div>
  );
}
