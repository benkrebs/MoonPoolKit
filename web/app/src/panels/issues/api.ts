// `/api/gh/*` and inbox calls shared by the Issues and Board panels, plus per-repo caches (labels, assignable
// users) and the chosen project per repo.

import { signal } from "@preact/signals";
import { ApiError, api, del, get, patch, post, upload, type UploadProgress } from "../../api/http.ts";
import { tr } from "../../i18n.ts";
import {
  issueQuery,
  type GHComment,
  type GHIssue,
  type GHIssueDetail,
  type GHIssueFilter,
  type GHLabel,
  type GHProject,
  type GHProjectSummary,
  type GHRepo,
  type GHUser,
} from "../../lib/github-model.ts";

export const ghRepo = (path: string, signal?: AbortSignal): Promise<GHRepo> => get<GHRepo>("/api/gh/repo", { path }, signal);

export async function ghIssues(path: string, filter: GHIssueFilter, signal?: AbortSignal, limit = 100): Promise<GHIssue[]> {
  return (await get<{ issues: GHIssue[] }>("/api/gh/issues", issueQuery(path, filter, limit), signal)).issues;
}

export async function ghIssue(path: string, number: number, signal?: AbortSignal): Promise<GHIssueDetail> {
  return (await get<{ issue: GHIssueDetail }>("/api/gh/issue", { path, number }, signal)).issue;
}

export async function ghCreateIssue(path: string, body: { title: string; body: string; labels: string[]; assignees: string[] }): Promise<GHIssue> {
  return (await post<{ issue: GHIssue }>("/api/gh/issues", { path, ...body })).issue;
}

export interface IssuePatch {
  title?: string;
  body?: string;
  state?: "open" | "closed";
  labels?: string[];
  assignees?: string[];
}

export async function ghUpdateIssue(path: string, number: number, change: IssuePatch): Promise<GHIssue> {
  return (await patch<{ issue: GHIssue }>("/api/gh/issue", { path, number, ...change })).issue;
}

export async function ghDeleteIssue(path: string, number: number): Promise<void> {
  await del("/api/gh/issue", { path, number });
}

export async function ghComment(path: string, number: number, body: string): Promise<GHComment> {
  return (await post<{ comment: GHComment }>("/api/gh/comment", { path, number, body })).comment;
}

export async function ghCreateLabel(path: string, label: { name: string; color: string; description?: string }): Promise<GHLabel> {
  return (await post<{ label: GHLabel }>("/api/gh/labels", { path, ...label })).label;
}

export function ghUpload(path: string, file: Blob, name: string, onProgress?: (p: UploadProgress) => void): Promise<{ url: string; markdown: string }> {
  return upload<{ url: string; markdown: string }>("/api/gh/upload", file, { path, name }, onProgress);
}

export async function ghProjects(path: string, signal?: AbortSignal): Promise<GHProjectSummary[]> {
  return (await get<{ projects: GHProjectSummary[] }>("/api/gh/projects", { path }, signal)).projects;
}

export async function ghProject(id: string, signal?: AbortSignal): Promise<GHProject> {
  return (await get<{ project: GHProject }>("/api/gh/project", { id }, signal)).project;
}

/** `optionId: null` clears the status ("no status"). */
export async function ghMoveItem(projectId: string, itemId: string, fieldId: string, optionId: string | null): Promise<void> {
  await post("/api/gh/project/move", { project_id: projectId, item_id: itemId, field_id: fieldId, option_id: optionId });
}

export async function ghAddToProject(projectId: string, contentId: string): Promise<string> {
  return (await post<{ item_id: string }>("/api/gh/project/add", { project_id: projectId, content_id: contentId })).item_id;
}

/** Background-scan items of `repo` are no longer new (`number`: an issue the user just created). */
export async function markIssuesSeen(repo: string, number?: number): Promise<void> {
  try {
    await api("/api/inbox/seen", { method: "POST", body: { kind: "github", repo, ...(number ? { number } : {}) } });
  } catch {
    // The inbox is optional (feature flag); a failed mark only keeps the NEW badge.
  }
}

