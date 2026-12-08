// Helpers for the Markdown WYSIWYG editor (Milkdown): YAML front matter stays out of the editor (Milkdown would turn
// it into a rule + heading) and is re-attached verbatim; line endings follow the file. Pure; unit-tested.

const FRONT_MATTER = /^---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

/** Splits `---\n…\n---\n` off the start; `front` keeps its exact text including the closing line break. */
export function splitFrontMatter(source: string): { front: string; body: string } {
  const m = FRONT_MATTER.exec(source);
  if (!m) return { front: "", body: source };
  return { front: m[0], body: source.slice(m[0].length) };
}

/**
 * Builds the file text from the editor's Markdown: front matter re-attached, line endings converted to `eol`, and a
 * trailing newline only if the original had one.
 */
export function joinMarkdown(front: string, body: string, eol: "\n" | "\r\n", trailingNewline: boolean): string {
  let text = body.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  if (trailingNewline) text += "\n";
  if (front) {
    const head = front.replace(/\r\n/g, "\n");
    text = head.endsWith("\n") ? head + text : `${head}\n${text}`;
  }
  return eol === "\r\n" ? text.replace(/\n/g, "\r\n") : text;
}
