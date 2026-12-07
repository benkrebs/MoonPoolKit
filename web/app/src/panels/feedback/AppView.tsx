// One TestFlight app of the folder: open feedback (grid + detail), selection, sync job (preview/import), deletion.

import {
  AlertTriangle,
  ArrowDownToLine,
  Bug,
  Camera,
  Check,
  CheckCheck,
  CircleCheck,
  CircleMinus,
  Code,
  Copy,
  Download,
  Eye,
  FileSearch,
  Folder,
  GitMerge,
  Package,
  RefreshCw,
  Sparkles,
  Trash2,
  WandSparkles,
  X,
  OctagonX,
} from "lucide-preact";
import type { LucideIcon } from "lucide-preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { ApiError, get, post } from "../../api/http.ts";
import { fmtDateTime, fmtDuration, fmtRelative, tr } from "../../i18n.ts";
import { openIssues } from "../../shell/actions.ts";
import { features, notices } from "../../state/store.ts";
import { Button, Checkbox, EmptyState, ErrorBox, IconButton, Pill, Spinner } from "../../ui/controls.tsx";
import { useInterval, useNow } from "../../ui/hooks.ts";
import { confirmDialog, DialogFrame, openDialog, openMenu, toast } from "../../ui/overlay.tsx";
import { errorText, openLightbox, Thumb } from "./common.tsx";
import type { DeleteResult, FeedbackApp, FeedbackJob, FeedbackReport, FeedbackResult, PendingFeedback } from "./types.ts";

const POLL_MS = 2000;

function itemTitle(item: PendingFeedback): string {
  return item.comment?.trim() || (item.kind === "crash" ? tr("Absturz", "Crash") : tr("Screenshot ohne Kommentar", "Screenshot without comment"));
}

function itemMeta(item: PendingFeedback): string {
  return [fmtDateTime(item.created_at, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }), item.build, item.device].filter((x) => x && x !== "–").join(" · ");
}

/** Feedback a real sync turned into (or attached to) issues: offered for deletion in App Store Connect. */
function deleteCandidates(job: FeedbackJob | null): string[] {
  if (!job || job.state !== "done" || !job.report || job.report.dry_run) return [];
  return job.report.results.filter((r) => (r.action === "created" || r.action === "occurrence") && r.issue).map((r) => r.feedback_id);
}

function deleteSummary(results: DeleteResult[]): { text: string; ok: boolean } {
  const deleted = results.filter((r) => r.deleted).length;
  const failed = results.filter((r) => !r.deleted);
  if (failed.length === 0) return { ok: true, text: deleted === 1 ? tr("1 Feedback gelöscht.", "1 feedback deleted.") : tr(`${deleted} Feedbacks gelöscht.`, `${deleted} feedbacks deleted.`) };
  const first = failed.map((f) => f.error).find(Boolean) ?? "";
  return { ok: false, text: tr(`${deleted} gelöscht, ${failed.length} nicht: ${first}`, `${deleted} deleted, ${failed.length} not: ${first}`) };
}

