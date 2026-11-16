import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createAnalyzer, type Analyzer } from "./analyze.ts";
import { AscClient, type AscApp } from "./asc.ts";
import { loadAscCredentials, loadConfig, loadEnvFiles, loadGitHubToken, type ResolvedConfig } from "./config.ts";
import { parseCrashLog } from "./crash.ts";
import { GitHubClient } from "./github.ts";
import { addToBacklog, resolveBacklog, type BacklogTarget } from "./project.ts";
import {
  appendOccurrence,
  indexIssues,
  renderIssueBody,
  renderOccurrenceComment,
  type IssueIndex,
  type RenderAssets,
} from "./render.ts";
import type { Analysis, CrashInfo, ExistingIssue, Feedback, FeedbackKind, FetchLike, IssueKind } from "./types.ts";

export interface ContextDeps {
  fetch?: FetchLike;
  ascBaseUrl?: string;
  githubBaseUrl?: string;
  analyzer?: Analyzer;
  githubToken?: string;
  /** Directory for local state (skipped feedback). Default: ~/.cache/asc-feedback */
  stateDir?: string;
  log?: (msg: string) => void;
}

export interface Context {
  cfg: ResolvedConfig;
  asc: AscClient;
  gh: GitHubClient;
  log: (msg: string) => void;
  analyzer(): Analyzer;
  app(): Promise<AscApp>;
  backlog(): Promise<BacklogTarget | null>;
  issues(): Promise<IssueIndex>;
  statePath: string;
}

const memo = <T>(fn: () => T): (() => T) => {
  let value: { v: T } | undefined;
  return () => (value ??= { v: fn() }).v;
};

export function createContext(projectDir: string, overrides?: unknown, deps: ContextDeps = {}): Context {
  loadEnvFiles();
  const cfg = loadConfig(projectDir, overrides);
  const asc = new AscClient(() => loadAscCredentials(), { fetch: deps.fetch, baseUrl: deps.ascBaseUrl });
  const gh = new GitHubClient(cfg.repo, deps.githubToken ?? loadGitHubToken(), {
    fetch: deps.fetch,
    baseUrl: deps.githubBaseUrl,
  });
  const stateDir = deps.stateDir ?? join(homedir(), ".cache", "asc-feedback");
  return {
    cfg,
    asc,
    gh,
    log: deps.log ?? ((m) => console.error(m)),
    analyzer: memo(() => deps.analyzer ?? createAnalyzer(cfg, { fetch: deps.fetch })),
    app: memo(() => asc.resolveApp(cfg.app)),
    backlog: memo(() => resolveBacklog(gh, cfg.github.project)),
    issues: memo(async () => indexIssues(await gh.listIssuesWithLabel(cfg.github.labels.common[0] ?? "beta-feedback"))),
    statePath: join(stateDir, `${cfg.repo.owner}__${cfg.repo.name}.json`),
  };
}

// ---- local state: feedback judged as not actionable ----------------------------

function readSkipped(ctx: Context): Set<string> {
  if (!existsSync(ctx.statePath)) return new Set();
  const parsed: unknown = JSON.parse(readFileSync(ctx.statePath, "utf8"));
  const list = typeof parsed === "object" && parsed && "skipped" in parsed && Array.isArray(parsed.skipped) ? parsed.skipped : [];
  return new Set(list.filter((x): x is string => typeof x === "string"));
}

function writeSkipped(ctx: Context, skipped: Set<string>): void {
  mkdirSync(dirname(ctx.statePath), { recursive: true });
  writeFileSync(ctx.statePath, JSON.stringify({ skipped: [...skipped] }, null, 2));
}

// ---- feedback retrieval ---------------------------------------------------------

export interface ListOptions {
  kinds?: FeedbackKind[];
  since?: string;
  limit?: number;
  /** Crash items: load the crash log and its analysis (one extra request per crash). */
  crash?: boolean;
}

/** Longest crash log a listing carries (the full log goes into the issue's asset branch on import). */
const LISTED_CRASH_LOG_CHARS = 64_000;

export interface ListedFeedback extends Feedback {
  /** Issue number if already imported. */
  importedAs?: number;
  skipped?: boolean;
  /** `crash: true` only: analysis of the crash log. */
  crash?: CrashInfo;
  /** `crash: true` only: the crash log (cut at LISTED_CRASH_LOG_CHARS). */
  crashLog?: string;
}

