import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import type { ResolvedConfig } from "./config.ts";
import type { Analysis, CrashInfo, Feedback, FetchLike, IssueKind, Severity } from "./types.ts";

export const DEFAULT_PROMPT_PATH = resolve(import.meta.dirname, "../../../prompts/beta-feedback/classify-feedback.md");
export const DEFAULT_MODEL = "claude-sonnet-4-5";
const MAX_IMAGE_BYTES = 3_500_000; // base64 overhead keeps us below the 5 MB API limit
const SUPPORTED_IMAGE_TYPES: Record<string, true> = { "image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true };

export interface AnalysisInput {
  feedback: Feedback;
  crash?: CrashInfo;
  images: { data: Buffer; contentType: string }[];
  /** Open beta-feedback issues for duplicate detection. */
  openIssues: { number: number; title: string }[];
}

export interface Analyzer {
  readonly name: string;
  analyze(input: AnalysisInput): Promise<Analysis>;
}

/** JSON schema of the `record_triage` tool – also the contract for MCP clients doing their own analysis. */
export const TriageSchema = z.object({
  type: z.enum(["fix", "feature", "improvement"]).nullable(),
  title: z.string().min(1).max(120),
  summary: z.string(),
  stepsToReproduce: z.array(z.string()).optional(),
  expectedBehavior: z.string().optional(),
  actualBehavior: z.string().optional(),
  severity: z.enum(["critical", "high", "medium", "low"]),
  area: z.string().optional(),
  duplicateOf: z.number().int().nullable().optional(),
  confidence: z.number().min(0).max(1).optional(),
});

// ---- prompt -----------------------------------------------------------------

export function loadPrompt(cfg: ResolvedConfig, openIssues: AnalysisInput["openIssues"]): string {
  const path = cfg.analysis.promptFile ? resolve(cfg.projectDir, cfg.analysis.promptFile) : DEFAULT_PROMPT_PATH;
  if (!existsSync(path)) throw new Error(`Prompt file not found: ${path}`);
  const template = readFileSync(path, "utf8").replace(/^---\n[\s\S]*?\n---\n/, "");
  const vars: Record<string, string> = {
    language: cfg.analysis.language === "de" ? "German" : "English",
    context: cfg.analysis.context ?? "(none)",
    existing_issues: openIssues.length ? openIssues.map((i) => `#${i.number} ${i.title}`).join("\n") : "(none)",
  };
  return template.replace(/\{\{(\w+)\}\}/g, (m, k: string) => vars[k] ?? m);
}

/** Plain-text description of a feedback item (used for LLM prompts and MCP tool output). */
export function describeFeedback(f: Feedback, crash?: CrashInfo): string {
  const d = f.device;
  const lines = [
    `Kind: ${f.kind === "crash" ? "crash report" : "screenshot feedback"}`,
    `Date: ${f.createdDate}`,
    `Build: ${f.build?.version ?? "?"} (${f.build?.buildNumber ?? "?"})`,
    `Device: ${[d.model, d.family, d.platform && `${d.platform} ${d.osVersion ?? ""}`.trim()].filter(Boolean).join(", ")}`,
    d.locale ? `Locale: ${d.locale}` : "",
    d.connectionType ? `Connection: ${d.connectionType}` : "",
    d.batteryPercentage !== undefined ? `Battery: ${d.batteryPercentage}%` : "",
    d.appUptimeMs !== undefined ? `App uptime: ${Math.round(d.appUptimeMs / 1000)} s` : "",
    d.screen ? `Screen: ${d.screen}` : "",
    `Screenshots: ${f.screenshots.length}`,
    "",
    `Tester comment: ${f.comment ? `"""${f.comment}"""` : "(none)"}`,
  ];
  if (crash) lines.push("", `Crash: ${crash.headline}`, `Signature: ${crash.signature}`, "", crash.excerpt);
  return lines.filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");
}

// ---- Anthropic ----------------------------------------------------------------

const MessageResponse = z.looseObject({
  content: z.array(z.looseObject({ type: z.string(), name: z.string().optional(), input: z.unknown().optional() })),
});

export class AnthropicAnalyzer implements Analyzer {
  readonly name: string;
  readonly #cfg: ResolvedConfig;
  readonly #apiKey: string;
  readonly #model: string;
  readonly #fetch: FetchLike;
  readonly #baseUrl: string;

  constructor(cfg: ResolvedConfig, apiKey: string, opts: { fetch?: FetchLike; baseUrl?: string } = {}) {
    this.#cfg = cfg;
    this.#apiKey = apiKey;
    this.#model = cfg.analysis.model ?? process.env.ANTHROPIC_MODEL ?? DEFAULT_MODEL;
    this.#fetch = opts.fetch ?? fetch;
    this.#baseUrl = opts.baseUrl ?? process.env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com";
    this.name = `anthropic:${this.#model}`;
  }

  async analyze(input: AnalysisInput): Promise<Analysis> {
    const images = this.#cfg.analysis.includeImages
      ? input.images.filter((i) => SUPPORTED_IMAGE_TYPES[i.contentType] && i.data.length <= MAX_IMAGE_BYTES)
      : [];
    const res = await this.#fetch(`${this.#baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "x-api-key": this.#apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: this.#model,
        max_tokens: 2048,
        system: loadPrompt(this.#cfg, input.openIssues),
        tools: [
          {
            name: "record_triage",
            description: "Record the triage result for this feedback item.",
            input_schema: z.toJSONSchema(TriageSchema),
          },
        ],
        tool_choice: { type: "tool", name: "record_triage" },
        messages: [
          {
            role: "user",
            content: [
              ...images.map((img) => ({
                type: "image",
                source: { type: "base64", media_type: img.contentType, data: img.data.toString("base64") },
              })),
              { type: "text", text: describeFeedback(input.feedback, input.crash) },
            ],
          },
        ],
      }),
    });
    if (!res.ok) throw new Error(`Anthropic API ${res.status}: ${await res.text()}`);
    const message = MessageResponse.parse(await res.json());
    const call = message.content.find((c) => c.type === "tool_use" && c.name === "record_triage");
    if (!call) throw new Error("Model did not return a triage result.");
    const triage = TriageSchema.parse(call.input);
    const validDuplicate = input.openIssues.some((i) => i.number === triage.duplicateOf);
    return { ...triage, duplicateOf: validDuplicate ? triage.duplicateOf : null, source: this.name };
  }
}

