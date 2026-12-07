// Diff of one changed file: unified or side-by-side (auto when wide), line numbers, add/del/hunk coloring and
// intra-line change marks. Clicking a new-side line number opens the file at that line.

import type { ComponentChildren } from "preact";
import { useMemo, useState } from "preact/hooks";
import { ArrowLeft, Columns2, FileText, Rows2, TextWrap, X } from "lucide-preact";
import { tr } from "../../i18n.ts";
import { diffStats, inlineRanges, parseUnifiedDiff, splitRows, type DiffFile, type DiffHunk, type DiffLine } from "../../lib/diff.ts";
import { openFile } from "../../shell/actions.ts";
import { Button, EmptyState, ErrorBox, IconButton, Segmented, Spinner } from "../../ui/controls.tsx";
import { useAsync, useStoredState } from "../../ui/hooks.ts";
import { useElementWidth } from "../issues/common.tsx";
import { gitDiff, type GitEntry } from "./api.ts";
import { StatusBadge } from "./badge.tsx";

type DiffMode = "auto" | "unified" | "split";

/** Lines rendered before "show all" (huge diffs would stall the DOM). */
const LINE_CAP = 4000;

function Code({ text, range }: { text: string; range?: [number, number] }) {
  if (!range) return <>{text || " "}</>;
  return (
    <>
      {text.slice(0, range[0])}
      <mark>{text.slice(range[0], range[1])}</mark>
      {text.slice(range[1])}
    </>
  );
}

function sign(kind: DiffLine["kind"]): string {
  return kind === "add" ? "+" : kind === "del" ? "−" : kind === "meta" ? "" : " ";
}