/** Newest first, annotated with import state. */
export async function listFeedback(ctx: Context, opts: ListOptions = {}): Promise<ListedFeedback[]> {
  const app = await ctx.app();
  const kinds = opts.kinds ?? ctx.cfg.feedback.kinds;
  const since = opts.since ?? ctx.cfg.feedback.since;
  const [index, lists] = await Promise.all([
    ctx.issues(),
    Promise.all(kinds.map((k) => ctx.asc.listFeedback(app.id, k, { since, limit: opts.limit }))),
  ]);
  const skipped = readSkipped(ctx);
  const version = ctx.cfg.feedback.version;
  const items: ListedFeedback[] = lists
    .flat()
    .filter((f) => !version || f.build?.version === version)
    .sort((a, b) => b.createdDate.localeCompare(a.createdDate))
    .slice(0, opts.limit)
    .map((f) => ({ ...f, importedAs: index.byFeedbackId.get(f.id), skipped: skipped.has(f.id) || undefined }));
  if (opts.crash) {
    const crashes = items.filter((f) => f.kind === "crash");
    // A few at a time: App Store Connect rate-limits bursts.
    for (let i = 0; i < crashes.length; i += 4) {
      await Promise.all(
        crashes.slice(i, i + 4).map(async (f) => {
          try {
            const log = await ctx.asc.getCrashLog(f.id);
            if (!log) return;
            f.crash = parseCrashLog(log);
            f.crashLog = log.length > LISTED_CRASH_LOG_CHARS ? `${log.slice(0, LISTED_CRASH_LOG_CHARS)}\n…` : log;
          } catch (e) {
            ctx.log(`  ! crash log failed for ${f.id}: ${e instanceof Error ? e.message : e}`);
          }
        }),
      );
    }
  }
  return items;
}

export interface DeleteResult {
  feedbackId: string;
  kind: FeedbackKind;
  issue?: number;
  deleted: boolean;
  error?: string;
}

/**
 * Deletes feedback submissions in App Store Connect once they live on as GitHub issues (screenshots and crash logs
 * are kept in the issue / assets branch). Only imported items are deleted unless `force` is set.
 */
