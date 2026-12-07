// Markdown → sanitised HTML for the file viewer: GFM (marked), highlight.js code blocks with a copy button, heading
// anchors + outline, task checkboxes (toggleable), YAML front matter, relative links/images resolved against the
// file's folder, and `data-line` markers on top-level blocks for editor ↔ preview scroll sync.

import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";
import { Marked, type Tokens } from "marked";
import { fileUrl } from "../../api/http.ts";
import { isExternalHref, resolveLocalHref, slugify } from "../../lib/filetypes.ts";

export interface TocEntry {
  level: number;
  text: string;
  id: string;
  line: number;
}

export interface RenderedMarkdown {
  html: string;
  toc: TocEntry[];
}

const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function htmlToText(html: string): string {
  return new DOMParser().parseFromString(html, "text/html").body.textContent?.trim() ?? "";
}

/** Heading ids are prefixed so they never clobber DOM properties (`id="location"` …). */
export const HEADING_PREFIX = "mdh-";

// Per-render state (rendering is synchronous, so module state is safe).
let slugs = new Map<string, number>();
let toc: TocEntry[] = [];
let blockLine = 0;
let baseDir = "/";

const md = new Marked({ gfm: true, breaks: false });
md.use({
  renderer: {
    heading({ tokens, depth }: Tokens.Heading): string {
      const inner = this.parser.parseInline(tokens);
      const text = htmlToText(inner);
      const id = HEADING_PREFIX + slugify(text, slugs);
      toc.push({ level: depth, text, id, line: blockLine });
      return `<h${depth} id="${id}"><a class="mp-file-md-anchor" href="#${id}" aria-hidden="true" tabindex="-1">#</a>${inner}</h${depth}>\n`;
    },
    code({ text, lang }: Tokens.Code): string {
      const language = (lang ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
      let body: string;
      if (language && hljs.getLanguage(language)) {
        try {
          body = hljs.highlight(text, { language, ignoreIllegals: true }).value;
        } catch {
          body = escapeHtml(text);
        }
      } else if (!language && text.length < 20_000) {
        body = hljs.highlightAuto(text).value;
      } else {
        body = escapeHtml(text);
      }
      const label = language ? `<span class="mp-file-md-lang">${escapeHtml(language)}</span>` : "<span></span>";
      return `<div class="mp-file-md-code"><div class="mp-file-md-codehead">${label}<button type="button" class="mp-file-md-copy">⧉</button></div><pre><code class="hljs${language ? ` language-${escapeHtml(language)}` : ""}">${body}</code></pre></div>\n`;
    },
    checkbox({ checked }: Tokens.Checkbox): string {
      return `<input type="checkbox" class="mp-file-md-task"${checked ? " checked" : ""}> `;
    },
    table(token: Tokens.Table): string {
      // Wrap tables so wide ones scroll horizontally instead of breaking the layout.
      const head = token.header.map((cell) => this.tablecell(cell)).join("");
      const rows = token.rows.map((row) => `<tr>${row.map((cell) => this.tablecell(cell)).join("")}</tr>`).join("\n");
      return `<div class="mp-file-md-table"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>\n`;
    },
  },
});

// Private DOMPurify instance so the hooks don't affect other panels.
const purify = DOMPurify(window);
purify.addHook("afterSanitizeAttributes", (node) => {
  const el = node as Element;
  if (el.tagName === "A") {
    const href = el.getAttribute("href") ?? "";
    if (href.startsWith("#")) return;
    if (isExternalHref(href)) {
      el.setAttribute("target", "_blank");
      el.setAttribute("rel", "noopener noreferrer");
      return;
    }
    const local = resolveLocalHref(baseDir, href);
    if (local) {
      el.setAttribute("data-mp-path", local.path);
      if (local.line) el.setAttribute("data-mp-line", String(local.line));
      el.setAttribute("href", fileUrl(local.path));
      el.setAttribute("title", local.path);
    }
    return;
  }
  if (el.tagName === "IMG" || el.tagName === "SOURCE" || el.tagName === "VIDEO" || el.tagName === "AUDIO") {
    const src = el.getAttribute("src") ?? "";
    if (src && !isExternalHref(src) && !src.startsWith("#")) {
      const local = resolveLocalHref(baseDir, src);
      if (local) {
        el.setAttribute("src", fileUrl(local.path));
        el.setAttribute("data-mp-path", local.path);
      }
    }
    if (el.tagName === "IMG") el.setAttribute("loading", "lazy");
  }
});

const FRONT_MATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

const countLines = (s: string): number => {
  let n = 0;
  for (let i = s.indexOf("\n"); i >= 0; i = s.indexOf("\n", i + 1)) n++;
  return n;
};

/** Renders Markdown of a file in `dir` (for relative links/images). Never throws. */
export function renderMarkdown(source: string, dir: string): RenderedMarkdown {
  slugs = new Map();
  toc = [];
  baseDir = dir;
  let src = source;
  let html = "";
  let line = 1;
  const fm = FRONT_MATTER.exec(src);
  if (fm) {
    html += `<details class="mp-file-md-front" data-line="1"><summary>Front Matter</summary><pre><code class="hljs language-yaml">${hljs.highlight(fm[1] ?? "", { language: "yaml", ignoreIllegals: true }).value}</code></pre></details>\n`;
    line += countLines(fm[0]);
    src = src.slice(fm[0].length);
  }
  try {
    const tokens = md.lexer(src);
    for (const token of tokens) {
      blockLine = line;
      if (token.type !== "space" && token.type !== "def") {
        const out = md.parser([token]);
        if (out.trim() !== "") html += `<div class="mp-file-md-block" data-line="${line}">${out}</div>\n`;
      }
      line += countLines(token.raw);
    }
  } catch {
    html += `<pre>${escapeHtml(src)}</pre>`;
  }
  const clean = purify.sanitize(html, { ADD_ATTR: ["target"], ALLOW_DATA_ATTR: true }) as string;
  return { html: clean, toc };
}

const TASK = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\])/;
const FENCE = /^\s*(`{3,}|~{3,})/;

/** Toggles the `index`-th task checkbox (document order, outside code fences/front matter) in the source. */
export function toggleTask(source: string, index: number): string | null {
  const lines = source.split("\n");
  let fence: string | null = null;
  let n = 0;
  let start = 0;
  const fm = FRONT_MATTER.exec(source);
  if (fm) start = countLines(fm[0]);
  for (let i = start; i < lines.length; i++) {
    const text = lines[i] ?? "";
    const f = FENCE.exec(text);
    if (f) {
      const mark = f[1] ?? "";
      if (fence === null) fence = mark[0]!.repeat(mark.length);
      else if (mark.startsWith(fence)) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const m = TASK.exec(text);
    if (!m) continue;
    if (n === index) {
      const next = m[2] === " " ? "x" : " ";
      lines[i] = text.replace(TASK, `$1${next}$3`);
      return lines.join("\n");
    }
    n++;
  }
  return null;
}

/** Words and characters for the editor footer. */
export function textStats(text: string): { words: number; chars: number; lines: number } {
  const words = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu)?.length ?? 0;
  return { words, chars: text.length, lines: text === "" ? 1 : countLines(text) + 1 };
}
