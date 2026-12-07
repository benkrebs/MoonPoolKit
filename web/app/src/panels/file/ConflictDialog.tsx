// Save conflict / external change dialog: line diff between the version on disk and the editor content.

import { useMemo } from "preact/hooks";
import { Download, GitCompare } from "lucide-preact";
import { fmtNumber, tr } from "../../i18n.ts";
import { Button } from "../../ui/controls.tsx";
import { DialogFrame } from "../../ui/overlay.tsx";
import { diffText } from "./diff.ts";

export type ConflictChoice = "reload" | "overwrite" | "keep";

/** Offers the editor content as a file download (safety net before discarding it). */
export function downloadText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function ConflictDialog({
  name,
  mine,
  theirs,
  reason,
  close,
}: {
  name: string;
  mine: string;
  /** Text on disk (null when it could not be loaded, e.g. deleted). */
  theirs: string | null;
  reason: "save" | "external";
  close: (choice: ConflictChoice | undefined) => void;
}) {
  const diff = useMemo(() => (theirs === null ? null : diffText(theirs, mine)), [theirs, mine]);
  const shown = useMemo(() => {
    if (!diff) return [];
    let budget = 400;
    const out: typeof diff.hunks = [];
    for (const h of diff.hunks) {
      if (budget <= 0) break;
      out.push({ header: h.header, lines: h.lines.slice(0, budget) });
      budget -= h.lines.length;
    }
    return out;
  }, [diff]);
  return (
    <DialogFrame
      title={reason === "save" ? tr("Konflikt beim Sichern", "Save conflict") : tr("Datei wurde extern geändert", "File changed externally")}
      icon={GitCompare}
      onClose={() => close("keep")}
      footer={
        <>
          <Button variant="ghost" icon={Download} onClick={() => downloadText(name, mine)}>
            {tr("Meine Version herunterladen", "Download my version")}
          </Button>
          <span class="mp-spacer" />
          <Button variant="ghost" onClick={() => close("keep")}>
            {tr("Weiter bearbeiten", "Keep editing")}
          </Button>
          <Button onClick={() => close("reload")}>{tr("Ihre Version laden", "Load disk version")}</Button>
          <Button variant="danger" onClick={() => close("overwrite")}>
            {tr("Überschreiben", "Overwrite")}
          </Button>
        </>
      }
    >
      <p class="mp-dialog__message">
        {reason === "save"
          ? tr(
              `„${name}“ wurde geändert, seit Sie sie geöffnet haben. Wählen Sie, welche Version gelten soll.`,
              `“${name}” was changed since you opened it. Choose which version wins.`,
            )
          : tr(`„${name}“ wurde außerhalb geändert, während Sie ungesicherte Änderungen haben.`, `“${name}” was changed outside while you have unsaved changes.`)}
      </p>
      {diff ? (
        <>
          <div class="mp-file-diff__summary">
            <span class="mp-file-diff__add">+{fmtNumber(diff.added)}</span>
            <span class="mp-file-diff__del">−{fmtNumber(diff.removed)}</span>
            <span class="faint">{tr("Zeilen: Datei auf dem Gateway → Ihre Version", "lines: file on the gateway → your version")}</span>
          </div>
          {diff.hunks.length === 0 ? (
            <div class="faint">{tr("Inhaltlich identisch (nur Metadaten geändert).", "Content identical (metadata only).")}</div>
          ) : (
            <pre class="mp-file-diff">
              {shown.map((h, i) => (
                <div key={i} class="mp-file-diff__hunk">
                  <div class="mp-file-diff__head">{h.header}</div>
                  {h.lines.map((l, j) => (
                    <div key={j} class={`mp-file-diff__line is-${l.type}`}>
                      <span class="mp-file-diff__sign">{l.type === "add" ? "+" : l.type === "del" ? "−" : " "}</span>
                      {l.text || " "}
                    </div>
                  ))}
                </div>
              ))}
            </pre>
          )}
          {diff.approximate ? <div class="faint">{tr("Großer Unterschied – vereinfachte Darstellung.", "Large difference – simplified view.")}</div> : null}
        </>
      ) : (
        <div class="faint">{tr("Die Version auf dem Gateway konnte nicht geladen werden (gelöscht?).", "Could not load the gateway version (deleted?).")}</div>
      )}
    </DialogFrame>
  );
}
