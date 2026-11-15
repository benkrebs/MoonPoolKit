#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { describeFeedback, loadPrompt, TriageSchema } from "./analyze.ts";
import { AscClient } from "./asc.ts";
import { loadAscCredentials, loadEnvFiles } from "./config.ts";
import { createContext, formatResult, importFeedback, listFeedback, prepareFeedback, sync } from "./pipeline.ts";

const server = new McpServer({ name: "asc-beta-feedback", version: "0.1.0" });

const target = {
  projectDir: z
    .string()
    .optional()
    .describe("iOS project directory containing .asc-feedback.json (default: server cwd / ASC_FEEDBACK_PROJECT_DIR)"),
  bundleId: z.string().optional().describe("Override app bundle id (allows use without config file)"),
  repo: z.string().optional().describe("Override GitHub repository owner/name"),
};
const kindSchema = z.enum(["screenshot", "crash"]);

function contextFor(args: { projectDir?: string; bundleId?: string; repo?: string }) {
  return createContext(args.projectDir ?? process.env.ASC_FEEDBACK_PROJECT_DIR ?? process.cwd(), {
    ...(args.bundleId ? { app: { bundleId: args.bundleId } } : {}),
    ...(args.repo ? { github: { repo: args.repo } } : {}),
  });
}

const text = (t: string): CallToolResult => ({ content: [{ type: "text", text: t }] });
const json = (v: unknown): CallToolResult => text(JSON.stringify(v, null, 2));

/** Errors become tool results so the client model can react (e.g. ask for a missing config). */
const safe =
  <A,>(fn: (args: A) => Promise<CallToolResult>) =>
  async (args: A): Promise<CallToolResult> => {
    try {
      return await fn(args);
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }] };
    }
  };

server.registerTool(
  "list_apps",
  { description: "List all apps of the App Store Connect team (id, bundle id, name).", inputSchema: {} },
  safe(async () => {
    loadEnvFiles();
    return json(await new AscClient(loadAscCredentials()).listApps());
  }),
);

server.registerTool(
  "project_status",
  {
    description:
      "Show the resolved configuration for an iOS project: App Store Connect app, GitHub repo, project backlog column and analyser.",
    inputSchema: target,
  },
  safe(async (args) => {
    const ctx = contextFor(args);
    const [app, backlog, index] = await Promise.all([ctx.app(), ctx.backlog(), ctx.issues()]);
    return json({
      config: ctx.cfg.configPath,
      app,
      repo: ctx.gh.slug,
      backlog: backlog && {
        project: `#${backlog.number} ${backlog.title}`,
        url: backlog.url,
        status: backlog.status?.optionName ?? null,
        warnings: backlog.warnings,
      },
      importedFeedback: index.byFeedbackId.size,
      openBetaFeedbackIssues: index.open.length,
      analyzer: ctx.analyzer().name,
    });
  }),
);

server.registerTool(
  "list_feedback",
  {
    description:
      "List TestFlight feedback (screenshot submissions and crash reports), newest first, with import state (issue number if already imported).",
    inputSchema: {
      ...target,
      kinds: z.array(kindSchema).optional(),
      since: z.string().optional().describe("ISO date"),
      limit: z.number().int().positive().max(200).default(30),
      onlyNew: z.boolean().default(true).describe("Hide feedback that already has an issue or was skipped"),
    },
  },
  safe(async ({ kinds, since, limit, onlyNew, ...args }) => {
    const items = await listFeedback(contextFor(args), { kinds, since, limit });
    return json(
      items
        .filter((f) => !onlyNew || (f.importedAs === undefined && !f.skipped))
        .map((f) => ({
          id: f.id,
          kind: f.kind,
          date: f.createdDate,
          build: `${f.build?.version ?? "?"} (${f.build?.buildNumber ?? "?"})`,
          device: `${f.device.model ?? "?"} / ${f.device.osVersion ?? "?"}`,
          comment: f.comment ?? null,
          screenshots: f.screenshots.length,
          importedAs: f.importedAs ?? null,
          skipped: f.skipped ?? false,
        })),
    );
  }),
);

