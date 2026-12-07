// `/api/git/*` types and calls (server: src/git.ts) plus the grouping of changed files for the Git panel.

import { get, post } from "../../api/http.ts";

export type GitFileStatus = "modified" | "added" | "deleted" | "renamed" | "copied" | "untracked" | "conflicted" | "typechange";

export interface GitFile {
  /** Repo-relative path. */
  path: string;
  orig_path?: string;
  /** Porcelain v2 index (X) and worktree (Y) codes; "." = unchanged. */
  index: string;
  worktree: string;
  status: GitFileStatus;
  staged: boolean;
}

export interface GitStatus {
  root: string;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  clean: boolean;
  files: GitFile[];
}

export interface GitCommitInfo {
  sha: string;
  short: string;
  subject: string;
  author: string;
  date: string;
}

export interface GitCommitResult {
  sha: string;
  short: string;
  branch: string | null;
  pushed: boolean;
  output: string;
  push_error?: string;
}

export const gitStatus = (path: string, signal?: AbortSignal): Promise<GitStatus> => get<GitStatus>("/api/git/status", { path }, signal);

export const gitDiff = (root: string, file: string, staged: boolean, signal?: AbortSignal): Promise<{ diff: string; truncated: boolean }> =>
  get<{ diff: string; truncated: boolean }>("/api/git/diff", { path: root, file, staged }, signal);

export async function gitLog(path: string, limit: number, signal?: AbortSignal): Promise<GitCommitInfo[]> {
  return (await get<{ commits: GitCommitInfo[] }>("/api/git/log", { path, limit }, signal)).commits;
}

export const gitCommit = (path: string, message: string, files: string[] | undefined, push: boolean): Promise<GitCommitResult> =>
  post<GitCommitResult>("/api/git/commit", { path, message, ...(files ? { files } : {}), push });

export const gitPush = (path: string): Promise<{ output: string }> => post<{ output: string }>("/api/git/push", { path });

export const gitPull = (path: string): Promise<{ output: string }> => post<{ output: string }>("/api/git/pull", { path });

// ---- grouping -------------------------------------------------------------------------------

export type GitGroup = "conflicted" | "staged" | "changed" | "untracked";

export const GROUP_ORDER: GitGroup[] = ["conflicted", "staged", "changed", "untracked"];

/** One row of the change list: a file in one group; `staged` selects the index or worktree diff. */
export interface GitEntry {
  key: string;
  group: GitGroup;
  file: GitFile;
  staged: boolean;
  /** Status letter shown in the badge (M, A, D, R, C, T, U, !). */
  letter: string;
}

function letterFor(code: string, status: GitFileStatus): string {
  if (status === "untracked") return "U";
  if (status === "conflicted") return "!";
  return code !== "." && code !== "?" ? code : (status[0] ?? "M").toUpperCase();
}

/**
 * Change list rows. A file staged and modified again shows up twice (staged + changed) so both diffs are reachable;
 * untracked and conflicted files have their own groups. Sorted by path within a group.
 */
export function gitEntries(files: GitFile[]): GitEntry[] {
  const out: GitEntry[] = [];
  for (const file of files) {
    if (file.status === "conflicted") {
      out.push({ key: `X:${file.path}`, group: "conflicted", file, staged: false, letter: "!" });
    } else if (file.status === "untracked") {
      out.push({ key: `U:${file.path}`, group: "untracked", file, staged: false, letter: "U" });
    } else {
      if (file.index !== "." && file.index !== "?") out.push({ key: `S:${file.path}`, group: "staged", file, staged: true, letter: letterFor(file.index, file.status) });
      if (file.worktree !== "." && file.worktree !== "?") out.push({ key: `W:${file.path}`, group: "changed", file, staged: false, letter: letterFor(file.worktree, file.status) });
    }
  }
  const rank = (g: GitGroup): number => GROUP_ORDER.indexOf(g);
  return out.sort((a, b) => rank(a.group) - rank(b.group) || a.file.path.localeCompare(b.file.path, undefined, { numeric: true }));
}
