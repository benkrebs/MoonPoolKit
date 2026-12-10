// Snippet library (iOS R5.5): texts inserted into or sent to the active pane. Synced through the gateway with the iOS
// app and the Mac app when the gateway supports it (state/snippets.ts), otherwise stored in this browser.

import "./snippets.css";
import { ClipboardList, ClipboardPaste, Cloud, CloudOff, Copy, CornerDownLeft, Ellipsis, Pencil, Pin, PinOff, Plus, Search, TextCursorInput, Trash2 } from "lucide-preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { sendInput, sendPrompt } from "../../api/socket.ts";
import type { PaneRef } from "../../api/types.ts";
import { tr, fmtRelative } from "../../i18n.ts";
import { displayTitle, filterSnippets, sortSnippets, type Snippet } from "../../lib/snippets-model.ts";
import { addSnippet, recordSnippetUse, removeSnippet, snippets as library, snippetSync, updateSnippet } from "../../state/snippets.ts";
import { agentStatus, paneFolder, baseName } from "../../lib/spaces-model.ts";
import { paneInputHandler } from "../../lib/terminal-bridge.ts";
import { pasteSafe } from "../../lib/terminal-input.ts";
import { definePanel, type PanelProps } from "../../shell/panels.ts";
import { activePane, findPane, paneKey, paneTitle } from "../../state/store.ts";
import { Button, Checkbox, EmptyState, IconButton, Input, PanelFrame, StatusDot, TextArea, Toolbar } from "../../ui/controls.tsx";
import { useNow } from "../../ui/hooks.ts";
import { DialogFrame, confirmDialog, openDialog, openMenu, toast } from "../../ui/overlay.tsx";

type Params = Record<string, never>;

interface Draft {
  title: string;
  content: string;
  pinned: boolean;
}

function SnippetEditor({ initial, isNew, close }: { initial: Draft; isNew: boolean; close: (d: Draft | undefined) => void }) {
  const [draft, setDraft] = useState(initial);
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    contentRef.current?.querySelector("textarea")?.focus();
  }, []);
  const valid = draft.content.trim() !== "";
  const save = (): void => {
    if (valid) close(draft);
  };
  return (
    <DialogFrame
      title={isNew ? tr("Neues Snippet", "New snippet") : tr("Snippet bearbeiten", "Edit snippet")}
      icon={ClipboardList}
      onClose={() => close(undefined)}
      footer={
        <>
          <span class="mp-snippets-hint faint">
            ⌘/Ctrl + Enter {tr("speichert", "saves")}
          </span>
          <Button variant="ghost" onClick={() => close(undefined)}>
            {tr("Abbrechen", "Cancel")}
          </Button>
          <Button variant="primary" disabled={!valid} onClick={save}>
            {tr("Speichern", "Save")}
          </Button>
        </>
      }
    >
      <div
        class="mp-snippets-editor"
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            save();
          }
        }}
      >
        <Input value={draft.title} placeholder={tr("Titel (optional)", "Title (optional)")} onValue={(title) => setDraft({ ...draft, title })} />
        <div ref={contentRef}>
          <TextArea class="mp-snippets-editor__content" rows={10} value={draft.content} placeholder={tr("Text des Snippets", "Snippet text")} onValue={(content) => setDraft({ ...draft, content })} />
        </div>
        <Checkbox checked={draft.pinned} onChange={(pinned) => setDraft({ ...draft, pinned })} label={tr("Angepinnt (immer oben)", "Pinned (always on top)")} />
      </div>
    </DialogFrame>
  );
}

function editSnippet(initial: Draft, isNew: boolean): Promise<Draft | undefined> {
  return openDialog<Draft>((close) => <SnippetEditor initial={initial} isNew={isNew} close={close} />, { wide: true });
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(tr("Kopiert.", "Copied."), "success");
  } catch {
    toast(tr("Kopieren nicht möglich.", "Copy failed."), "error");
  }
}

