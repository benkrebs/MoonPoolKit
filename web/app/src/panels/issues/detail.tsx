// Issue detail: header with state, labels/assignees (sidebar when wide), Markdown thread and comment composer.
// Edits are optimistic with rollback and a toast on failure (like the iOS app).

import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { ArrowLeft, CircleCheck, CircleDot, Copy, Ellipsis, ExternalLink, Hash, Link as LinkIcon, MessageSquare, Pencil, Send, Settings2, Trash, X } from "lucide-preact";
import { fmtDateTime, fmtRelative, tr } from "../../i18n.ts";
import type { GHComment, GHIssue, GHIssueDetail, GHLabel, GHRepo, GHStatusOption, GHUser } from "../../lib/github-model.ts";
import { features } from "../../state/store.ts";
import { Button, EmptyState, IconButton, Spinner } from "../../ui/controls.tsx";
import { useAsync } from "../../ui/hooks.ts";
import { confirmDialog, openMenu, toast } from "../../ui/overlay.tsx";
import { ghComment, ghDeleteIssue, ghErrorMessage, ghIssue, ghUpdateIssue, type IssuePatch } from "./api.ts";
import { useElementWidth } from "./common.tsx";
import { Avatar, CLOSED_COLOR, copyText, LabelPill, Markdown, MarkdownEditor, OPEN_COLOR, openIssueEditor, pickAssignees, pickLabels, StatusPill } from "./shared.tsx";

const PENDING = "pending-";

/** Unsent comments per issue (kept when the detail closes). */
const commentDrafts = new Map<string, string>();

function toIssue(d: GHIssueDetail): GHIssue {
  const { body: _body, comments, ...rest } = d;
  return { ...rest, comments: comments.filter((c) => !c.id.startsWith(PENDING)).length };
}

function when(iso: string): string {
  const ms = new Date(iso).getTime();
  return Math.abs(Date.now() - ms) < 7 * 86_400_000 ? fmtRelative(iso) : fmtDateTime(iso);
}

export interface IssueDetailProps {
  repo: GHRepo;
  dir: string;
  number: number;
  /** List entry for the header before the detail has loaded. */
  preview: GHIssue | undefined;
  users: GHUser[] | undefined;
  labels: GHLabel[] | undefined;
  /** Narrow layout: back to the list. */
  onBack?: () => void;
  /** Wide layout: close the detail. */
  onClose?: () => void;
  onUpsert: (issue: GHIssue) => void;
  onDeleted: (number: number) => void;
  /** Link to another issue of the repo. */
  onIssue: (number: number) => void;
  statusOption: (issueId: string) => GHStatusOption | undefined;
}

