// Snippet picker next to the terminal input: search the browser's snippet library and insert a snippet into the input
// or send it straight away. Same storage as the snippets panel (`moonpool.web.snippets`).

import { ClipboardList, CornerDownLeft, Search, Settings2, TextCursorInput } from "lucide-preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { tr } from "../../i18n.ts";
import { displayTitle, filterSnippets, markUsed, sanitizeSnippets, sortSnippets, type Snippet } from "../../lib/snippets-model.ts";
import { openPanel, PANEL } from "../../shell/actions.ts";
import { Button, EmptyState, IconButton, Input } from "../../ui/controls.tsx";
import { DialogFrame, openDialog } from "../../ui/overlay.tsx";

const STORAGE_KEY = "moonpool.web.snippets";

export type SnippetAction = "insert" | "send";

function loadSnippets(): Snippet[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw === null ? [] : sanitizeSnippets(JSON.parse(raw));
  } catch {
    return [];
  }
}

function recordUse(id: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(markUsed(loadSnippets(), id)));
  } catch {
    // storage full / disabled
  }
}

interface Choice {
  snippet: Snippet;
  action: SnippetAction;
}

function Picker({ close }: { close: (c: Choice | "manage" | undefined) => void }) {
  const snippets = useMemo(() => sortSnippets(loadSnippets()), []);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const shown = useMemo(() => filterSnippets(snippets, query), [snippets, query]);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    rootRef.current?.querySelector("input")?.focus();
  }, []);
  useEffect(() => setIndex(0), [query]);

  const choose = (snippet: Snippet | undefined, action: SnippetAction): void => {
    if (snippet) close({ snippet, action });
  };

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex((i) => Math.min(shown.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      // Enter inserts, ⌘/Ctrl+Enter sends.
      choose(shown[index], e.metaKey || e.ctrlKey ? "send" : "insert");
    }
  };

  return (
    <DialogFrame
      title={tr("Snippet einfügen", "Insert snippet")}
      icon={ClipboardList}
      onClose={() => close(undefined)}
      footer={
        <>
          <span class="mp-snippet-picker__hint faint">
            Enter {tr("einfügen", "insert")} · ⌘/Ctrl + Enter {tr("senden", "send")}
          </span>
          <Button variant="ghost" icon={Settings2} onClick={() => close("manage")}>
            {tr("Snippets verwalten", "Manage snippets")}
          </Button>
        </>
      }
    >
      <div ref={rootRef} class="mp-snippet-picker" onKeyDown={onKey}>
        <Input icon={Search} value={query} placeholder={tr("Snippets durchsuchen", "Search snippets")} onValue={setQuery} />
        {snippets.length === 0 ? (
          <EmptyState icon={ClipboardList} title={tr("Noch keine Snippets", "No snippets yet")}>
            {tr("Lege Snippets im Panel „Snippets“ an.", "Create snippets in the “Snippets” panel.")}
          </EmptyState>
        ) : shown.length === 0 ? (
          <div class="faint mp-snippet-picker__none">{tr("Keine Treffer", "No matches")}</div>
        ) : (
          <ul class="mp-snippet-picker__list" role="listbox">
            {shown.map((s, i) => (
              <li key={s.id} role="option" aria-selected={i === index} class={`mp-snippet-picker__row ${i === index ? "is-active" : ""}`} onMouseEnter={() => setIndex(i)}>
                <button type="button" class="mp-snippet-picker__main" title={s.content} onClick={() => choose(s, "insert")}>
                  <b class="truncate">{displayTitle(s)}</b>
                  {s.title.trim() ? <small class="faint truncate">{s.content.split(/\r?\n/)[0]}</small> : null}
                </button>
                <IconButton size="sm" icon={TextCursorInput} label={tr("Einfügen", "Insert")} onClick={() => choose(s, "insert")} />
                <IconButton size="sm" icon={CornerDownLeft} label={tr("Sofort senden", "Send now")} onClick={() => choose(s, "send")} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </DialogFrame>
  );
}

/** Opens the picker; resolves with the chosen snippet text and action. */
export async function pickSnippet(): Promise<{ text: string; action: SnippetAction } | undefined> {
  const result = await openDialog<Choice | "manage">((close) => <Picker close={close} />, { wide: true });
  if (result === "manage") {
    openPanel(PANEL.snippets);
    return undefined;
  }
  if (!result) return undefined;
  recordUse(result.snippet.id);
  return { text: result.snippet.content, action: result.action };
}