/** Delivers a snippet to a pane: through its open terminal (composer/live) or directly via the gateway. */
async function deliver(ref: PaneRef, text: string, mode: "insert" | "send"): Promise<void> {
  const handler = paneInputHandler(paneKey(ref));
  if (handler) {
    if (mode === "insert") handler.insert(text);
    else await handler.send(text);
    return;
  }
  if (mode === "insert") {
    await sendInput(ref.session, ref.paneId, { text: pasteSafe(text) });
    return;
  }
  const pane = findPane(ref)?.pane;
  const status = pane ? agentStatus(pane) : null;
  if (status !== null && status !== "blocked") await sendPrompt(ref.session, ref.paneId, text);
  else await sendInput(ref.session, ref.paneId, { text: `${pasteSafe(text)}\r` });
}

/** Where the library lives: gateway (shared with app and Mac) or only this browser. */
function SyncBadge() {
  const state = snippetSync.value;
  const shared = state === "synced" || state === "syncing";
  const label =
    state === "error"
      ? tr("Abgleich fehlgeschlagen – lokal gespeichert", "Sync failed – saved locally")
      : shared
        ? tr("Mit App und Mac geteilt", "Shared with app and Mac")
        : tr("Nur in diesem Browser", "Only in this browser");
  const title = shared
    ? tr("Die Snippets liegen auf dem Gateway und sind in der iOS-App, im Mac-Programm und in MoonPool Web gleich.", "The snippets live on the gateway and are the same in the iOS app, the Mac app and MoonPool Web.")
    : tr("Der Gateway unterstützt das Teilen von Snippets noch nicht (Gateway aktualisieren) oder ist nicht verbunden.", "The gateway does not support shared snippets yet (update it) or is not connected.");
  return (
    <span class={`mp-snippets-sync is-${state}`} title={title}>
      {shared ? <Cloud size={12} /> : <CloudOff size={12} />}
      {label}
    </span>
  );
}