server.registerTool(
  "get_feedback",
  {
    description:
      "Load one feedback item for triage: metadata, tester comment, screenshots (as images), parsed crash report, open beta-feedback issues for duplicate checks and the triage guidelines. Follow up with create_issue_from_feedback.",
    inputSchema: { ...target, kind: kindSchema, id: z.string() },
  },
  safe(async ({ kind, id, ...args }) => {
    const ctx = contextFor(args);
    const p = await prepareFeedback(ctx, await ctx.asc.getFeedback(kind, id));
    const index = await ctx.issues();
    const sameCrash = p.crash ? index.bySignature.get(p.crash.signature) : undefined;
    const openIssues = index.open.slice(0, 60).map((i) => ({ number: i.number, title: i.title }));
    const parts = [
      describeFeedback(p.feedback, p.crash),
      index.byFeedbackId.has(id) ? `\nALREADY IMPORTED as #${index.byFeedbackId.get(id)}.` : "",
      sameCrash ? `\nSame crash signature as existing issue #${sameCrash.number} (${sameCrash.state}): ${sameCrash.title} → set duplicateOf=${sameCrash.number}.` : "",
      "\n---\nTRIAGE GUIDELINES\n",
      loadPrompt(ctx.cfg, openIssues).replace(/Report your result by calling the `record_triage` tool\./, "Report your result by calling create_issue_from_feedback."),
    ];
    return {
      content: [
        { type: "text", text: parts.filter(Boolean).join("\n") },
        ...p.images.map((img) => ({ type: "image" as const, data: img.data.toString("base64"), mimeType: img.contentType })),
      ],
    };
  }),
);

server.registerTool(
  "create_issue_from_feedback",
  {
    description:
      "Create a GitHub issue from a triaged feedback item and put it into the project's backlog column. With duplicateOf, the feedback is added as an occurrence to that issue instead. With type=null the item is marked as not actionable.",
    inputSchema: {
      ...target,
      kind: kindSchema,
      id: z.string(),
      triage: TriageSchema,
      dryRun: z.boolean().default(false),
    },
  },
  safe(async ({ kind, id, triage, dryRun, ...args }) => {
    const ctx = contextFor(args);
    const p = await prepareFeedback(ctx, await ctx.asc.getFeedback(kind, id));
    const result = await importFeedback(ctx, p, { dryRun, analysis: { ...triage, source: "mcp-client" } });
    return json({ summary: formatResult(result), ...result });
  }),
);

server.registerTool(
  "sync_feedback",
  {
    description:
      "Run the automatic pipeline: fetch all new feedback, analyse it with the configured analyser (Anthropic API or heuristic), create issues and add them to the backlog. Use dryRun=true first to preview.",
    inputSchema: {
      ...target,
      dryRun: z.boolean(),
      limit: z.number().int().positive().optional(),
      since: z.string().optional(),
      kinds: z.array(kindSchema).optional(),
    },
  },
  safe(async ({ dryRun, limit, since, kinds, ...args }) => {
    const report = await sync(contextFor(args), { dryRun, limit, since, kinds });
    return text(
      [
        `${report.app.name} → ${report.repo}${report.backlog ? ` (project: ${report.backlog.title})` : ""}${report.dryRun ? " [dry-run]" : ""}`,
        ...report.results.map(formatResult),
        report.results.length ? "" : "No new feedback.",
      ].join("\n"),
    );
  }),
);

server.registerPrompt(
  "triage_beta_feedback",
  {
    description: "Triage all new TestFlight feedback of the current iOS project into GitHub issues.",
    argsSchema: { projectDir: z.string().optional() },
  },
  ({ projectDir }) => ({
    messages: [
      {
        role: "user",
        content: {
          type: "text",
          text: `Triage the new TestFlight beta feedback${projectDir ? ` for ${projectDir}` : ""}:
1. Call project_status to confirm app, repo and backlog column.
2. Call list_feedback (onlyNew=true).
3. For each item: get_feedback, inspect comment, screenshots and crash report, then create_issue_from_feedback with your triage (use duplicateOf for duplicates, type=null for non-actionable items).
4. Finish with a table: feedback id → action → issue.`,
        },
      },
    ],
  }),
);

await server.connect(new StdioServerTransport());