export async function deleteFeedback(
  ctx: Context,
  opts: { ids?: string[]; imported?: boolean; force?: boolean; dryRun?: boolean } = {},
): Promise<DeleteResult[]> {
  const items = await listFeedback(ctx, { limit: 500 });
  const wanted = opts.ids ? new Set(opts.ids) : null;
  const targets = items.filter((f) => {
    if (wanted && !wanted.has(f.id)) return false;
    if (!wanted && !opts.imported) return false;
    return opts.force || f.importedAs !== undefined;
  });
  const results: DeleteResult[] = [];
  for (const f of targets) {
    if (opts.dryRun) {
      results.push({ feedbackId: f.id, kind: f.kind, issue: f.importedAs, deleted: false });
      continue;
    }
    try {
      await ctx.asc.deleteFeedback(f.kind, f.id);
      results.push({ feedbackId: f.id, kind: f.kind, issue: f.importedAs, deleted: true });
      ctx.log(`  - deleted ${f.kind} ${f.id}${f.importedAs ? ` (#${f.importedAs})` : ""}`);
    } catch (e) {
      results.push({ feedbackId: f.id, kind: f.kind, issue: f.importedAs, deleted: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  if (wanted) {
    for (const id of wanted) {
      if (!targets.some((t) => t.id === id)) {
        const known = items.find((f) => f.id === id);
        results.push({
          feedbackId: id,
          kind: known?.kind ?? "screenshot",
          deleted: false,
          error: known ? "not imported as a GitHub issue yet (use --force)" : "not found",
        });
      }
    }
  }
  return results;
}

export interface PreparedFeedback {
  feedback: Feedback;
  crashLog?: string;
  crash?: CrashInfo;
  images: { data: Buffer; contentType: string }[];
}

export async function prepareFeedback(ctx: Context, feedback: Feedback): Promise<PreparedFeedback> {
  const [crashLog, images] = await Promise.all([
    feedback.kind === "crash" ? ctx.asc.getCrashLog(feedback.id) : Promise.resolve(null),
    Promise.all(
      feedback.screenshots.map((s) =>
        ctx.asc.download(s.url).catch((e: unknown) => {
          ctx.log(`  ! screenshot download failed for ${feedback.id}: ${e instanceof Error ? e.message : e}`);
          return null;
        }),
      ),
    ),
  ]);
  return {
    feedback,
    crashLog: crashLog ?? undefined,
    crash: crashLog ? parseCrashLog(crashLog) : undefined,
    images: images.filter((i): i is { data: Buffer; contentType: string } => i !== null),
  };
}

// ---- import ------------------------------------------------------------------------

export type ImportResult =
  | { action: "created"; feedbackId: string; type: IssueKind; issue: IssueRef; backlog?: string; warnings: string[] }
  | { action: "occurrence"; feedbackId: string; reason: "crash-signature" | "duplicate"; issue: IssueRef }
  | { action: "skipped"; feedbackId: string; reason: string }
  | { action: "already-imported"; feedbackId: string; issue: IssueRef }
  | { action: "error"; feedbackId: string; error: string };

export interface IssueRef {
  number: number;
  url: string;
  title: string;
}

const ref = (i: ExistingIssue): IssueRef => ({ number: i.number, url: i.url, title: i.title });
const DRY_RUN_ISSUE: IssueRef = { number: 0, url: "(dry-run)", title: "(dry-run)" };

async function uploadAssets(ctx: Context, p: PreparedFeedback, dryRun: boolean): Promise<RenderAssets> {
  const mode = ctx.cfg.github.screenshots;
  if (mode === "none") return { screenshotUrls: [] };
  if (mode === "link" || dryRun) return { screenshotUrls: p.feedback.screenshots.map((s) => s.url) };
  const { feedback } = p;
  const dir = `feedback/${feedback.createdDate.slice(0, 7)}/${feedback.id}`;
  const branch = ctx.cfg.github.assetsBranch;
  const msg = `Beta feedback ${feedback.kind} ${feedback.id}`;
  const screenshotUrls = await Promise.all(
    p.images.map((img, i) => {
      const ext = img.contentType.split("/")[1]?.replace("jpeg", "jpg") ?? "png";
      return ctx.gh.uploadAsset(branch, `${dir}/screenshot-${i + 1}.${ext}`, img.data, msg);
    }),
  );
  const crashLogUrl = p.crashLog
    ? await ctx.gh.uploadAsset(branch, `${dir}/crash.log`, Buffer.from(p.crashLog), msg)
    : undefined;
  return { screenshotUrls, crashLogUrl };
}

async function recordOccurrence(
  ctx: Context,
  p: PreparedFeedback,
  issue: ExistingIssue,
  reason: "crash-signature" | "duplicate",
  dryRun: boolean,
): Promise<ImportResult> {
  const { feedback } = p;
  if (!dryRun) {
    const lang = ctx.cfg.analysis.language;
    const fresh = await ctx.gh.getIssue(issue.number);
    await ctx.gh.updateIssueBody(issue.number, appendOccurrence(fresh.body, feedback, lang));
    const closed = fresh.state === "closed";
    // New tester input (comment / screenshots) or regressions deserve a visible comment.
    if (feedback.comment || p.images.length || (closed && ctx.cfg.github.commentOnClosedRecurrence)) {
      const assets = await uploadAssets(ctx, p, false);
      await ctx.gh.addComment(issue.number, renderOccurrenceComment(feedback, assets, lang, { closed }));
    }
  }
  (await ctx.issues()).byFeedbackId.set(feedback.id, issue.number);
  return { action: "occurrence", feedbackId: feedback.id, reason, issue: ref(issue) };
}

/**
 * Imports one feedback item. `analysis` can be supplied by the caller (e.g. an MCP client
 * that triaged the item itself); otherwise the configured analyser runs.
 */
export async function importFeedback(
  ctx: Context,
  p: PreparedFeedback,
  opts: { dryRun?: boolean; analysis?: Analysis } = {},
): Promise<ImportResult> {
  const { feedback, crash } = p;
  const dryRun = opts.dryRun ?? false;
  const index = await ctx.issues();

  const existing = index.byFeedbackId.get(feedback.id);
  if (existing !== undefined) {
    const issue = index.byNumber.get(existing);
    return { action: "already-imported", feedbackId: feedback.id, issue: issue ? ref(issue) : { ...DRY_RUN_ISSUE, number: existing } };
  }

  const sameCrash = crash ? index.bySignature.get(crash.signature) : undefined;
  if (sameCrash && !opts.analysis) return recordOccurrence(ctx, p, sameCrash, "crash-signature", dryRun);

  const analysis =
    opts.analysis ??
    (await ctx.analyzer().analyze({
      feedback,
      crash,
      images: p.images,
      openIssues: ctx.cfg.analysis.dedupe ? index.open.slice(0, 60).map((i) => ({ number: i.number, title: i.title })) : [],
    }));

  if (!analysis.type) {
    if (!dryRun) {
      const skipped = readSkipped(ctx);
      skipped.add(feedback.id);
      writeSkipped(ctx, skipped);
    }
    return { action: "skipped", feedbackId: feedback.id, reason: `not actionable (${analysis.source})` };
  }

  const duplicate = analysis.duplicateOf ? index.byNumber.get(analysis.duplicateOf) : undefined;
  if (duplicate) return recordOccurrence(ctx, p, duplicate, "duplicate", dryRun);

  const { labels, issueTypes, assignees } = ctx.cfg.github;
  const issueLabels = [
    ...new Set([...labels.common, ...labels[analysis.type], ...(feedback.kind === "crash" ? labels.crash : [])]),
  ];
  const assets = await uploadAssets(ctx, p, dryRun);
  const body = renderIssueBody(
    feedback,
    analysis,
    assets,
    { language: ctx.cfg.analysis.language, includeTesterEmail: ctx.cfg.feedback.includeTesterEmail },
    crash,
  );
  const title = analysis.title.replace(/\s+/g, " ").trim().slice(0, 200);
  const backlog = await ctx.backlog();
  const warnings = [...(backlog?.warnings ?? [])];

  if (dryRun) {
    // Placeholder so later crashes with the same signature are previewed as occurrences.
    if (crash) index.bySignature.set(crash.signature, { number: 0, nodeId: "", title, state: "open", body: "", url: "(dry-run)", labels: [] });
    return { action: "created", feedbackId: feedback.id, type: analysis.type, issue: { ...DRY_RUN_ISSUE, title }, backlog: backlog?.title, warnings };
  }

  const issue = await ctx.gh.createIssue({ title, body, labels: issueLabels, assignees, type: issueTypes?.[analysis.type] });
  index.byFeedbackId.set(feedback.id, issue.number);
  index.byNumber.set(issue.number, issue);
  index.open.unshift(issue);
  if (crash) index.bySignature.set(crash.signature, issue);

  let backlogInfo: string | undefined;
  if (backlog) {
    try {
      await addToBacklog(ctx.gh, backlog, issue.nodeId);
      backlogInfo = `${backlog.title}${backlog.status ? ` → ${backlog.status.optionName}` : ""}`;
    } catch (e) {
      warnings.push(`Could not add #${issue.number} to project "${backlog.title}": ${e instanceof Error ? e.message : e}`);
    }
  }
  return { action: "created", feedbackId: feedback.id, type: analysis.type, issue: ref(issue), backlog: backlogInfo, warnings };
}

// ---- sync --------------------------------------------------------------------------

export interface SyncOptions extends ListOptions {
  dryRun?: boolean;
  /** Also re-evaluate feedback that was previously judged as not actionable. */
  includeSkipped?: boolean;
  /** Only these feedback ids (explicitly chosen items are processed even if they were skipped before). */
  ids?: string[];
}

export interface SyncReport {
  app: AscApp;
  repo: string;
  backlog: BacklogTarget | null;
  dryRun: boolean;
  results: ImportResult[];
}

export async function sync(ctx: Context, opts: SyncOptions = {}): Promise<SyncReport> {
  const app = await ctx.app();
  const backlog = await ctx.backlog();
  const all = await listFeedback(ctx, { kinds: opts.kinds, since: opts.since });
  const chosen = opts.ids?.length ? new Set(opts.ids) : null;
  const pending = all
    .filter((f) => (chosen ? chosen.has(f.id) : true))
    .filter((f) => f.importedAs === undefined && (chosen !== null || opts.includeSkipped || !f.skipped))
    .reverse() // oldest first → issue numbers follow chronology, grouping works within one run
    .slice(0, opts.limit);

  ctx.log(`${app.name}: ${all.length} feedback items, ${pending.length} new → ${ctx.gh.slug}${opts.dryRun ? " (dry-run)" : ""}`);
  const results: ImportResult[] = [];
  for (const f of pending) {
    try {
      const result = await importFeedback(ctx, await prepareFeedback(ctx, f), { dryRun: opts.dryRun });
      results.push(result);
      ctx.log(`  ${formatResult(result)}`);
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      results.push({ action: "error", feedbackId: f.id, error });
      ctx.log(`  ✗ ${f.kind} ${f.id}: ${error}`);
    }
  }
  return { app, repo: ctx.gh.slug, backlog, dryRun: opts.dryRun ?? false, results };
}

export function formatResult(r: ImportResult): string {
  switch (r.action) {
    case "created":
      return `+ ${r.type.padEnd(11)} #${r.issue.number} ${r.issue.title}${r.backlog ? `  [${r.backlog}]` : ""}${r.warnings.length ? `\n    ! ${r.warnings.join("\n    ! ")}` : ""}`;
    case "occurrence":
      return `↻ ${r.reason.padEnd(15)} → #${r.issue.number} ${r.issue.title}`;
    case "skipped":
      return `- skipped ${r.feedbackId}: ${r.reason}`;
    case "already-imported":
      return `= ${r.feedbackId} already in #${r.issue.number}`;
    case "error":
      return `✗ ${r.feedbackId}: ${r.error}`;
  }
}
