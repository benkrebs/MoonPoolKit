import type { Analysis, CrashInfo, ExistingIssue, Feedback } from "./types.ts";

export const OCCURRENCES_END = "<!-- occurrences:end -->";
const FEEDBACK_MARKER_RE = /<!-- asc-feedback:(screenshot|crash):([\w-]+) -->/g;
const SIGNATURE_MARKER_RE = /<!-- asc-crash-signature:([0-9a-f]+) -->/;
const MAX_BODY = 60_000;

export const feedbackMarker = (f: Pick<Feedback, "kind" | "id">) => `<!-- asc-feedback:${f.kind}:${f.id} -->`;

export function parseMarkers(body: string): { feedbackIds: string[]; signature?: string } {
  return {
    feedbackIds: [...body.matchAll(FEEDBACK_MARKER_RE)].map((m) => m[2]!),
    signature: body.match(SIGNATURE_MARKER_RE)?.[1],
  };
}

export interface IssueIndex {
  /** feedback id → issue number */
  byFeedbackId: Map<string, number>;
  /** crash signature → issue */
  bySignature: Map<string, ExistingIssue>;
  byNumber: Map<number, ExistingIssue>;
  open: ExistingIssue[];
}

export function indexIssues(issues: ExistingIssue[]): IssueIndex {
  const index: IssueIndex = { byFeedbackId: new Map(), bySignature: new Map(), byNumber: new Map(), open: [] };
  for (const issue of issues) {
    const { feedbackIds, signature } = parseMarkers(issue.body);
    for (const id of feedbackIds) index.byFeedbackId.set(id, issue.number);
    // Prefer open issues for a signature.
    if (signature && (!index.bySignature.has(signature) || issue.state === "open")) index.bySignature.set(signature, issue);
    index.byNumber.set(issue.number, issue);
    if (issue.state === "open") index.open.push(issue);
  }
  return index;
}

const T = {
  de: {
    summary: "Zusammenfassung",
    type: "Typ",
    severity: "Schweregrad",
    area: "Bereich",
    kinds: { fix: "Fehler", feature: "Feature-Wunsch", improvement: "Verbesserung" },
    severities: { critical: "kritisch", high: "hoch", medium: "mittel", low: "niedrig" },
    steps: "Schritte zur Reproduktion",
    expected: "Erwartet",
    actual: "Tatsächlich",
    comment: "Tester-Kommentar",
    screenshots: "Screenshots",
    crash: "Crash",
    crashLog: "Crash-Log (Auszug)",
    fullLog: "Vollständiges Crash-Log",
    occurrences: "Vorkommen",
    occHeader: "| Datum | Version (Build) | Gerät | OS | Feedback |",
    footer: "Automatisch aus TestFlight importiert von asc-beta-feedback",
    analysis: "Analyse",
    newOccurrence: "Neues Vorkommen aus TestFlight",
    closedRecurrence: "⚠️ Dieses Issue ist geschlossen, tritt aber erneut auf (mögliche Regression).",
    tester: "Tester",
  },
  en: {
    summary: "Summary",
    type: "Type",
    severity: "Severity",
    area: "Area",
    kinds: { fix: "Bug", feature: "Feature request", improvement: "Improvement" },
    severities: { critical: "critical", high: "high", medium: "medium", low: "low" },
    steps: "Steps to reproduce",
    expected: "Expected",
    actual: "Actual",
    comment: "Tester comment",
    screenshots: "Screenshots",
    crash: "Crash",
    crashLog: "Crash log (excerpt)",
    fullLog: "Full crash log",
    occurrences: "Occurrences",
    occHeader: "| Date | Version (build) | Device | OS | Feedback |",
    footer: "Imported automatically from TestFlight by asc-beta-feedback",
    analysis: "Analysis",
    newOccurrence: "New occurrence from TestFlight",
    closedRecurrence: "⚠️ This issue is closed but occurred again (possible regression).",
    tester: "Tester",
  },
};
export type Language = keyof typeof T;

export interface RenderAssets {
  screenshotUrls: string[];
  crashLogUrl?: string;
}

const quote = (text: string) => text.split("\n").map((l) => `> ${l}`).join("\n");
const screenshotBlock = (urls: string[]) => urls.map((u) => `<img src="${u}" width="300">`).join(" ");