function Panel(_props: PanelProps<Params>) {
  const snippets = library.value;
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const searchRef = useRef<HTMLDivElement>(null);
  const now = useNow(60_000);

  const shown = useMemo(() => filterSnippets(sortSnippets(snippets), query), [snippets, query]);
  const target = activePane.value;
  const targetEntry = findPane(target);

  const create = async (content = ""): Promise<void> => {
    const draft = await editSnippet({ title: "", content, pinned: false }, true);
    if (!draft) return;
    const s = addSnippet(draft.content, draft.title.trim(), draft.pinned);
    setSelected(s.id);
  };

  const fromClipboard = async (): Promise<void> => {
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      toast(tr("Kein Zugriff auf die Zwischenablage.", "No clipboard access."), "error");
      return;
    }
    if (!text.trim()) {
      toast(tr("Die Zwischenablage enthält keinen Text.", "The clipboard contains no text."), "info");
      return;
    }
    await create(text);
  };

  const edit = async (s: Snippet): Promise<void> => {
    const draft = await editSnippet({ title: s.title, content: s.content, pinned: s.pinned }, false);
    if (!draft) return;
    updateSnippet(s.id, { title: draft.title.trim(), content: draft.content, pinned: draft.pinned });
  };

  const togglePin = (s: Snippet): void => updateSnippet(s.id, { pinned: !s.pinned });

  const remove = async (s: Snippet): Promise<void> => {
    const ok = await confirmDialog({
      title: tr("Snippet löschen?", "Delete snippet?"),
      message: displayTitle(s) || tr("Ohne Titel", "Untitled"),
      confirm: tr("Löschen", "Delete"),
      danger: true,
    });
    if (ok) removeSnippet(s.id);
  };

  const use = async (s: Snippet, mode: "insert" | "send"): Promise<void> => {
    const ref = activePane.value;
    if (!ref || !findPane(ref)) {
      toast(tr("Kein aktives Pane – wähle eines in Spaces oder öffne ein Terminal.", "No active pane – pick one in Spaces or open a terminal."), "info");
      return;
    }
    try {
      await deliver(ref, s.content, mode);
      recordSnippetUse(s.id);
    } catch (e) {
      toast(e, "error");
    }
  };

  const menu = (s: Snippet, anchor: HTMLElement | MouseEvent): void =>
    openMenu(anchor, [
      { label: tr("Einfügen", "Insert"), icon: TextCursorInput, hint: "Enter", disabled: !targetEntry, onSelect: () => void use(s, "insert") },
      { label: tr("Senden", "Send"), icon: CornerDownLeft, hint: "⇧Enter", disabled: !targetEntry, onSelect: () => void use(s, "send") },
      { label: tr("Bearbeiten", "Edit"), icon: Pencil, separator: true, hint: "E", onSelect: () => void edit(s) },
      { label: tr("Kopieren", "Copy"), icon: Copy, hint: "C", onSelect: () => void copyText(s.content) },
      { label: s.pinned ? tr("Lösen", "Unpin") : tr("Anpinnen", "Pin"), icon: s.pinned ? PinOff : Pin, hint: "P", onSelect: () => togglePin(s) },
      { label: tr("Löschen", "Delete"), icon: Trash2, danger: true, separator: true, hint: "⌫", onSelect: () => void remove(s) },
    ]);

  const onListKey = (e: KeyboardEvent): void => {
    if ((e.target as HTMLElement).closest("input, textarea")) return;
    const i = shown.findIndex((s) => s.id === selected);
    const cur = shown[i];
    const move = (d: number): void => {
      const next = shown[Math.max(0, Math.min(shown.length - 1, (i < 0 ? -1 : i) + d))];
      if (next) {
        setSelected(next.id);
        document.getElementById(`mp-snippet-${next.id}`)?.scrollIntoView({ block: "nearest" });
      }
    };
    if (e.key === "ArrowDown") move(1);
    else if (e.key === "ArrowUp") move(-1);
    else if (e.key === "/" ) searchRef.current?.querySelector("input")?.focus();
    else if (!cur) return;
    else if (e.key === "Enter") void use(cur, e.shiftKey ? "send" : "insert");
    else if (e.key === "Delete" || e.key === "Backspace") void remove(cur);
    else if (e.key === "e") void edit(cur);
    else if (e.key === "p") togglePin(cur);
    else if (e.key === "c") void copyText(cur.content);
    else return;
    e.preventDefault();
  };

  const toolbar = (
    <Toolbar class="mp-snippets-toolbar">
      <div ref={searchRef} class="grow mp-snippets-search">
        <Input
          icon={Search}
          value={query}
          placeholder={tr("Snippets durchsuchen", "Search snippets")}
          onValue={setQuery}
          onKeyDown={(e: KeyboardEvent) => {
            if (e.key === "Escape") setQuery("");
            if (e.key === "Enter" && shown[0]) void use(shown[0], e.shiftKey ? "send" : "insert");
          }}
        />
      </div>
      <IconButton icon={ClipboardPaste} label={tr("Aus Zwischenablage", "From clipboard")} onClick={() => void fromClipboard()} />
      <IconButton icon={Plus} label={tr("Neues Snippet", "New snippet")} variant="primary" onClick={() => void create()} />
    </Toolbar>
  );

  const footer = (
    <div class="mp-snippets-target">
      {targetEntry ? (
        <>
          <StatusDot status={targetEntry.pane.agent ? targetEntry.pane.agent_status : "idle"} />
          <span class="faint">{tr("Ziel:", "Target:")}</span>
          <span class="truncate">{paneTitle(targetEntry)}</span>
          <span class="faint truncate">{baseName(paneFolder(targetEntry.pane))}</span>
        </>
      ) : (
        <span class="faint">{tr("Kein aktives Pane – Einfügen/Senden deaktiviert", "No active pane – insert/send disabled")}</span>
      )}
      <span class="mp-spacer" />
      <SyncBadge />
    </div>
  );

  return (
    <PanelFrame toolbar={toolbar} footer={footer} class="mp-snippets">
      {snippets.length === 0 ? (
        <EmptyState
          icon={ClipboardList}
          title={tr("Noch keine Snippets", "No snippets yet")}
          action={
            <div class="row">
              <Button icon={Plus} variant="primary" onClick={() => void create()}>
                {tr("Neues Snippet", "New snippet")}
              </Button>
              <Button icon={ClipboardPaste} onClick={() => void fromClipboard()}>
                {tr("Aus Zwischenablage", "From clipboard")}
              </Button>
            </div>
          }
        >
          {tr("Häufige Prompts und Befehle sammeln und mit einem Klick ins aktive Pane einfügen.", "Collect frequent prompts and commands and insert them into the active pane with one click.")}
        </EmptyState>
      ) : shown.length === 0 ? (
        <EmptyState icon={Search} title={tr("Keine Treffer", "No matches")}>
          {tr(`Für „${query}“ gibt es kein Snippet.`, `No snippet matches “${query}”.`)}
        </EmptyState>
      ) : (
        <div class="mp-snippets-list" tabIndex={0} onKeyDown={onListKey} role="listbox" aria-label={tr("Snippets", "Snippets")}>
          {shown.map((s) => {
            const title = displayTitle(s);
            const showBody = s.title.trim() !== "" || s.content.includes("\n");
            return (
              <div
                key={s.id}
                id={`mp-snippet-${s.id}`}
                role="option"
                aria-selected={selected === s.id}
                class={`mp-snippets-card ${selected === s.id ? "is-selected" : ""} ${s.pinned ? "is-pinned" : ""}`}
                onClick={() => setSelected(s.id)}
                onDblClick={() => void use(s, "insert")}
                onContextMenu={(e) => {
                  setSelected(s.id);
                  menu(s, e);
                }}
              >
                <div class="mp-snippets-card__head">
                  {s.pinned ? <Pin size={12} class="mp-snippets-pin" /> : null}
                  <span class="mp-snippets-card__title truncate">{title || tr("Ohne Titel", "Untitled")}</span>
                  <span class="faint mp-snippets-card__meta">{s.lastUsedAt ? fmtRelative(s.lastUsedAt, now) : ""}</span>
                  <IconButton
                    size="sm"
                    icon={Ellipsis}
                    label={tr("Aktionen", "Actions")}
                    onClick={(e: MouseEvent) => {
                      e.stopPropagation();
                      setSelected(s.id);
                      menu(s, e.currentTarget as HTMLElement);
                    }}
                  />
                </div>
                {showBody ? <pre class="mp-snippets-card__body">{s.content}</pre> : null}
                <div class="mp-snippets-card__actions">
                  <Button
                    size="sm"
                    icon={TextCursorInput}
                    disabled={!targetEntry}
                    title={tr("Ins aktive Pane einfügen (ohne Enter)", "Insert into the active pane (no Enter)")}
                    onClick={(e: MouseEvent) => {
                      e.stopPropagation();
                      void use(s, "insert");
                    }}
                  >
                    {tr("Einfügen", "Insert")}
                  </Button>
                  <Button
                    size="sm"
                    variant="subtle"
                    icon={CornerDownLeft}
                    disabled={!targetEntry}
                    title={tr("Senden (mit Enter, bei Agents als Prompt)", "Send (with Enter, as prompt for agents)")}
                    onClick={(e: MouseEvent) => {
                      e.stopPropagation();
                      void use(s, "send");
                    }}
                  >
                    {tr("Senden", "Send")}
                  </Button>
                  <span class="mp-spacer" />
                  <IconButton
                    size="sm"
                    icon={s.pinned ? PinOff : Pin}
                    label={s.pinned ? tr("Lösen", "Unpin") : tr("Anpinnen", "Pin")}
                    active={s.pinned}
                    onClick={(e: MouseEvent) => {
                      e.stopPropagation();
                      togglePin(s);
                    }}
                  />
                  <IconButton
                    size="sm"
                    icon={Pencil}
                    label={tr("Bearbeiten", "Edit")}
                    onClick={(e: MouseEvent) => {
                      e.stopPropagation();
                      void edit(s);
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </PanelFrame>
  );
}

definePanel<Params>({
  kind: "snippets",
  title: () => tr("Snippets", "Snippets"),
  icon: ClipboardList,
  component: Panel,
  placement: "right",
  singleton: true,
  minimumWidth: 260,
  initialWidth: 340,
  menu: {
    group: "work",
    order: 40,
    label: () => tr("Snippets", "Snippets"),
    description: () => tr("Textbausteine ins aktive Pane einfügen", "Insert text snippets into the active pane"),
  },
});