// ---- heuristic fallback -----------------------------------------------------------

const FIX_WORDS =
  /\b(crash\w*|absturz|abgestürzt|stürzt|bug|fehler\w*|error|broken|kaputt|freez\w*|hängt|einfrieren|falsch|wrong|incorrect|cannot|can't|cant|kann nicht|geht nicht|funktioniert nicht|doesn'?t work|not working|does not work|fails?|failed|lädt nicht|leer|blank|überlapp\w*|overlap\w*|abgeschnitten|cut off)\b/i;
const FEATURE_WORDS =
  /\b(wäre (schön|toll|cool|super)|would be (nice|great|cool)|i wish|ich wünsche|wunsch|feature|please add|could you add|bitte .*hinzufügen|hinzufügen|möglichkeit|option to|support for|unterstützung für|integration|dark mode|widget)\b/i;
const SEVERE_WORDS = /\b(datenverlust|data loss|verloren|lost|beim start|on launch|at launch|unbenutzbar|unusable)\b/i;

function firstSentence(text: string, max = 80): string {
  const s = text.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s/)[0] ?? text;
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** Keyword-based classification – used when no LLM is configured. */
export class HeuristicAnalyzer implements Analyzer {
  readonly name = "heuristic";

  async analyze({ feedback, crash }: AnalysisInput): Promise<Analysis> {
    if (feedback.kind === "crash") {
      const headline = crash?.headline ?? "Crash";
      return {
        type: "fix",
        title: firstSentence(`Crash: ${headline}`, 100),
        summary: feedback.comment
          ? `TestFlight crash report. Tester comment: "${feedback.comment}"`
          : "TestFlight crash report without tester comment.",
        actualBehavior: crash ? `${crash.exceptionType ?? "Crash"}${crash.terminationReason ? ` – ${crash.terminationReason}` : ""}` : undefined,
        severity: "high",
        confidence: 0.6,
        source: this.name,
      };
    }
    const comment = feedback.comment ?? "";
    if (!comment.trim()) {
      return { type: null, title: "Screenshot without comment", summary: "", severity: "low", confidence: 0.3, source: this.name };
    }
    const type: IssueKind = FIX_WORDS.test(comment) ? "fix" : FEATURE_WORDS.test(comment) ? "feature" : "improvement";
    const severity: Severity = SEVERE_WORDS.test(comment) ? "critical" : type === "fix" ? "medium" : "low";
    return {
      type,
      title: firstSentence(comment),
      summary: comment.trim(),
      severity,
      confidence: 0.4,
      source: this.name,
    };
  }
}

export function createAnalyzer(cfg: ResolvedConfig, opts: { fetch?: FetchLike } = {}): Analyzer {
  const key = process.env.ANTHROPIC_API_KEY;
  const provider = cfg.analysis.provider === "auto" ? (key ? "anthropic" : "heuristic") : cfg.analysis.provider;
  if (provider === "heuristic") return new HeuristicAnalyzer();
  if (!key) throw new Error('analysis.provider is "anthropic" but ANTHROPIC_API_KEY is not set.');
  return new AnthropicAnalyzer(cfg, key, opts);
}
