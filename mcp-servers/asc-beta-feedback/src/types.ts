export type FeedbackKind = "screenshot" | "crash";
export type IssueKind = "fix" | "feature" | "improvement";
export type Severity = "critical" | "high" | "medium" | "low";

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface ScreenshotImage {
  url: string;
  width?: number;
  height?: number;
  expirationDate?: string;
}

export interface DeviceInfo {
  model?: string;
  family?: string;
  osVersion?: string;
  platform?: string;
  locale?: string;
  timeZone?: string;
  architecture?: string;
  connectionType?: string;
  batteryPercentage?: number;
  appUptimeMs?: number;
  diskFreeBytes?: number;
  diskTotalBytes?: number;
  screen?: string;
  pairedAppleWatch?: string;
}

export interface BuildInfo {
  id: string;
  /** CFBundleVersion */
  buildNumber?: string;
  /** CFBundleShortVersionString (pre-release version) */
  version?: string;
}

/** Normalised TestFlight feedback item (screenshot or crash submission). */
export interface Feedback {
  id: string;
  kind: FeedbackKind;
  createdDate: string;
  comment?: string;
  testerEmail?: string;
  bundleId?: string;
  device: DeviceInfo;
  build?: BuildInfo;
  screenshots: ScreenshotImage[];
}

export interface CrashInfo {
  exceptionType?: string;
  exceptionCodes?: string;
  terminationReason?: string;
  crashedThread?: string;
  /** Normalised top frames of the crashed thread (no addresses). */
  frames: string[];
  /** Stable hash used to group identical crashes. */
  signature: string;
  /** Short human readable summary, e.g. "EXC_BAD_ACCESS in MyApp: ViewModel.load()". */
  headline: string;
  /** Relevant excerpt of the log (header + crashed thread). */
  excerpt: string;
}

export interface Analysis {
  /** `null` = no actionable content (praise, test message, empty). */
  type: IssueKind | null;
  title: string;
  summary: string;
  stepsToReproduce?: string[];
  expectedBehavior?: string;
  actualBehavior?: string;
  severity: Severity;
  area?: string;
  /** Number of an existing open issue that describes the same problem. */
  duplicateOf?: number | null;
  confidence?: number;
  /** Who produced the analysis. */
  source: string;
}

export interface ExistingIssue {
  number: number;
  nodeId: string;
  title: string;
  state: "open" | "closed";
  body: string;
  url: string;
  labels: string[];
}
