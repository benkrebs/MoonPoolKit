// Rendered Markdown with outline (TOC) sidebar, scroll spy, local link handling, code copy and task toggles.

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { MutableRef } from "preact/hooks";
import { get } from "../../api/http.ts";
import { tr } from "../../i18n.ts";
import { dirname } from "../../lib/filetypes.ts";
import { openFile, openFolder } from "../../shell/actions.ts";
import { toast } from "../../ui/overlay.tsx";
import { HEADING_PREFIX, renderMarkdown, type TocEntry } from "./markdown.ts";
import { scrollPreviewToLine } from "./scrollsync.ts";

/** Opens a path from a document link: folders in the file browser, files in a file panel. */
export async function openLocalPath(path: string, line?: number): Promise<void> {
  try {
    const stat = await get<{ type: string }>("/api/fs/stat", { path });
    if (stat.type === "directory") openFolder(path);
    else openFile(path, line ? { line } : {});
  } catch (e) {
    toast(e, "error");
  }
}

export interface MarkdownViewProps {
  source: string;
  path: string;
  /** Task checkboxes can be toggled (changes the draft). */
  editable: boolean;
  onToggleTask?: (index: number) => void;
  showToc: boolean;
  scrollRef?: MutableRef<HTMLDivElement | null>;
  onScroll?: () => void;
  line?: number;
  onLineRevealed?: () => void;
}

export function MarkdownView(props: MarkdownViewProps) {
  const { source, path, editable, showToc } = props;
  const rendered = useMemo(() => renderMarkdown(source, dirname(path)), [source, path]);
  const scroller = useRef<HTMLDivElement | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const spyFrame = useRef<number | null>(null);

  const setScroller = (el: HTMLDivElement | null): void => {
    scroller.current = el;
    if (props.scrollRef) props.scrollRef.current = el;
  };

  const scrollToId = (id: string): void => {
    const container = scroller.current;
    if (!container) return;
    const el = container.querySelector<HTMLElement>(`#${CSS.escape(HEADING_PREFIX + id)}`) ?? container.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
    if (!el) return;
    const top = el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - 12;
    container.scrollTo({ top, behavior: "smooth" });
  };

  const spy = (): void => {
    if (spyFrame.current !== null) return;
    spyFrame.current = requestAnimationFrame(() => {
      spyFrame.current = null;
      const container = scroller.current;
      if (!container || rendered.toc.length === 0) return;
      const base = container.getBoundingClientRect().top;
      let current: string | null = rendered.toc[0]?.id ?? null;
      for (const entry of rendered.toc) {
        const el = container.querySelector<HTMLElement>(`#${CSS.escape(entry.id)}`);
        if (!el) continue;
        if (el.getBoundingClientRect().top - base <= 48) current = entry.id;
        else break;
      }
      setActiveId(current);
    });
  };

  useEffect(() => () => {
    if (spyFrame.current !== null) cancelAnimationFrame(spyFrame.current);
  }, []);

  useEffect(spy, [rendered]);

  // Reveal a source line (opened with `line`).
  useEffect(() => {
    if (!props.line || !scroller.current) return;
    const container = scroller.current;
    const line = props.line;
    requestAnimationFrame(() => scrollPreviewToLine(container, line, true));
    props.onLineRevealed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.line]);

  const onClick = (e: MouseEvent): void => {
    const target = e.target as HTMLElement;
    const copy = target.closest<HTMLElement>(".mp-file-md-copy");
    if (copy) {
      const code = copy.closest(".mp-file-md-code")?.querySelector("code")?.textContent ?? "";
      void navigator.clipboard.writeText(code).then(
        () => toast(tr("Code kopiert", "Code copied"), "success", 1500),
        (err: unknown) => toast(err, "error"),
      );
      return;
    }
    if (target instanceof HTMLInputElement && target.classList.contains("mp-file-md-task")) {
      e.preventDefault();
      if (!editable || !props.onToggleTask) return;
      const all = [...(scroller.current?.querySelectorAll(".mp-file-md-task") ?? [])];
      props.onToggleTask(all.indexOf(target));
      return;
    }
    const anchor = target.closest<HTMLAnchorElement>("a");
    if (anchor) {
      const href = anchor.getAttribute("href") ?? "";
      if (href.startsWith("#")) {
        e.preventDefault();
        scrollToId(decodeURIComponent(href.slice(1)).replace(new RegExp(`^${HEADING_PREFIX}`), ""));
        return;
      }
      const local = anchor.dataset.mpPath;
      if (local && !(e.metaKey || e.ctrlKey || e.shiftKey)) {
        e.preventDefault();
        const line = Number(anchor.dataset.mpLine);
        void openLocalPath(local, Number.isFinite(line) && line > 0 ? line : undefined);
      }
      return;
    }
    if (target instanceof HTMLImageElement && target.dataset.mpPath) {
      openFile(target.dataset.mpPath);
    }
  };

  const tocVisible = showToc && rendered.toc.length > 1;
  return (
    <div class={`mp-file-md-wrap ${tocVisible ? "has-toc" : ""}`}>
      <div
        class="mp-file-md-scroll"
        ref={setScroller}
        onScroll={() => {
          spy();
          props.onScroll?.();
        }}
        onClick={onClick}
      >
        {source.trim() === "" ? (
          <div class="mp-file-md-empty">{tr("Leeres Dokument", "Empty document")}</div>
        ) : (
          <article class="mp-file-md" dangerouslySetInnerHTML={{ __html: rendered.html }} />
        )}
      </div>
      {tocVisible ? <Toc toc={rendered.toc} activeId={activeId} onSelect={(id) => scrollToId(id.slice(HEADING_PREFIX.length))} /> : null}
    </div>
  );
}

function Toc({ toc, activeId, onSelect }: { toc: TocEntry[]; activeId: string | null; onSelect: (id: string) => void }) {
  const min = Math.min(...toc.map((t) => t.level));
  return (
    <nav class="mp-file-toc" aria-label={tr("Gliederung", "Outline")}>
      <div class="mp-file-toc__title">{tr("Gliederung", "Outline")}</div>
      <ul>
        {toc
          .filter((t) => t.level - min < 4)
          .map((t) => (
            <li key={t.id}>
              <button
                type="button"
                class={`mp-file-toc__item ${t.id === activeId ? "is-active" : ""}`}
                style={{ paddingLeft: `${8 + (t.level - min) * 12}px` }}
                title={t.text}
                onClick={() => onSelect(t.id)}
              >
                {t.text}
              </button>
            </li>
          ))}
      </ul>
    </nav>
  );
}
