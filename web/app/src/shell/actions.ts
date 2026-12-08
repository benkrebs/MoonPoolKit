// Cross-panel navigation. Panels never import each other; they call these functions with the documented params.

import type { PaneRef } from "../api/types.ts";
import { activeDir, activePane, findPane, paneDir } from "../state/store.ts";
import { openPanel, type OpenOptions } from "./dock.tsx";

/** Panel kinds and their params (the single source of truth for cross-panel links). */
export const PANEL = {
  /** Workspaces/tabs/panes of all sessions. Params: `{filter?: "working"|"blocked"|"done"|"idle"|null}`. Singleton, left. */
  spaces: "spaces",
  /** Live terminal of one pane. Params: `TerminalParams`. One instance per pane. */
  terminal: "terminal",
  /** File browser. Params: `FilesParams`. */
  files: "files",
  /** File viewer + editor (Markdown, CSV, text/code, images, PDF, video, HTML). Params: `FileParams`. One per path. */
  file: "file",
  /** Git status/diff/commit/log of a repo. Params: `DirParams`. */
  git: "git",
  /** Usage statistics, quota history, requests, commits, plans. Singleton. */
  stats: "stats",
  /** GitHub issues of a repo (list + detail + composer). Params: `IssuesParams`. */
  issues: "issues",
  /** GitHub project board (Kanban). Params: `DirParams & {project_id?: string}`. */
  board: "board",
  /** TestFlight beta feedback of the apps in a folder. Params: `DirParams`. */
  feedback: "feedback",
  /** New issues / feedback found by the gateway's background scan. Singleton. */
  inbox: "inbox",
  /** Autark mode of a project. Params: `DirParams`. */
  autark: "autark",
  /** Gateway administration: status, software, kit, setup, secrets, config files, projects. Params: `{section?: string}`. Singleton. */
  gateway: "gateway",
  /** Embedded gateway web view (PI WEB). Params: `{url: string, title?: string}`. */
  webview: "webview",
  /** Snippet library (texts to insert into panes). Singleton, right. */
  snippets: "snippets",
} as const;

export interface TerminalParams {
  session: string;
  paneId: string;
}

export interface FilesParams {
  /** Folder shown; when `follow` is true the browser follows `activeDir` instead. */
  path?: string;
  follow?: boolean;
}

export type FileMode = "view" | "wysiwyg" | "edit" | "split";

export interface FileParams {
  path: string;
  mode?: FileMode;
  /** 1-based line to reveal. */
  line?: number;
}

export interface DirParams {
  /** Folder (any path inside the repo/app); falls back to `activeDir` when missing. */
  path?: string;
}

export interface IssuesParams extends DirParams {
  /** Issue to open in the detail view. */
  number?: number;
}

/** Makes a pane the active one (Spaces selection) and follows its folder. */
export function selectPane(ref: PaneRef): void {
  activePane.value = ref;
  const dir = paneDir(findPane(ref)?.pane);
  if (dir) activeDir.value = dir;
}

/** Opens the live terminal of a pane (focuses it when already open). */
export function openPane(ref: PaneRef, opts?: OpenOptions): void {
  selectPane(ref);
  openPanel<TerminalParams>(PANEL.terminal, { session: ref.session, paneId: ref.paneId }, opts);
}

export function openFile(path: string, opts: { mode?: FileMode; line?: number } & OpenOptions = {}): void {
  const { mode, line, ...open } = opts;
  openPanel<FileParams>(PANEL.file, { path, ...(mode ? { mode } : {}), ...(line ? { line } : {}) }, open);
}

/** Sets the active folder and shows it in the file browser. */
export function openFolder(path: string): void {
  activeDir.value = path;
  openPanel<FilesParams>(PANEL.files, { path, follow: false });
}

/** Sets the folder that following panels (Git, GitHub, feedback, autark, files with follow) use. */
export function selectDir(path: string): void {
  activeDir.value = path;
}

export function openGit(path?: string): void {
  openPanel<DirParams>(PANEL.git, path ? { path } : {});
}

export function openIssues(path?: string, number?: number): void {
  openPanel<IssuesParams>(PANEL.issues, { ...(path ? { path } : {}), ...(number ? { number } : {}) });
}

export function openBoard(path?: string): void {
  openPanel<DirParams>(PANEL.board, path ? { path } : {});
}

export function openFeedback(path?: string): void {
  openPanel<DirParams>(PANEL.feedback, path ? { path } : {});
}

export function openAutark(path?: string): void {
  openPanel<DirParams>(PANEL.autark, path ? { path } : {});
}

export function openGateway(section?: string): void {
  openPanel(PANEL.gateway, section ? { section } : {});
}

export function openWebView(url: string, title?: string): void {
  openPanel(PANEL.webview, { url, ...(title ? { title } : {}) }, { newInstance: true, title });
}

export { openPanel };
