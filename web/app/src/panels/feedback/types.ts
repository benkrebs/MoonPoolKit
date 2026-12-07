// Response shapes of `/api/feedback/*` (gateway src/feedback.ts).

export interface FeedbackApps {
  path: string;
  root: string | null;
  /** asc-feedback is installed on the gateway host. */
  tool: boolean;
  /** App Store Connect app list was available (otherwise apps are unverified). */
  asc: boolean;
  error: string | null;
  apps: FeedbackApp[];
}

export interface FeedbackApp {
  dir: string;
  /** Relative to the repository root ("." = root). */
  folder: string;
  name: string;
  bundle_id: string | null;
  asc_app_id: string | null;
  /** `.asc-feedback.json` exists (otherwise the first sync creates it). */
  configured: boolean;
  repo: string | null;
  job: FeedbackJob | null;
}

export type JobState = "running" | "done" | "failed";

export interface FeedbackJob {
  dir: string;
  state: JobState;
  dry_run: boolean;
  started_at: number;
  finished_at: number | null;
  initialized: boolean;
  ids?: string[] | null;
  log: string[];
  error: string | null;
  report: FeedbackReport | null;
}

export interface FeedbackReport {
  app: { id: string; name: string; bundle_id: string };
  repo: string;
  backlog: string | null;
  dry_run: boolean;
  created: number;
  occurrences: number;
  skipped: number;
  errors: number;
  results: FeedbackResult[];
}

export type ResultAction = "created" | "occurrence" | "skipped" | "already-imported" | "error";

export interface FeedbackResult {
  action: ResultAction;
  feedback_id: string;
  type: string | null;
  reason: string | null;
  error: string | null;
  issue: { number: number; url: string; title: string } | null;
  warnings: string[];
}

export interface PendingCrash {
  headline: string;
  exception_type: string | null;
  termination_reason: string | null;
  frames: string[];
  signature: string;
}

export interface PendingFeedback {
  id: string;
  kind: string;
  created_at: string;
  comment: string | null;
  build: string | null;
  device: string | null;
  screenshots: string[];
  skipped?: boolean;
  crash?: PendingCrash;
  crash_log?: string;
}

export interface DeleteResult {
  feedback_id: string;
  kind: string;
  issue: number | null;
  deleted: boolean;
  error: string | null;
}