export function DiffView({
  root,
  entry,
  refreshKey,
  onBack,
  onClose,
}: {
  root: string;
  entry: GitEntry;
  /** Changes when the status was refreshed: reload the diff. */
  refreshKey: number;
  onBack?: () => void;
  onClose?: () => void;
}) {
  const [mode, setMode] = useStoredState<DiffMode>("git.diffMode", "auto");
  const [wrap, setWrap] = useStoredState("git.diffWrap", false);
  const [showAll, setShowAll] = useState(false);
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const q = useAsync((signal) => gitDiff(root, entry.file.path, entry.staged, signal), [root, entry.key, refreshKey]);
  const diffText = q.data?.diff;
  const files = useMemo(() => (diffText === undefined ? [] : parseUnifiedDiff(diffText)), [diffText]);
  const stats = diffStats(files);
  const split = mode === "split" || (mode === "auto" && width >= 900);
  const fullPath = `${root.replace(/\/+$/, "")}/${entry.file.path}`;
  const deleted = entry.letter === "D";
  const open = (line?: number): void => openFile(fullPath, line ? { line } : {});

  let budget = showAll ? Number.POSITIVE_INFINITY : LINE_CAP;
  let capped = false;

  const renderHunk = (hunk: DiffHunk, hk: number): ComponentChildren => {
    const ranges = inlineRanges(hunk.lines);
    const head = (
      <tr class="mp-git-diff__hunk" key={`h${hk}`}>
        <td colSpan={split ? 4 : 3}>
          <span class="mp-git-diff__hunkrange">
            @@ −{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@
          </span>
          {hunk.section ? <span class="mp-git-diff__section">{hunk.section}</span> : null}
        </td>
      </tr>
    );
    if (budget <= 0) {
      capped = true;
      return null;
    }
    if (split) {
      const rows = splitRows(hunk.lines);
      const shown = rows.slice(0, Math.max(0, budget));
      budget -= shown.length;
      if (shown.length < rows.length) capped = true;
      return [
        head,
        ...shown.map((r, i) => (
          <tr key={`${hk}:${i}`} class="mp-git-diff__row">
            <td class={`mp-git-diff__no ${r.left ? `is-${r.left.kind}` : "is-empty"}`}>{r.left?.oldNo ?? ""}</td>
            <td class={`mp-git-diff__code ${r.left ? `is-${r.left.kind}` : "is-empty"}`}>{r.left ? <Code text={r.left.text} range={r.left.kind === "del" ? ranges.get(r.left) : undefined} /> : null}</td>
            <td class={`mp-git-diff__no is-link ${r.right ? `is-${r.right.kind}` : "is-empty"}`} onClick={() => r.right?.newNo && !deleted && open(r.right.newNo)}>
              {r.right?.newNo ?? ""}
            </td>
            <td class={`mp-git-diff__code ${r.right ? `is-${r.right.kind}` : "is-empty"}`}>{r.right ? <Code text={r.right.text} range={r.right.kind === "add" ? ranges.get(r.right) : undefined} /> : null}</td>
          </tr>
        )),
      ];
    }
    const lines = hunk.lines.slice(0, Math.max(0, budget));
    budget -= lines.length;
    if (lines.length < hunk.lines.length) capped = true;
    return [
      head,
      ...lines.map((l, i) => (
        <tr key={`${hk}:${i}`} class={`mp-git-diff__row is-${l.kind}`}>
          <td class="mp-git-diff__no">{l.oldNo ?? ""}</td>
          <td class="mp-git-diff__no is-link" onClick={() => l.newNo && !deleted && open(l.newNo)}>
            {l.newNo ?? ""}
          </td>
          <td class={`mp-git-diff__code is-${l.kind}`}>
            <span class="mp-git-diff__sign">{sign(l.kind)}</span>
            <Code text={l.text} range={ranges.get(l)} />
          </td>
        </tr>
      )),
    ];
  };

  const renderFile = (f: DiffFile, fk: number): ComponentChildren => {
    if (f.binary) {
      return (
        <div key={fk} class="mp-git-diff__note">
          {tr("Binärdatei – kein Text-Diff.", "Binary file – no text diff.")}
        </div>
      );
    }
    return (
      <table key={fk} class={`mp-git-diff__table ${split ? "is-split" : "is-unified"}`}>
        {split ? (
          <colgroup>
            <col class="mp-git-diff__colno" />
            <col />
            <col class="mp-git-diff__colno" />
            <col />
          </colgroup>
        ) : (
          <colgroup>
            <col class="mp-git-diff__colno" />
            <col class="mp-git-diff__colno" />
            <col />
          </colgroup>
        )}
        <tbody>{f.hunks.map((h, i) => renderHunk(h, i))}</tbody>
      </table>
    );
  };

  const body = (() => {
    if (q.error && !q.data) return <ErrorBox error={q.error} onRetry={q.reload} />;
    if (!q.data) {
      return (
        <div class="mp-git-center">
          <Spinner size={18} />
        </div>
      );
    }
    if (files.length === 0 || files.every((f) => f.hunks.length === 0 && !f.binary)) {
      return (
        <EmptyState icon={FileText} title={tr("Kein Diff", "No diff")}>
          {tr("Keine textuellen Änderungen (z. B. nur Dateirechte).", "No textual changes (e.g. only file mode).")}
        </EmptyState>
      );
    }
    const rendered = files.map(renderFile);
    return (
      <>
        {rendered}
        {capped ? (
          <div class="mp-git-diff__note">
            {tr("Diff sehr lang – gekürzt angezeigt.", "Very long diff – shown truncated.")}{" "}
            <button type="button" class="mp-link" onClick={() => setShowAll(true)}>
              {tr("Alles anzeigen", "Show all")}
            </button>
          </div>
        ) : null}
        {q.data.truncated ? <div class="mp-git-diff__note">{tr("Diff vom Gateway gekürzt (> 4 MiB).", "Diff truncated by the gateway (> 4 MiB).")}</div> : null}
      </>
    );
  })();

  const name = entry.file.path.split("/").pop() ?? entry.file.path;
  const folder = entry.file.path.slice(0, entry.file.path.length - name.length);

  return (
    <div class="mp-git-diff" ref={ref}>
      <div class="mp-git-diff__bar">
        {onBack ? <IconButton size="sm" icon={ArrowLeft} label={tr("Zurück", "Back")} onClick={onBack} /> : null}
        <StatusBadge entry={entry} />
        <span class="mp-git-diff__path" title={entry.file.path}>
          <span class="faint">{folder}</span>
          <b>{name}</b>
          {entry.file.orig_path ? <span class="faint"> ← {entry.file.orig_path}</span> : null}
        </span>
        <span class={`mp-git-diff__stage ${entry.staged ? "is-staged" : ""}`}>{entry.staged ? tr("vorgemerkt", "staged") : entry.group === "untracked" ? tr("neu", "new") : tr("Arbeitskopie", "working tree")}</span>
        {q.data ? (
          <span class="mp-git-diff__stats">
            <span class="is-add">+{stats.added}</span> <span class="is-del">−{stats.removed}</span>
          </span>
        ) : null}
        {q.loading && q.data ? <Spinner size={12} /> : null}
        <span class="mp-spacer" />
        <Segmented
          size="sm"
          value={mode === "auto" ? (split ? "split" : "unified") : mode}
          onValue={(v) => setMode(v)}
          options={[
            { value: "unified", label: <Rows2 size={13} />, title: tr("Einheitlich", "Unified") },
            { value: "split", label: <Columns2 size={13} />, title: tr("Nebeneinander", "Side by side") },
          ]}
        />
        {mode !== "auto" ? (
          <button type="button" class="mp-link mp-git-diff__auto" title={tr("Ansicht wieder nach Breite wählen", "Choose view by width again")} onClick={() => setMode("auto")}>
            auto
          </button>
        ) : null}
        <IconButton size="sm" icon={TextWrap} label={tr("Zeilen umbrechen", "Wrap lines")} active={wrap} onClick={() => setWrap(!wrap)} />
        <Button size="sm" variant="subtle" icon={FileText} disabled={deleted} onClick={() => open()}>
          {tr("Öffnen", "Open")}
        </Button>
        {onClose ? <IconButton size="sm" icon={X} label={tr("Diff schließen", "Close diff")} onClick={onClose} /> : null}
      </div>
      <div class={`mp-git-diff__body ${wrap ? "is-wrap" : ""}`}>{body}</div>
    </div>
  );
}