export function AppView({ app, wide, onChanged }: { app: FeedbackApp; wide: boolean; onChanged: () => void }) {
  const selects = features.value.has("feedback-select");
  const [items, setItems] = useState<PendingFeedback[] | null>(null);
  const [itemsError, setItemsError] = useState<string | null>(null);
  const [loadingItems, setLoadingItems] = useState(false);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [focus, setFocus] = useState<string | null>(null);
  const [job, setJob] = useState<FeedbackJob | null>(app.job);
  const [startError, setStartError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"sync" | "preview" | "delete" | null>(null);
  const [deletedReport, setDeletedReport] = useState<number | null>(null);
  const anchor = useRef<string | null>(null);
  const known = useRef<Set<string>>(new Set());

  // New ones from the background scan (stay marked for this view after they were marked seen).
  const scanNew = notices.value?.feedback.find((f) => f.dir === app.dir)?.new ?? [];
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const scanKey = scanNew.map((f) => f.id).join(",");
  useEffect(() => {
    if (!scanKey) return;
    setFresh((prev) => new Set([...prev, ...scanKey.split(",")]));
  }, [scanKey]);

  useEffect(() => {
    if (!app.job) return;
    setJob((cur) => (cur && cur.started_at > app.job!.started_at ? cur : app.job));
  }, [app.job]);

  const loadItems = async (): Promise<void> => {
    if (!selects) return;
    setLoadingItems(true);
    try {
      const res = await get<{ items: PendingFeedback[] }>("/api/feedback/pending", { dir: app.dir });
      const list = res.items ?? [];
      setItems(list);
      setItemsError(null);
      // New items start chosen, ones a sync skipped before not; keep the user's choice for known ones.
      setSelection((prev) => {
        const next = new Set([...prev].filter((id) => list.some((i) => i.id === id)));
        for (const item of list) if (!known.current.has(item.id) && !item.skipped) next.add(item.id);
        return next;
      });
      known.current = new Set(list.map((i) => i.id));
      setFocus((f) => (f && list.some((i) => i.id === f) ? f : (list[0]?.id ?? null)));
    } catch (e) {
      setItemsError(errorText(e));
    } finally {
      setLoadingItems(false);
    }
  };

  useEffect(() => {
    setItems(null);
    setSelection(new Set());
    known.current = new Set();
    setJob(app.job);
    void loadItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app.dir, selects]);

  // New scan results while open: refresh the list.
  const firstScan = useRef(true);
  useEffect(() => {
    if (firstScan.current) {
      firstScan.current = false;
      return;
    }
    if (scanKey) void loadItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanKey]);

  // Job polling while it runs.
  const running = job?.state === "running";
  useInterval(
    () => {
      void (async () => {
        try {
          const res = await get<{ job: FeedbackJob | null }>("/api/feedback/sync", { dir: app.dir });
          const next = res.job;
          if (!next) return;
          setJob(next);
          if (next.state !== "running") void finished(next);
        } catch {
          // transient; next tick retries
        }
      })();
    },
    running ? POLL_MS : 0,
  );

  const finished = async (done: FeedbackJob): Promise<void> => {
    if (done.state === "failed") toast(done.error ?? tr("Sync fehlgeschlagen", "Sync failed"), "error");
    else toast(done.dry_run ? tr("Vorschau fertig", "Preview finished") : tr("Feedback übernommen", "Feedback imported"), "success");
    onChanged();
    void loadItems();
    const ids = deleteCandidates(done);
    if (ids.length > 0) await deleteImported(ids, done.started_at);
  };

  const ordered = items ?? [];
  const chosen = ordered.map((i) => i.id).filter((id) => selection.has(id));

  const start = async (dryRun: boolean, onlyIds?: string[] | null): Promise<void> => {
    setStartError(null);
    setBusy(dryRun ? "preview" : "sync");
    const ids = onlyIds !== undefined ? onlyIds : selects && items ? chosen : null;
    try {
      const res = await post<{ job: FeedbackJob }>("/api/feedback/sync", { dir: app.dir, dry_run: dryRun, ...(ids ? { ids } : {}) });
      setJob(res.job);
    } catch (e) {
      setStartError(syncError(e));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (ids: string[]): Promise<void> => {
    if (ids.length === 0) return;
    const ok = await confirmDialog({
      title: ids.length === 1 ? tr("Feedback löschen?", "Delete feedback?") : tr(`${ids.length} Feedbacks löschen?`, `Delete ${ids.length} feedbacks?`),
      message: tr(
        "Das Feedback wird samt Screenshots aus TestFlight entfernt, ohne Issue. Das lässt sich nicht rückgängig machen.",
        "The feedback is removed from TestFlight including screenshots, without an issue. This cannot be undone.",
      ),
      confirm: tr("In App Store Connect löschen", "Delete in App Store Connect"),
      danger: true,
    });
    if (!ok) return;
    setBusy("delete");
    try {
      const res = await post<{ results: DeleteResult[] }>("/api/feedback/delete", { dir: app.dir, ids, force: true });
      const gone = new Set(res.results.filter((r) => r.deleted).map((r) => r.feedback_id));
      setItems((list) => (list ? list.filter((i) => !gone.has(i.id)) : list));
      setSelection((sel) => new Set([...sel].filter((id) => !gone.has(id))));
      const summary = deleteSummary(res.results);
      toast(summary.text, summary.ok ? "success" : "error");
      onChanged();
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(null);
    }
  };

  const deleteImported = async (ids: string[], report: number): Promise<void> => {
    const ok = await confirmDialog({
      title: tr("Feedback in App Store Connect löschen?", "Delete feedback in App Store Connect?"),
      message:
        ids.length === 1
          ? tr("Das Feedback ist jetzt ein GitHub-Issue; Screenshots und Crash-Logs liegen im Issue. Aus TestFlight entfernen?", "The feedback is now a GitHub issue; screenshots and crash logs are in the issue. Remove it from TestFlight?")
          : tr(
              `Die ${ids.length} Feedbacks/Abstürze sind jetzt GitHub-Issues; Screenshots und Crash-Logs liegen im Issue. Aus TestFlight entfernen?`,
              `The ${ids.length} feedbacks/crashes are now GitHub issues; screenshots and crash logs are in the issues. Remove them from TestFlight?`,
            ),
      confirm: tr("In App Store Connect löschen", "Delete in App Store Connect"),
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await post<{ results: DeleteResult[] }>("/api/feedback/delete", { dir: app.dir, ids });
      setDeletedReport(report);
      const summary = deleteSummary(res.results);
      toast(summary.text, summary.ok ? "success" : "error");
      onChanged();
    } catch (e) {
      toast(errorText(e), "error");
    }
  };

  const toggle = (id: string): void =>
    setSelection((sel) => {
      const next = new Set(sel);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const clickItem = (item: PendingFeedback, e: MouseEvent): void => {
    if (e.shiftKey && anchor.current) {
      const a = ordered.findIndex((i) => i.id === anchor.current);
      const b = ordered.findIndex((i) => i.id === item.id);
      if (a >= 0 && b >= 0) {
        const range = ordered.slice(Math.min(a, b), Math.max(a, b) + 1).map((i) => i.id);
        setSelection((sel) => new Set([...sel, ...range]));
      }
    } else if (e.metaKey || e.ctrlKey || !wide) {
      toggle(item.id);
      anchor.current = item.id;
    } else {
      anchor.current = item.id;
    }
    setFocus(item.id);
  };

  const showDetail = (item: PendingFeedback): void => {
    void openDialog<void>((close) => (
      <DialogFrame title={item.kind === "crash" ? tr("Absturz", "Crash") : tr("Feedback", "Feedback")} icon={item.kind === "crash" ? Bug : Camera} onClose={() => close(undefined)}>
        <ItemDetail item={item} />
      </DialogFrame>
    ), { wide: true });
  };

  const onKey = (e: KeyboardEvent): void => {
    if ((e.target as HTMLElement).closest("input, textarea, select")) return;
    const index = ordered.findIndex((i) => i.id === focus);
    if (e.key === "ArrowDown" || e.key === "ArrowRight" || e.key === "j") {
      const next = ordered[Math.min(ordered.length - 1, index + 1)];
      if (next) setFocus(next.id);
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft" || e.key === "k") {
      const next = ordered[Math.max(0, index - 1)];
      if (next) setFocus(next.id);
    } else if (e.key === " " && focus) {
      toggle(focus);
    } else if ((e.metaKey || e.ctrlKey) && e.key === "a") {
      setSelection(new Set(ordered.map((i) => i.id)));
    } else if (e.key === "Escape") {
      setSelection(new Set());
    } else if ((e.key === "Delete" || e.key === "Backspace") && chosen.length > 0) {
      void remove(chosen);
    } else if (e.key === "Enter" && focus) {
      const item = ordered[index];
      if (!item) return;
      if (item.screenshots.length > 0) openLightbox(item.screenshots, 0, itemTitle(item));
      else showDetail(item);
    } else return;
    e.preventDefault();
  };

  const contextMenu = (item: PendingFeedback, e: MouseEvent): void => {
    e.preventDefault();
    setFocus(item.id);
    openMenu(e, [
      { label: selection.has(item.id) ? tr("Abwählen", "Deselect") : tr("Auswählen", "Select"), icon: Check, onSelect: () => toggle(item.id) },
      { label: tr("Details", "Details"), icon: FileSearch, onSelect: () => showDetail(item) },
      { label: tr("Screenshots ansehen", "View screenshots"), icon: Camera, disabled: item.screenshots.length === 0, onSelect: () => openLightbox(item.screenshots, 0, itemTitle(item)) },
      { label: tr("Feedback-ID kopieren", "Copy feedback id"), icon: Copy, onSelect: () => void navigator.clipboard?.writeText(item.id) },
      { separator: true, label: "" },
      { label: tr("In App Store Connect löschen", "Delete in App Store Connect"), icon: Trash2, danger: true, onSelect: () => void remove([item.id]) },
    ]);
  };

  const focused = ordered.find((i) => i.id === focus) ?? null;
  const candidates = deleteCandidates(job);
  const canRun = !!app.repo && !running && !(selects && items !== null && chosen.length === 0);
  const prefix = app.folder === "." ? "" : `${app.folder}/`;

  return (
    <div class="mp-feedback-app">
      <header class="mp-feedback-app__head">
        <div class="mp-feedback-app__title">
          <h2>{app.name}</h2>
          <div class="mp-feedback-app__meta">
            {app.bundle_id ? (
              <span title={tr("Bundle-ID", "Bundle id")}>
                <Package size={12} /> {app.bundle_id}
              </span>
            ) : null}
            <span title={app.dir}>
              <Folder size={12} /> {app.folder === "." ? tr("Repository-Wurzel", "Repository root") : app.folder}
            </span>
            {app.repo ? (
              <span>
                <Code size={12} /> {app.repo}
              </span>
            ) : (
              <span class="is-warn">
                <AlertTriangle size={12} /> {tr("Kein GitHub-Remote", "No GitHub remote")}
              </span>
            )}
            {!app.configured ? (
              <Pill tone="info" title={tr(`Der erste Lauf legt ${prefix}.asc-feedback.json an (Bundle-ID und Repo).`, `The first run creates ${prefix}.asc-feedback.json (bundle id and repo).`)}>
                {tr("nicht eingerichtet", "not set up")}
              </Pill>
            ) : null}
          </div>
        </div>
        <div class="mp-feedback-app__actions">
          <Button variant="primary" icon={ArrowDownToLine} busy={busy === "sync"} disabled={!canRun} onClick={() => void start(false)} title={tr("Gewählte Feedbacks als GitHub-Issues anlegen", "Create GitHub issues from the chosen feedback")}>
            {selects && items ? tr(`Übernehmen (${chosen.length})`, `Import (${chosen.length})`) : tr("Übernehmen", "Import")}
          </Button>
          <Button icon={Eye} busy={busy === "preview"} disabled={!canRun} onClick={() => void start(true)} title={tr("Nur analysieren (Dry-Run)", "Analyse only (dry run)")}>
            {tr("Vorschau", "Preview")}
          </Button>
        </div>
      </header>

      {startError ? (
        <div class="mp-feedback-banner is-error">
          <AlertTriangle size={14} />
          <span class="grow">
            <strong>{tr("Sync nicht gestartet", "Sync not started")}:</strong> {startError}
          </span>
          <IconButton size="sm" icon={X} label={tr("Schließen", "Dismiss")} onClick={() => setStartError(null)} />
        </div>
      ) : null}

      {job ? (
        <JobCard
          job={job}
          app={app}
          onRunReal={job.state === "done" && job.dry_run ? () => void start(false, job.ids ?? null) : undefined}
          onDeleteImported={candidates.length > 0 && deletedReport !== job.started_at ? () => void deleteImported(candidates, job.started_at) : undefined}
        />
      ) : null}

      {selects ? (
        <div class="mp-feedback-split">
          <section class="mp-feedback-list" tabIndex={0} onKeyDown={onKey}>
            <div class="mp-feedback-list__bar">
              <Checkbox
                checked={ordered.length > 0 && chosen.length === ordered.length}
                indeterminate={chosen.length > 0 && chosen.length < ordered.length}
                disabled={ordered.length === 0}
                onChange={(v) => setSelection(v ? new Set(ordered.map((i) => i.id)) : new Set())}
              />
              <span class="mp-feedback-list__count">
                {items === null ? tr("Feedback wird geladen …", "Loading feedback …") : ordered.length === 1 ? tr("1 offenes Feedback", "1 open feedback") : tr(`${ordered.length} offene Feedbacks`, `${ordered.length} open feedbacks`)}
                {ordered.length > 0 ? <span class={chosen.length > 0 ? "is-chosen" : "faint"}> · {tr(`${chosen.length} gewählt`, `${chosen.length} chosen`)}</span> : null}
              </span>
              <span class="mp-spacer" />
              {ordered.some((i) => i.skipped) ? (
                <Button size="sm" variant="ghost" onClick={() => setSelection(new Set(ordered.filter((i) => !i.skipped).map((i) => i.id)))} title={tr("Alle außer übersprungene", "All except skipped")}>
                  {tr("Ohne Übersprungene", "Without skipped")}
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" icon={CheckCheck} disabled={ordered.length === 0} onClick={() => setSelection(chosen.length === ordered.length ? new Set() : new Set(ordered.map((i) => i.id)))}>
                {chosen.length === ordered.length && ordered.length > 0 ? tr("Keine", "None") : tr("Alle", "All")}
              </Button>
              <Button size="sm" variant="danger" icon={Trash2} busy={busy === "delete"} disabled={chosen.length === 0 || running} onClick={() => void remove(chosen)}>
                {tr("Löschen", "Delete")}
              </Button>
              <IconButton size="sm" icon={RefreshCw} busy={loadingItems} label={tr("Liste neu laden", "Reload list")} onClick={() => void loadItems()} />
            </div>
            {itemsError ? <ErrorBox error={itemsError} onRetry={() => void loadItems()} /> : null}
            {items === null && !itemsError ? (
              <div class="mp-feedback-loading">
                <Spinner /> <span class="muted">{tr("Lädt Feedback aus App Store Connect …", "Loading feedback from App Store Connect …")}</span>
              </div>
            ) : null}
            {items !== null && ordered.length === 0 ? (
              <EmptyState icon={CircleCheck} title={tr("Kein offenes Feedback", "No open feedback")}>
                {tr("Alles übernommen oder gelöscht.", "Everything imported or deleted.")}
              </EmptyState>
            ) : null}
            <div class="mp-feedback-grid">
              {ordered.map((item) => (
                <ItemCard
                  key={item.id}
                  item={item}
                  chosen={selection.has(item.id)}
                  focused={wide && focus === item.id}
                  fresh={fresh.has(item.id)}
                  onToggle={() => toggle(item.id)}
                  onClick={(e) => clickItem(item, e)}
                  onOpen={() => (wide ? undefined : showDetail(item))}
                  onContext={(e) => contextMenu(item, e)}
                  onCrash={() => showDetail(item)}
                />
              ))}
            </div>
            <p class="mp-feedback-hint faint">
              {tr(
                "„Übernehmen“ legt die gewählten Feedbacks und Abstürze als Issues an (mit Screenshots bzw. Crash-Log), Duplikate werden ergänzt; „Vorschau“ analysiert nur. ⌘-Klick wählt, ⇧-Klick wählt Bereiche, Leertaste schaltet um, Entf löscht in App Store Connect.",
                "“Import” creates issues from the chosen feedback and crashes (with screenshots or crash log), duplicates get an occurrence; “Preview” only analyses. ⌘-click selects, ⇧-click selects ranges, Space toggles, Delete removes in App Store Connect.",
              )}
            </p>
          </section>
          {wide ? (
            <aside class="mp-feedback-detail">
              {focused ? <ItemDetail item={focused} onDelete={() => void remove([focused.id])} chosen={selection.has(focused.id)} onToggle={() => toggle(focused.id)} /> : <EmptyState icon={FileSearch} title={tr("Kein Feedback gewählt", "No feedback selected")} />}
            </aside>
          ) : null}
        </div>
      ) : (
        <FreshList items={scanNew} />
      )}
    </div>
  );
}

function syncError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "tool_missing") return `${e.message} – ${tr("asc-feedback ist auf dem Rechner nicht installiert.", "asc-feedback is not installed on the host.")}`;
    if (e.code === "tool_outdated") return e.message;
    if (e.status === 409) return `${e.message} – ${tr("Issues brauchen ein GitHub-Remote.", "Issues need a GitHub remote.")}`;
    if (e.status === 404) return `${e.message} – ${tr("Kein App-Projekt erkannt.", "No app project detected.")}`;
  }
  return errorText(e);
}

/** Without `feedback-select`: the new items of the background scan only (sync takes all pending). */
function FreshList({ items }: { items: { id: string; kind: string; created_at?: string; comment?: string | null; build?: string | null; device?: string | null; screenshots?: unknown[] }[] }) {
  if (items.length === 0) return <p class="mp-feedback-hint faint">{tr("„Übernehmen“ legt neues TestFlight-Feedback (Screenshots, Kommentare, Abstürze) als Issues an, Duplikate werden ergänzt; „Vorschau“ analysiert nur.", "“Import” turns new TestFlight feedback (screenshots, comments, crashes) into issues, duplicates get an occurrence; “Preview” only analyses.")}</p>;
  return (
    <section class="mp-feedback-fresh">
      <h3>
        <Sparkles size={14} /> {items.length === 1 ? tr("1 neues Feedback", "1 new feedback") : tr(`${items.length} neue Feedbacks`, `${items.length} new feedbacks`)}
      </h3>
      {items.map((raw) => {
        const item: PendingFeedback = { id: raw.id, kind: raw.kind, created_at: raw.created_at ?? "", comment: raw.comment ?? null, build: raw.build ?? null, device: raw.device ?? null, screenshots: (raw.screenshots ?? []).filter((s): s is string => typeof s === "string") };
        return (
          <div key={item.id} class="mp-feedback-fresh__row">
            {item.kind === "crash" ? <Bug size={14} class="is-crash" /> : <Camera size={14} class="is-shot" />}
            <div class="grow">
              <div class="mp-feedback-card__text">{itemTitle(item)}</div>
              <div class="faint mp-feedback-card__meta">{itemMeta(item)}</div>
            </div>
            {item.screenshots.length > 0 ? <Thumb urls={item.screenshots} size={48} /> : null}
          </div>
        );
      })}
    </section>
  );
}

function ItemCard({
  item,
  chosen,
  focused,
  fresh,
  onToggle,
  onClick,
  onOpen,
  onContext,
  onCrash,
}: {
  item: PendingFeedback;
  chosen: boolean;
  focused: boolean;
  fresh: boolean;
  onToggle: () => void;
  onClick: (e: MouseEvent) => void;
  onOpen: () => void;
  onContext: (e: MouseEvent) => void;
  onCrash: () => void;
}) {
  const crash = item.kind === "crash";
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "nearest" });
  }, [focused]);
  return (
    <div
      ref={ref}
      class={`mp-feedback-card ${chosen ? "is-chosen" : ""} ${focused ? "is-focused" : ""} ${fresh ? "is-fresh" : ""} ${item.skipped ? "is-skipped" : ""}`}
      onClick={onClick}
      onDblClick={onOpen}
      onContextMenu={onContext}
      role="option"
      aria-selected={chosen}
    >
      <div class="mp-feedback-card__top">
        <span onClick={(e) => e.stopPropagation()}>
          <Checkbox checked={chosen} onChange={onToggle} />
        </span>
        {crash ? <Bug size={14} class="is-crash" /> : <Camera size={14} class="is-shot" />}
        {fresh ? <Pill tone="new">{tr("NEU", "NEW")}</Pill> : null}
        {item.skipped ? <Pill tone="neutral" title={tr("Ein früherer Lauf hielt es für nicht umsetzbar", "An earlier run judged it not actionable")}>{tr("übersprungen", "skipped")}</Pill> : null}
        <span class="mp-spacer" />
        <span class="faint mp-feedback-card__date" title={fmtDateTime(item.created_at)}>
          {fmtRelative(item.created_at)}
        </span>
      </div>
      <div class="mp-feedback-card__body">
        <div class="grow">
          <div class={`mp-feedback-card__text ${item.comment ? "" : "muted"}`}>{itemTitle(item)}</div>
          {item.crash ? <div class="mp-feedback-card__crash">{item.crash.headline}</div> : null}
          <div class="faint mp-feedback-card__meta">{[item.build, item.device].filter(Boolean).join(" · ")}</div>
        </div>
        <div class="mp-feedback-card__media">
          {item.screenshots.length > 0 ? <Thumb urls={item.screenshots} size={56} more={item.screenshots.length > 1 ? item.screenshots.length - 1 : undefined} /> : null}
          {crash && (item.crash || item.crash_log) ? (
            <button
              type="button"
              class="mp-feedback-logtile"
              title={tr("Crash-Log anzeigen", "Show crash log")}
              onClick={(e) => {
                e.stopPropagation();
                onCrash();
              }}
            >
              <FileSearch size={18} />
              <span>Log</span>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ItemDetail({ item, chosen, onToggle, onDelete }: { item: PendingFeedback; chosen?: boolean; onToggle?: () => void; onDelete?: () => void }) {
  const crash = item.crash;
  return (
    <div class="mp-feedback-itemdetail">
      <div class="row mp-feedback-itemdetail__head">
        {item.kind === "crash" ? <Bug size={16} class="is-crash" /> : <Camera size={16} class="is-shot" />}
        <strong class="grow">{item.kind === "crash" ? tr("Absturz", "Crash") : tr("Screenshot-Feedback", "Screenshot feedback")}</strong>
        {onToggle ? (
          <Button size="sm" variant={chosen ? "primary" : "default"} icon={Check} onClick={onToggle}>
            {chosen ? tr("Gewählt", "Chosen") : tr("Wählen", "Choose")}
          </Button>
        ) : null}
        {onDelete ? <IconButton size="sm" variant="danger" icon={Trash2} label={tr("In App Store Connect löschen", "Delete in App Store Connect")} onClick={onDelete} /> : null}
      </div>
      {item.comment ? <p class="mp-feedback-itemdetail__comment">{item.comment}</p> : <p class="muted">{itemTitle(item)}</p>}
      <dl class="mp-feedback-kv">
        <dt>{tr("Datum", "Date")}</dt>
        <dd>{fmtDateTime(item.created_at)}</dd>
        {item.build ? (
          <>
            <dt>Build</dt>
            <dd>{item.build}</dd>
          </>
        ) : null}
        {item.device ? (
          <>
            <dt>{tr("Gerät", "Device")}</dt>
            <dd>{item.device}</dd>
          </>
        ) : null}
        <dt>ID</dt>
        <dd class="mono">{item.id}</dd>
        {item.skipped ? (
          <>
            <dt>Status</dt>
            <dd>{tr("Früher übersprungen (nicht umsetzbar)", "Skipped before (not actionable)")}</dd>
          </>
        ) : null}
      </dl>
      {item.screenshots.length > 0 ? (
        <div class="mp-feedback-shots">
          {item.screenshots.map((_, i) => (
            <Thumb key={i} urls={item.screenshots} index={i} size={132} />
          ))}
        </div>
      ) : null}
      {crash ? (
        <section class="mp-feedback-crash">
          <h4>{tr("Analyse", "Analysis")}</h4>
          <div class="mp-feedback-crash__headline">{crash.headline}</div>
          <dl class="mp-feedback-kv">
            {crash.exception_type ? (
              <>
                <dt>Exception</dt>
                <dd class="mono">{crash.exception_type}</dd>
              </>
            ) : null}
            {crash.termination_reason ? (
              <>
                <dt>{tr("Grund", "Reason")}</dt>
                <dd class="mono">{crash.termination_reason}</dd>
              </>
            ) : null}
            {crash.signature ? (
              <>
                <dt>{tr("Signatur", "Signature")}</dt>
                <dd class="mono">{crash.signature}</dd>
              </>
            ) : null}
          </dl>
          {crash.frames.length > 0 ? (
            <>
              <h4>{tr("Abgestürzter Thread", "Crashed thread")}</h4>
              <ol class="mp-feedback-frames" start={0}>
                {crash.frames.map((f, i) => (
                  <li key={i}>{f}</li>
                ))}
              </ol>
            </>
          ) : null}
        </section>
      ) : null}
      {item.crash_log ? (
        <section class="mp-feedback-crash">
          <div class="row">
            <h4 class="grow">Crash-Log</h4>
            <IconButton size="sm" icon={Copy} label={tr("Kopieren", "Copy")} onClick={() => void navigator.clipboard?.writeText(item.crash_log ?? "").then(() => toast(tr("Kopiert", "Copied"), "success"))} />
            <IconButton size="sm" icon={Download} label={tr("Herunterladen", "Download")} onClick={() => download(`crash-${item.id}.txt`, item.crash_log ?? "")} />
          </div>
          <pre class="mp-feedback-log">{item.crash_log}</pre>
          <p class="faint mp-feedback-hint">{tr("„Übernehmen“ hängt den vollständigen Crash-Log an das Issue an; gleiche Abstürze werden als Vorkommen ergänzt.", "“Import” attaches the full crash log to the issue; identical crashes are added as occurrences.")}</p>
        </section>
      ) : null}
    </div>
  );
}

// ---- job ------------------------------------------------------------------------------------

function summary(report: FeedbackReport): string {
  if (report.results.length === 0) return tr("Kein neues Feedback", "No new feedback");
  const parts: string[] = [];
  if (report.created > 0) parts.push(report.dry_run ? tr(`${report.created} würden angelegt`, `${report.created} would be created`) : tr(`${report.created} neu`, `${report.created} new`));
  if (report.occurrences > 0) parts.push(tr(`${report.occurrences} zu bestehenden`, `${report.occurrences} to existing`));
  if (report.skipped > 0) parts.push(tr(`${report.skipped} übersprungen`, `${report.skipped} skipped`));
  if (report.errors > 0) parts.push(tr(`${report.errors} Fehler`, `${report.errors} errors`));
  const text = parts.join(" · ") || tr("Nichts zu tun", "Nothing to do");
  return report.dry_run ? `${tr("Vorschau", "Preview")}: ${text}` : text;
}

function resultIcon(r: FeedbackResult): { icon: LucideIcon; cls: string } {
  switch (r.action) {
    case "created":
      return { icon: r.type === "fix" ? Bug : r.type === "feature" ? Sparkles : WandSparkles, cls: "is-created" };
    case "occurrence":
      return { icon: GitMerge, cls: "is-occurrence" };
    case "skipped":
      return { icon: CircleMinus, cls: "is-muted" };
    case "already-imported":
      return { icon: CircleCheck, cls: "is-muted" };
    default:
      return { icon: OctagonX, cls: "is-error" };
  }
}

function resultSubtitle(r: FeedbackResult): string {
  switch (r.action) {
    case "created": {
      const kind = r.type === "fix" ? tr("Fehler", "Bug") : r.type === "feature" ? "Feature" : r.type === "improvement" ? tr("Verbesserung", "Improvement") : (r.type ?? "Issue");
      return `${tr("Neu", "New")} · ${kind}`;
    }
    case "occurrence":
      return r.reason === "crash-signature" ? tr("Gleicher Absturz, Vorkommen ergänzt", "Same crash, occurrence added") : tr("Duplikat, Vorkommen ergänzt", "Duplicate, occurrence added");
    case "skipped":
      return `${tr("Nicht umsetzbar", "Not actionable")} · ${r.feedback_id}`;
    case "already-imported":
      return tr("Bereits übernommen", "Already imported");
    default:
      return `${tr("Fehler", "Error")} · ${r.feedback_id}`;
  }
}

function JobCard({ job, app, onRunReal, onDeleteImported }: { job: FeedbackJob; app: FeedbackApp; onRunReal?: () => void; onDeleteImported?: () => void }) {
  const now = useNow(1000);
  const [showLog, setShowLog] = useState(false);
  const logRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (showLog && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [showLog, job.log.length]);
  const results = useMemo(() => (job.report?.results ?? []).filter((r) => r.action !== "already-imported"), [job.report]);
  const scope = job.ids ? (job.ids.length === 1 ? tr("1 Feedback", "1 feedback") : tr(`${job.ids.length} Feedbacks`, `${job.ids.length} feedbacks`)) : tr("alle offenen", "all pending");
  return (
    <section class={`mp-feedback-job is-${job.state}`}>
      <div class="mp-feedback-job__head">
        {job.state === "running" ? <Spinner size={16} /> : job.state === "failed" ? <OctagonX size={16} class="is-error" /> : <CircleCheck size={16} class="is-done" />}
        <div class="grow">
          <div class="mp-feedback-job__title">
            {job.state === "running"
              ? job.dry_run
                ? tr("Vorschau läuft …", "Preview running …")
                : tr("Feedback wird übernommen …", "Importing feedback …")
              : job.state === "failed"
                ? (job.error ?? tr("Fehlgeschlagen", "Failed"))
                : job.report
                  ? summary(job.report)
                  : tr("Fertig", "Done")}
          </div>
          <div class="faint mp-feedback-job__sub">
            {job.state === "running" ? (
              <span class="mono truncate">{job.log.at(-1) ?? tr("Startet …", "Starting …")}</span>
            ) : (
              <span>
                {fmtRelative(job.finished_at ?? job.started_at, now)}
                {job.report?.backlog ? ` · ${tr("Board", "Board")} „${job.report.backlog}“` : ""}
              </span>
            )}
          </div>
        </div>
        <div class="mp-feedback-job__stats faint">
          <span>{scope}</span>
          <span>{fmtDuration((job.finished_at ?? now) - job.started_at)}</span>
          {job.initialized ? <Pill tone="info">{tr("eingerichtet", "set up")}</Pill> : null}
        </div>
      </div>
      {job.state === "running" ? <div class="mp-feedback-job__bar" /> : null}
      {results.length > 0 ? (
        <ul class="mp-feedback-results">
          {results.map((r) => {
            const { icon: Icon, cls } = resultIcon(r);
            const clickable = !!r.issue && r.issue.number > 0 && !job.report?.dry_run;
            const title = r.issue ? (r.issue.number > 0 ? `#${r.issue.number} ${r.issue.title}` : r.issue.title) : (r.error ?? r.reason ?? r.feedback_id);
            return (
              <li key={`${r.feedback_id}-${r.action}`} class={clickable ? "is-link" : ""} onClick={clickable ? () => openIssues(app.dir, r.issue!.number) : undefined} title={clickable ? tr("Issue öffnen", "Open issue") : undefined}>
                <Icon size={15} class={cls} />
                <div class="grow">
                  <div class="mp-feedback-results__title">{title}</div>
                  <div class="faint mp-feedback-results__sub">{resultSubtitle(r)}</div>
                  {r.warnings.map((w) => (
                    <div key={w} class="mp-feedback-results__warn">
                      {w}
                    </div>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      <div class="mp-feedback-job__foot">
        {job.log.length > 0 ? (
          <Button size="sm" variant="ghost" onClick={() => setShowLog(!showLog)}>
            {showLog ? tr("Protokoll ausblenden", "Hide log") : tr(`Protokoll (${job.log.length})`, `Log (${job.log.length})`)}
          </Button>
        ) : null}
        <span class="mp-spacer" />
        {onRunReal ? (
          <Button size="sm" variant="primary" icon={ArrowDownToLine} onClick={onRunReal} disabled={!app.repo}>
            {tr("Jetzt übernehmen", "Import now")}
          </Button>
        ) : null}
        {onDeleteImported ? (
          <Button size="sm" variant="danger" icon={Trash2} onClick={onDeleteImported}>
            {tr("Übernommenes Feedback in App Store Connect löschen", "Delete imported feedback in App Store Connect")}
          </Button>
        ) : null}
      </div>
      {showLog ? (
        <pre ref={logRef} class="mp-feedback-log">
          {job.log.slice(-300).join("\n")}
        </pre>
      ) : null}
    </section>
  );
}