export function IssueDetail(props: IssueDetailProps) {
  const { repo, dir, number, users, onUpsert } = props;
  const q = useAsync((signal) => ghIssue(dir, number, signal), [number, repo.full_name]);
  const [detail, setDetail] = useState<GHIssueDetail | undefined>(undefined);
  const [stateBusy, setStateBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const draftKey = `${repo.full_name}#${number}`;
  const [text, setTextState] = useState(() => commentDrafts.get(draftKey) ?? "");
  const [uploads, setUploads] = useState(0);
  const [sending, setSending] = useState(false);
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const sidebar = width >= 820;

  useEffect(() => {
    if (q.data) setDetail(q.data);
  }, [q.data]);
  useEffect(() => {
    if (detail) onUpsert(toIssue(detail));
  }, [detail]);

  const setText = (v: string): void => {
    setTextState(v);
    if (v) commentDrafts.set(draftKey, v);
    else commentDrafts.delete(draftKey);
  };

  const head: GHIssue | GHIssueDetail | undefined = detail ?? props.preview;
  const canDelete = features.value.has("gh-issue-delete") && (repo.viewer_permission === "ADMIN" || repo.viewer_permission === null);
  const labelMeta = (name: string): GHLabel => props.labels?.find((l) => l.name === name) ?? { name, color: "8b949e" };

  /** Applies `apply` locally, sends `change`, restores the previous state when GitHub rejects it. */
  const update = async (change: IssuePatch, apply: (d: GHIssueDetail) => GHIssueDetail): Promise<boolean> => {
    if (!detail) return false;
    const prev = detail;
    const next = { ...apply(detail), updated_at: new Date().toISOString() };
    setDetail(next);
    try {
      const issue = await ghUpdateIssue(dir, number, change);
      setDetail((d) => (d ? { ...d, ...issue, body: d.body, comments: d.comments } : d));
      return true;
    } catch (e) {
      setDetail(prev);
      toast(ghErrorMessage(e), "error");
      return false;
    }
  };

  const toggleState = async (): Promise<void> => {
    if (!detail) return;
    const target = detail.state === "open" ? "closed" : "open";
    setStateBusy(true);
    const ok = await update({ state: target }, (d) => ({ ...d, state: target }));
    setStateBusy(false);
    if (ok) toast(target === "closed" ? tr(`#${number} geschlossen.`, `#${number} closed.`) : tr(`#${number} wieder geöffnet.`, `#${number} reopened.`), "success");
  };

  const editLabels = async (): Promise<void> => {
    if (!detail) return;
    const current = detail.labels.map((l) => l.name).sort();
    const next = await pickLabels(repo.full_name, dir, current);
    if (!next || next.join("\n") === current.join("\n")) return;
    await update({ labels: next }, (d) => ({ ...d, labels: next.map(labelMeta) }));
  };

  const editAssignees = async (): Promise<void> => {
    if (!detail) return;
    const current = [...detail.assignees].sort();
    const next = await pickAssignees(repo.full_name, current);
    if (!next || next.join("\n") === current.join("\n")) return;
    await update({ assignees: next }, (d) => ({ ...d, assignees: next }));
  };

  const edit = async (): Promise<void> => {
    if (!detail) return;
    await openIssueEditor({
      mode: "edit",
      repo: repo.full_name,
      repoUrl: repo.url,
      path: dir,
      initial: { title: detail.title, body: detail.body },
      onSave: async (d) => {
        const change: IssuePatch = {};
        if (d.title !== detail.title) change.title = d.title;
        if (d.body !== detail.body) change.body = d.body;
        if (Object.keys(change).length === 0) return;
        const issue = await ghUpdateIssue(dir, number, change);
        setDetail((cur) => (cur ? { ...cur, ...issue, body: d.body, comments: cur.comments } : cur));
      },
    });
  };

  const remove = async (): Promise<void> => {
    if (!detail) return;
    const ok = await confirmDialog({
      title: tr(`#${number} löschen?`, `Delete #${number}?`),
      message: tr(
        `„${detail.title}“ verschwindet samt Kommentaren aus GitHub und lässt sich nicht wiederherstellen. Nur Admins des Repositorys dürfen löschen.`,
        `"${detail.title}" disappears from GitHub with all comments and cannot be restored. Only admins of the repository can delete issues.`,
      ),
      confirm: tr("Endgültig löschen", "Delete permanently"),
      danger: true,
    });
    if (!ok) return;
    setDeleting(true);
    try {
      await ghDeleteIssue(dir, number);
      toast(tr(`#${number} gelöscht.`, `#${number} deleted.`), "success");
      props.onDeleted(number);
    } catch (e) {
      toast(ghErrorMessage(e), "error");
    } finally {
      setDeleting(false);
    }
  };

  const send = async (thenToggle: boolean): Promise<void> => {
    const body = text.trim();
    if (!detail || uploads > 0 || sending) return;
    if (!body) {
      if (thenToggle) await toggleState();
      return;
    }
    const now = new Date().toISOString();
    const pending: GHComment = { id: `${PENDING}${Date.now()}`, author: repo.viewer_login || tr("Du", "You"), body, created_at: now, url: "" };
    setDetail((d) => (d ? { ...d, comments: [...d.comments, pending] } : d));
    setText("");
    setSending(true);
    try {
      const c = await ghComment(dir, number, body);
      setDetail((d) => (d ? { ...d, updated_at: now, comments: d.comments.map((x) => (x.id === pending.id ? c : x)) } : d));
      if (thenToggle) await toggleState();
    } catch (e) {
      setDetail((d) => (d ? { ...d, comments: d.comments.filter((x) => x.id !== pending.id) } : d));
      setText(body);
      toast(tr(`Kommentar nicht gesendet: ${ghErrorMessage(e)}`, `Comment not sent: ${ghErrorMessage(e)}`), "error");
    } finally {
      setSending(false);
    }
  };

  const moreMenu = (e: MouseEvent): void => {
    if (!head) return;
    openMenu(
      e.currentTarget as HTMLElement,
      [
        { label: tr("Titel & Text bearbeiten", "Edit title & body"), icon: Pencil, disabled: !detail, onSelect: () => void edit() },
        { label: head.state === "open" ? tr("Schließen", "Close") : tr("Wieder öffnen", "Reopen"), icon: head.state === "open" ? CircleCheck : CircleDot, disabled: !detail, onSelect: () => void toggleState() },
        { label: tr("Auf GitHub öffnen", "Open on GitHub"), icon: ExternalLink, separator: true, onSelect: () => window.open(head.url, "_blank", "noopener") },
        { label: tr("Link kopieren", "Copy link"), icon: LinkIcon, onSelect: () => void copyText(head.url) },
        { label: tr("Nummer kopieren", "Copy number"), icon: Hash, onSelect: () => void copyText(`#${number}`, tr("Nummer kopiert", "Number copied")) },
        ...(canDelete ? [{ label: tr("Löschen…", "Delete…"), icon: Trash, danger: true, separator: true, disabled: !detail || deleting, onSelect: () => void remove() }] : []),
      ],
      { alignRight: true },
    );
  };

  if (!head && q.error) {
    return (
      <div class="mp-issues-detail" ref={ref}>
        <DetailBar {...props} />
        <EmptyState icon={CircleDot} title={tr("Issue nicht geladen", "Issue not loaded")} action={<Button onClick={q.reload}>{tr("Erneut versuchen", "Try again")}</Button>}>
          {ghErrorMessage(q.error)}
        </EmptyState>
      </div>
    );
  }
  if (!head) {
    return (
      <div class="mp-issues-detail" ref={ref}>
        <DetailBar {...props} />
        <div class="mp-issues-loading">
          <Spinner size={20} />
        </div>
      </div>
    );
  }

  const status = props.statusOption(head.id);
  const stateColor = head.state === "open" ? OPEN_COLOR : CLOSED_COLOR;
  const commentCount = detail ? detail.comments.length : typeof head.comments === "number" ? head.comments : 0;

  const labelsSection = (
    <section class="mp-issues-side__sec">
      <header>
        <span>{tr("Labels", "Labels")}</span>
        <IconButton size="sm" icon={Settings2} label={tr("Labels ändern", "Edit labels")} disabled={!detail} onClick={() => void editLabels()} />
      </header>
      <div class="mp-issues-side__pills">
        {head.labels.length === 0 ? <span class="faint">{tr("Keine", "None")}</span> : head.labels.map((l) => <LabelPill key={l.name} label={l} onClick={() => void editLabels()} />)}
      </div>
    </section>
  );
  const assigneesSection = (
    <section class="mp-issues-side__sec">
      <header>
        <span>{tr("Zuständig", "Assignees")}</span>
        <IconButton size="sm" icon={Settings2} label={tr("Zuständige ändern", "Edit assignees")} disabled={!detail} onClick={() => void editAssignees()} />
      </header>
      <div class="mp-issues-side__people">
        {head.assignees.length === 0 ? (
          <span class="faint">
            {tr("Niemand", "Nobody")}
            {repo.viewer_login && detail ? (
              <>
                {" – "}
                <button type="button" class="mp-link" onClick={() => void update({ assignees: [repo.viewer_login] }, (d) => ({ ...d, assignees: [repo.viewer_login] }))}>
                  {tr("mir zuweisen", "assign yourself")}
                </button>
              </>
            ) : null}
          </span>
        ) : (
          head.assignees.map((l) => (
            <a key={l} class="mp-issues-person" href={`https://github.com/${encodeURIComponent(l)}`} target="_blank" rel="noopener noreferrer">
              <Avatar login={l} users={users} size={20} />
              {l}
            </a>
          ))
        )}
      </div>
    </section>
  );
  const projectSection = status ? (
    <section class="mp-issues-side__sec">
      <header>
        <span>{tr("Board", "Board")}</span>
      </header>
      <div>
        <StatusPill option={status} />
      </div>
    </section>
  ) : null;

  return (
    <div class={`mp-issues-detail ${sidebar ? "has-sidebar" : ""}`} ref={ref}>
      <DetailBar {...props} />
      <div class="mp-issues-detail__scroll">
        <header class="mp-issues-head">
          <h2 class="mp-issues-head__title">
            {head.title} <span class="mp-issues-head__num">#{number}</span>
            <IconButton size="sm" icon={Pencil} label={tr("Titel & Text bearbeiten", "Edit title & body")} disabled={!detail} onClick={() => void edit()} />
          </h2>
          <div class="mp-issues-head__meta">
            <button
              type="button"
              class={`mp-issues-state is-${head.state}`}
              style={{ background: `color-mix(in srgb, ${stateColor} 20%, transparent)`, color: stateColor, borderColor: `color-mix(in srgb, ${stateColor} 50%, transparent)` }}
              disabled={!detail || stateBusy}
              title={head.state === "open" ? tr("Klicken zum Schließen", "Click to close") : tr("Klicken zum Wiedereröffnen", "Click to reopen")}
              onClick={() => void toggleState()}
            >
              {stateBusy ? <Spinner size={12} /> : head.state === "open" ? <CircleDot size={13} /> : <CircleCheck size={13} />}
              {head.state === "open" ? tr("Offen", "Open") : tr("Geschlossen", "Closed")}
            </button>
            <span class="muted">
              <b>{head.author}</b> {tr("hat", "opened")} <span title={fmtDateTime(head.created_at)}>{fmtRelative(head.created_at)}</span> {tr("eröffnet", "")} · {tr("aktualisiert", "updated")} <span title={fmtDateTime(head.updated_at)}>{fmtRelative(head.updated_at)}</span> ·{" "}
              <MessageSquare size={11} /> {commentCount}
            </span>
            <span class="mp-spacer" />
            <Button size="sm" variant="subtle" icon={head.state === "open" ? CircleCheck : CircleDot} disabled={!detail || stateBusy} onClick={() => void toggleState()}>
              {head.state === "open" ? tr("Schließen", "Close") : tr("Wieder öffnen", "Reopen")}
            </Button>
            <IconButton size="sm" icon={ExternalLink} label={tr("Auf GitHub öffnen", "Open on GitHub")} onClick={() => window.open(head.url, "_blank", "noopener")} />
            <IconButton size="sm" icon={Ellipsis} label={tr("Mehr", "More")} onClick={moreMenu} />
          </div>
          {!sidebar ? (
            <div class="mp-issues-inline-side">
              {labelsSection}
              {assigneesSection}
              {projectSection}
            </div>
          ) : null}
        </header>

        <div class="mp-issues-detail__cols">
          <div class="mp-issues-thread">
            {!detail ? (
              <div class="mp-issues-loading">
                <Spinner size={18} />
              </div>
            ) : (
              <>
                <ThreadPart author={detail.author} at={detail.created_at} users={users} first url={detail.url}>
                  {detail.body.trim() ? <Markdown text={detail.body} repoUrl={repo.url} repoFullName={repo.full_name} onIssue={props.onIssue} /> : <p class="faint mp-issues-part__empty">{tr("Keine Beschreibung.", "No description.")}</p>}
                </ThreadPart>
                {detail.comments.map((c) => (
                  <ThreadPart key={c.id} author={c.author} at={c.created_at} users={users} url={c.url} pending={c.id.startsWith(PENDING)}>
                    <Markdown text={c.body} repoUrl={repo.url} repoFullName={repo.full_name} onIssue={props.onIssue} />
                  </ThreadPart>
                ))}
                <div class="mp-issues-reply">
                  <Avatar login={repo.viewer_login || "?"} users={users} size={28} />
                  <div class="mp-issues-reply__box">
                    <MarkdownEditor
                      value={text}
                      onValue={setText}
                      path={dir}
                      repoUrl={repo.url}
                      repoFullName={repo.full_name}
                      rows={4}
                      placeholder={tr("Kommentar schreiben … (Markdown, Bilder per Einfügen/Ziehen)", "Write a comment … (Markdown, paste/drop images)")}
                      onSubmit={() => void send(false)}
                      onUploadsChange={setUploads}
                    />
                    <div class="mp-issues-reply__actions">
                      <span class="mp-spacer" />
                      <Button variant="subtle" size="sm" icon={head.state === "open" ? CircleCheck : CircleDot} disabled={uploads > 0 || sending || stateBusy} onClick={() => void send(true)}>
                        {head.state === "open"
                          ? text.trim()
                            ? tr("Kommentieren & schließen", "Comment & close")
                            : tr("Issue schließen", "Close issue")
                          : text.trim()
                            ? tr("Kommentieren & wieder öffnen", "Comment & reopen")
                            : tr("Wieder öffnen", "Reopen")}
                      </Button>
                      <Button variant="primary" size="sm" icon={Send} busy={sending} disabled={!text.trim() || uploads > 0} onClick={() => void send(false)}>
                        {tr("Kommentieren", "Comment")}
                      </Button>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
          {sidebar ? (
            <aside class="mp-issues-side">
              {labelsSection}
              {assigneesSection}
              {projectSection}
              <section class="mp-issues-side__sec">
                <header>
                  <span>{tr("Details", "Details")}</span>
                </header>
                <dl class="mp-issues-side__dl">
                  <dt>{tr("Autor", "Author")}</dt>
                  <dd>{head.author}</dd>
                  <dt>{tr("Erstellt", "Created")}</dt>
                  <dd title={fmtDateTime(head.created_at)}>{when(head.created_at)}</dd>
                  <dt>{tr("Aktualisiert", "Updated")}</dt>
                  <dd title={fmtDateTime(head.updated_at)}>{when(head.updated_at)}</dd>
                </dl>
                <div class="mp-issues-side__links">
                  <button type="button" class="mp-link" onClick={() => void copyText(head.url)}>
                    <Copy size={12} /> {tr("Link kopieren", "Copy link")}
                  </button>
                  {canDelete ? (
                    <button type="button" class="mp-link mp-issues-side__danger" disabled={!detail || deleting} onClick={() => void remove()}>
                      <Trash size={12} /> {tr("Issue löschen", "Delete issue")}
                    </button>
                  ) : null}
                </div>
              </section>
            </aside>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function DetailBar({ onBack, onClose, number, repo }: IssueDetailProps) {
  if (!onBack && !onClose) return null;
  return (
    <div class="mp-issues-detailbar">
      {onBack ? (
        <Button variant="ghost" size="sm" icon={ArrowLeft} onClick={onBack}>
          {tr("Alle Issues", "All issues")}
        </Button>
      ) : (
        <span class="faint mp-issues-detailbar__crumb">
          {repo.name} · #{number}
        </span>
      )}
      <span class="mp-spacer" />
      {onClose ? <IconButton size="sm" icon={X} label={tr("Detail schließen", "Close detail")} onClick={onClose} /> : null}
    </div>
  );
}

function ThreadPart({ author, at, users, url, first, pending, children }: { author: string; at: string; users: GHUser[] | undefined; url?: string; first?: boolean; pending?: boolean; children: ComponentChildren }) {
  return (
    <article class={`mp-issues-part ${first ? "is-first" : ""} ${pending ? "is-pending" : ""}`}>
      <Avatar login={author || "?"} users={users} size={28} />
      <div class="mp-issues-part__box">
        <header class="mp-issues-part__head">
          <b>{author || "?"}</b>
          {url ? (
            <a href={url} target="_blank" rel="noopener noreferrer" class="muted" title={fmtDateTime(at)}>
              {when(at)}
            </a>
          ) : (
            <span class="muted" title={fmtDateTime(at)}>
              {when(at)}
            </span>
          )}
          {pending ? (
            <span class="faint row">
              <Spinner size={10} /> {tr("wird gesendet", "sending")}
            </span>
          ) : null}
        </header>
        <div class="mp-issues-part__body">{children}</div>
      </div>
    </article>
  );
}