function occurrenceCells(f: Feedback): string[] {
  const cell = (v?: string) => (v ?? "–").replace(/\|/g, "\\|");
  return [
    f.createdDate.slice(0, 10),
    `${cell(f.build?.version)} (${cell(f.build?.buildNumber)})`,
    cell(f.device.model),
    cell(f.device.osVersion),
    `${f.kind} \`${f.id}\``,
  ];
}

export const occurrenceRow = (f: Feedback) => `| ${occurrenceCells(f).join(" | ")} |`;

export interface RenderOptions {
  language: Language;
  includeTesterEmail?: boolean;
}

export function renderIssueBody(
  f: Feedback,
  a: Analysis,
  assets: RenderAssets,
  opts: RenderOptions,
  crash?: CrashInfo,
): string {
  const t = T[opts.language];
  const meta = [
    a.type ? `**${t.type}:** ${t.kinds[a.type]}` : "",
    `**${t.severity}:** ${t.severities[a.severity]}`,
    a.area ? `**${t.area}:** ${a.area}` : "",
  ].filter(Boolean);
  const parts: string[] = [`## ${t.summary}`, a.summary || "–", "", meta.join(" · "), ""];

  if (a.stepsToReproduce?.length) {
    parts.push(`### ${t.steps}`, ...a.stepsToReproduce.map((s, i) => `${i + 1}. ${s}`), "");
  }
  if (a.expectedBehavior) parts.push(`**${t.expected}:** ${a.expectedBehavior}`, "");
  if (a.actualBehavior) parts.push(`**${t.actual}:** ${a.actualBehavior}`, "");
  if (f.comment) {
    parts.push(`### ${t.comment}`, quote(f.comment), "");
    if (opts.includeTesterEmail && f.testerEmail) parts.push(`${t.tester}: ${f.testerEmail}`, "");
  }
  if (assets.screenshotUrls.length) parts.push(`### ${t.screenshots}`, screenshotBlock(assets.screenshotUrls), "");

  if (crash) {
    const budget = Math.max(MAX_BODY - parts.join("\n").length - 4_000, 0);
    const excerpt = crash.excerpt.length > budget ? `${crash.excerpt.slice(0, budget)}\n…` : crash.excerpt;
    parts.push(
      `### ${t.crash}`,
      `\`${crash.headline}\``,
      "",
      `<details><summary>${t.crashLog}</summary>`,
      "",
      "```",
      excerpt,
      "```",
      "",
      "</details>",
      "",
    );
    if (assets.crashLogUrl) parts.push(`[${t.fullLog}](${assets.crashLogUrl})`, "");
  }

  parts.push(`### ${t.occurrences}`, t.occHeader, "|---|---|---|---|---|", occurrenceRow(f), OCCURRENCES_END, "");
  const confidence = a.confidence !== undefined ? ` (${Math.round(a.confidence * 100)}%)` : "";
  parts.push("---", `<sub>${t.footer} · ${t.analysis}: ${a.source}${confidence}</sub>`, feedbackMarker(f));
  if (crash) parts.push(`<!-- asc-crash-signature:${crash.signature} -->`);
  return parts.join("\n");
}

/** Adds an occurrence row + marker to an existing issue body (idempotent). */
export function appendOccurrence(body: string, f: Feedback, language: Language): string {
  const marker = feedbackMarker(f);
  if (body.includes(marker)) return body;
  const row = occurrenceRow(f);
  if (body.includes(OCCURRENCES_END)) {
    return `${body.replace(OCCURRENCES_END, `${row}\n${OCCURRENCES_END}`)}\n${marker}`;
  }
  const t = T[language];
  return `${body}\n\n### ${t.occurrences}\n${t.occHeader}\n|---|---|---|---|---|\n${row}\n${OCCURRENCES_END}\n${marker}`;
}

/** Comment for an additional (duplicate/recurring) feedback – keeps new tester comments and screenshots visible. */
export function renderOccurrenceComment(
  f: Feedback,
  assets: RenderAssets,
  language: Language,
  opts: { closed: boolean },
): string {
  const t = T[language];
  const parts = [`**${t.newOccurrence}**`, "", occurrenceCells(f).join(" · ")];
  if (f.comment) parts.push("", quote(f.comment));
  if (assets.screenshotUrls.length) parts.push("", screenshotBlock(assets.screenshotUrls));
  if (assets.crashLogUrl) parts.push("", `[${t.fullLog}](${assets.crashLogUrl})`);
  if (opts.closed) parts.push("", t.closedRecurrence);
  return parts.join("\n");
}
