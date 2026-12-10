// Milkdown Crepe (ProseMirror-based Markdown WYSIWYG with "/" commands, block handles, tables, code blocks, math)
// plus line breaks, lists and "/" commands inside table cells (crepe-cells.ts).
// Loaded on demand by WysiwygEditor so the main bundle stays small.

import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame-dark.css";

export { Crepe } from "@milkdown/crepe";
export { createCellFeatures } from "./crepe-cells.ts";