// ---- caches ---------------------------------------------------------------------------------

interface RepoMeta {
  labels: GHLabel[];
  users: GHUser[];
  loaded: boolean;
}

/** repo full name → labels + assignable users (shared by all panels of the repo). */
export const repoMeta = signal<Record<string, RepoMeta>>({});
const metaLoads = new Map<string, Promise<void>>();

function setMeta(repo: string, change: Partial<RepoMeta>): void {
  const current = repoMeta.value[repo] ?? { labels: [], users: [], loaded: false };
  repoMeta.value = { ...repoMeta.value, [repo]: { ...current, ...change } };
}

const byName = (a: GHLabel, b: GHLabel): number => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

/** Loads labels and users of a repo once (again with `force`). */
export function loadRepoMeta(repo: string, path: string, force = false): Promise<void> {
  const pending = metaLoads.get(repo);
  if (pending && !force) return pending;
  const load = (async () => {
    const [labels, users] = await Promise.all([
      get<{ labels: GHLabel[] }>("/api/gh/labels", { path }).then((r) => r.labels.sort(byName)).catch(() => null),
      get<{ users: GHUser[] }>("/api/gh/assignees", { path }).then((r) => r.users).catch(() => null),
    ]);
    setMeta(repo, { ...(labels ? { labels } : {}), ...(users ? { users } : {}), loaded: true });
  })();
  metaLoads.set(repo, load);
  return load;
}

export function addLabelToMeta(repo: string, label: GHLabel): void {
  const labels = [...(repoMeta.value[repo]?.labels ?? []).filter((l) => l.name !== label.name), label].sort(byName);
  setMeta(repo, { labels });
}

const PROJECT_KEY = "moonpool.web.gh.project.";

/** Project chosen for a repo (shared by the board and the issue list's status pills). */
export function storedProjectId(repo: string): string | null {
  try {
    return localStorage.getItem(PROJECT_KEY + repo.toLowerCase());
  } catch {
    return null;
  }
}

export function storeProjectId(repo: string, id: string | null): void {
  try {
    if (id) localStorage.setItem(PROJECT_KEY + repo.toLowerCase(), id);
    else localStorage.removeItem(PROJECT_KEY + repo.toLowerCase());
  } catch {
    // storage disabled
  }
}

// ---- errors ---------------------------------------------------------------------------------

export type GHProblemKind = "no_repo" | "gh_missing" | "auth" | "outdated" | "failed";

export function problemKind(error: unknown): GHProblemKind {
  if (!(error instanceof ApiError)) return "failed";
  switch (error.code) {
    case "not_a_github_repo":
    case "not_a_repository":
      return "no_repo";
    case "gh_missing":
      return "gh_missing";
    case "gh_auth":
      return "auth";
    default:
      if (error.status === 501) return "gh_missing";
      if (error.code === "http_404") return "outdated";
      return "failed";
  }
}

/** Short user-facing text for an action error (toasts). */
export function ghErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case "gh_timeout":
        return tr("GitHub antwortet nicht (Zeitüberschreitung). Versuch es gleich noch einmal.", "GitHub is not responding (timeout). Try again in a moment.");
      case "body_too_large":
        return tr("Das Bild ist zu groß (höchstens 10 MB).", "The image is too large (10 MB max).");
      case "not_an_image":
        return tr("Nur Bilder können hochgeladen werden.", "Only images can be uploaded.");
      case "gh_auth":
        return tr("Nicht bei GitHub angemeldet – führe auf dem Rechner „gh auth login“ aus.", "Not signed in to GitHub – run \"gh auth login\" on the host.");
      case "gh_missing":
        return tr("Die GitHub-CLI „gh“ fehlt auf dem Rechner.", "The GitHub CLI \"gh\" is missing on the host.");
      default:
        return error.message;
    }
  }
  return error instanceof Error ? error.message : String(error);
}
