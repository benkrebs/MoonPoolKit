// Status letter badge of a changed file (M, A, D, R, C, T, U = untracked, ! = conflict).

import { tr } from "../../i18n.ts";
import type { GitEntry } from "./api.ts";

const TONE: Record<string, string> = { M: "mod", A: "add", D: "del", R: "ren", C: "ren", T: "ren", U: "new", "!": "conflict" };

const TITLE = (letter: string): string =>
  ({
    M: tr("Geändert", "Modified"),
    A: tr("Hinzugefügt", "Added"),
    D: tr("Gelöscht", "Deleted"),
    R: tr("Umbenannt", "Renamed"),
    C: tr("Kopiert", "Copied"),
    T: tr("Typ geändert", "Type changed"),
    U: tr("Nicht versioniert", "Untracked"),
    "!": tr("Konflikt", "Conflict"),
  })[letter] ?? letter;

export function StatusBadge({ entry }: { entry: GitEntry }) {
  return (
    <span class={`mp-git-badge is-${TONE[entry.letter] ?? "mod"}`} title={TITLE(entry.letter)}>
      {entry.letter}
    </span>
  );
}
