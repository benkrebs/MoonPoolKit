// Markdown WYSIWYG editor (file panel mode "wysiwyg"): Milkdown Crepe with "/" commands, block handle (drag, +),
// formatting toolbar on selection, tables, task lists, code blocks with syntax highlighting, math and images.
// The file text stays the source of truth: front matter and line endings are kept, untouched blocks keep their
// original Markdown (preserveSource), relative images load through the gateway, pasted/dropped images are saved next
// to the file.

import { useEffect, useRef, useState } from "preact/hooks";
import { fileUrl, upload } from "../../api/http.ts";
import { tr } from "../../i18n.ts";
import { joinPath, resolveLocalHref } from "../../lib/filetypes.ts";
import { joinMarkdown, splitFrontMatter } from "../../lib/markdown-wysiwyg.ts";
import { toast } from "../../ui/overlay.tsx";
import type { Crepe as CrepeType } from "./crepe.ts";

interface Props {
  value: string;
  onChange: (text: string) => void;
  readOnly: boolean;
  /** Folder of the file: relative image paths resolve against it, uploads land in it. */
  dir: string;
  eol: "\n" | "\r\n";
  onSave?: () => void;
}

const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "image/avif": "avif" };

function uploadName(file: File): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const fromName = file.name && file.name !== "image.png" ? file.name.replace(/[^\w.-]+/g, "-") : "";
  if (fromName) return `${stamp}-${fromName}`;
  return `image-${stamp}.${IMAGE_EXT[file.type] ?? "png"}`;
}

function blockEditLabels() {
  return {
    textGroup: {
      label: tr("Text", "Text"),
      text: { label: tr("Text", "Text") },
      h1: { label: tr("Überschrift 1", "Heading 1") },
      h2: { label: tr("Überschrift 2", "Heading 2") },
      h3: { label: tr("Überschrift 3", "Heading 3") },
      h4: { label: tr("Überschrift 4", "Heading 4") },
      h5: { label: tr("Überschrift 5", "Heading 5") },
      h6: { label: tr("Überschrift 6", "Heading 6") },
      quote: { label: tr("Zitat", "Quote") },
      divider: { label: tr("Trennlinie", "Divider") },
    },
    listGroup: {
      label: tr("Listen", "Lists"),
      bulletList: { label: tr("Aufzählung", "Bullet list") },
      orderedList: { label: tr("Nummerierte Liste", "Numbered list") },
      taskList: { label: tr("Aufgabenliste", "Task list") },
    },
    advancedGroup: {
      label: tr("Erweitert", "Advanced"),
      image: { label: tr("Bild", "Image") },
      codeBlock: { label: tr("Code", "Code") },
      table: { label: tr("Tabelle", "Table") },
      math: { label: tr("Formel", "Math") },
    },
  };
}

export function WysiwygEditor({ value, onChange, readOnly, dir, eol, onSave }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const crepeRef = useRef<CrepeType | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  /** Last file text this editor produced or loaded; a different `value` means an outside change (reload, discard). */
  const known = useRef(value);
  const frontRef = useRef("");
  const trailingRef = useRef(true);
  const applying = useRef(false);
  const props = useRef({ onChange, onSave, eol, dir });
  props.current = { onChange, onSave, eol, dir };

  const emit = (markdown: string): void => {
    const text = joinMarkdown(frontRef.current, markdown, props.current.eol, trailingRef.current);
    if (text === known.current) return;
    known.current = text;
    props.current.onChange(text);
  };
  const flush = (): void => {
    const c = crepeRef.current;
    if (c && !applying.current) emit(c.getMarkdown());
  };

  const load = (text: string): string => {
    const { front, body } = splitFrontMatter(text);
    frontRef.current = front;
    trailingRef.current = text === "" || /\r?\n$/.test(text);
    known.current = text;
    return body;
  };

  useEffect(() => {
    let disposed = false;
    let instance: CrepeType | null = null;
    void (async () => {
      try {
        // Lazy chunk on purpose: Milkdown (ProseMirror, Vue, KaTeX) is large and only needed in this mode.
        const { Crepe, createCellFeatures } = await import("./crepe.ts");
        if (disposed || !hostRef.current) return;
        const cells = createCellFeatures();
        instance = new Crepe({
          root: hostRef.current,
          defaultValue: load(value),
          preserveSource: true,
          features: { [Crepe.Feature.TopBar]: false, [Crepe.Feature.AI]: false },
          featureConfigs: {
            [Crepe.Feature.Placeholder]: { text: tr("Schreiben oder „/“ für Befehle …", "Type, or “/” for commands …"), mode: "block" },
            [Crepe.Feature.BlockEdit]: {
              ...blockEditLabels(),
              // Its items insert block nodes; inside table cells our own "/" menu (crepe-cells.ts) takes over.
              buildMenu: (builder) => {
                if (cells.inCell()) builder.clear();
              },
            },
            [Crepe.Feature.ImageBlock]: {
              proxyDomURL: (url: string) => {
                const local = resolveLocalHref(props.current.dir, url);
                return local ? fileUrl(local.path) : url;
              },
              onUpload: async (file: File) => {
                const name = uploadName(file);
                try {
                  await upload(`/api/fs/file`, file, { path: joinPath(props.current.dir, name) }, undefined, undefined, "PUT");
                  return encodeURI(name);
                } catch (e) {
                  toast(e, "error");
                  throw e;
                }
              },
            },
          },
        });
        instance.editor.use(cells.plugins);
        instance.on((api) => {
          api.markdownUpdated((_ctx, markdown) => {
            if (!applying.current) emit(markdown);
          });
        });
        await instance.create();
        if (disposed) {
          void instance.destroy();
          return;
        }
        instance.setReadonly(readOnly);
        crepeRef.current = instance;
        setReady(true);
      } catch (e) {
        if (!disposed) setFailed(e);
      }
    })();
    return () => {
      disposed = true;
      if (crepeRef.current) {
        flush();
        crepeRef.current = null;
      }
      if (instance) void instance.destroy();
    };
    // Created once per mount; later prop changes are applied by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    crepeRef.current?.setReadonly(readOnly);
  }, [readOnly, ready]);

  // Outside change (reload, discard, restored draft): replace the document.
  useEffect(() => {
    const c = crepeRef.current;
    if (!c || value === known.current) return;
    applying.current = true;
    try {
      c.setMarkdown(load(value));
    } finally {
      applying.current = false;
    }
  }, [value, ready]);

  if (failed) {
    return (
      <div class="mp-file-center">
        <div class="mp-file-errorcard">{tr("Der WYSIWYG-Editor konnte nicht geladen werden.", "The WYSIWYG editor could not be loaded.")}</div>
      </div>
    );
  }

  return (
    <div
      class={`mp-file-wysiwyg ${ready ? "" : "is-loading"}`}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "s") {
          e.preventDefault();
          flush();
          props.current.onSave?.();
        }
      }}
      onBlur={flush}
    >
      <div ref={hostRef} class="mp-file-wysiwyg__host" />
    </div>
  );
}
