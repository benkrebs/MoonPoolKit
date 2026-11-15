#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { resolve } from "node:path";
import { z } from "zod";
import { AscClient } from "./asc.ts";
import { TesterModeSchema } from "./config.ts";
import { getJob, listJobs, startJob } from "./jobs.ts";
import { credentials, resolveDistribution, type TargetOptions } from "./pipeline.ts";
import { status } from "./status.ts";

const server = new McpServer({ name: "testflight-upload", version: "0.1.0" });

const target = {
  projectDir: z
    .string()
    .optional()
    .describe("iOS project: repo root or directory with the .xcodeproj/.xcworkspace/project.yml (default: server cwd / TESTFLIGHT_PROJECT_DIR)"),
  scheme: z.string().optional().describe("Xcode scheme (default: detected app scheme)"),
  configuration: z.string().optional().describe("Build configuration (default: Release)"),
  bundleId: z.string().optional().describe("Bundle identifier (default: from build settings)"),
};
const testflight = {
  whatToTest: z.string().optional().describe("'What to test' text shown to testers, e.g. a summary of the changes since the last build"),
  group: z.string().optional().describe("Internal TestFlight group (default: configured, usually 'Intern'; created if missing)"),
  testers: z.array(z.string()).optional().describe("Tester e-mails (App Store Connect users). Default: configured list"),
  testerMode: TesterModeSchema.optional().describe("add: only add missing testers · exact: also remove members not listed"),
};

type TargetArgs = { projectDir?: string; scheme?: string; configuration?: string; bundleId?: string };
type TestflightArgs = { whatToTest?: string; group?: string; testers?: string[]; testerMode?: "add" | "exact" };

const projectDirOf = (a: TargetArgs) => resolve(a.projectDir ?? process.env.TESTFLIGHT_PROJECT_DIR ?? process.cwd());

function targetOf(a: TargetArgs & TestflightArgs): TargetOptions {
  return { ...a, projectDir: projectDirOf(a) };
}

/** CLI flags for a background job. */
function cliArgs(a: TargetArgs & TestflightArgs): string[] {
  const args = ["--project", projectDirOf(a), "--json"];
  const flag = (name: string, v: string | undefined) => v !== undefined && args.push(`--${name}`, v);
  flag("scheme", a.scheme);
  flag("configuration", a.configuration);
  flag("bundle-id", a.bundleId);
  flag("what-to-test", a.whatToTest);
  flag("group", a.group);
  flag("tester-mode", a.testerMode);
  for (const t of a.testers ?? []) args.push("--tester", t);
  return args;
}

const text = (t: string): CallToolResult => ({ content: [{ type: "text", text: t }] });
const json = (v: unknown): CallToolResult => text(JSON.stringify(v, null, 2));

/** Errors become tool results so the calling model can react. */
const safe =
  <A,>(fn: (args: A) => Promise<CallToolResult>) =>
  async (args: A): Promise<CallToolResult> => {
    try {
      return await fn(args);
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }] };
    }
  };

const JOB_HINT = "Runs in the background (archive + upload take several minutes, processing 5–30 min). Poll testflight_job with the jobId every 1–2 minutes until state is succeeded/failed.";

server.registerTool(
  "testflight_status",
  {
    description:
      "Check that an iOS project can be uploaded to TestFlight: detected Xcode project/scheme/bundle id/team, App Store Connect API key, app in App Store Connect, latest builds and the internal tester group. Call this first.",
    inputSchema: target,
  },
  safe(async (a) => {
    const s = await status(targetOf(a));
    return { isError: !s.ok, content: [{ type: "text", text: s.lines.join("\n") }] };
  }),
);

server.registerTool(
  "testflight_upload",
  {
    description: `Archive the app, upload it to App Store Connect and release it to the internal TestFlight group (xcodegen generate first if the project uses project.yml). ${JOB_HINT}`,
    inputSchema: {
      ...target,
      ...testflight,
      build: z.string().regex(/^\d+(\.\d+){0,2}$/).optional().describe("Build number (default: timestamp YYYYMMDDHHMM)"),
      exportOnly: z.boolean().optional().describe("Only archive + export the .ipa, do not upload"),
      distribute: z.boolean().optional().describe("false: upload only, do not wait for processing / release to testers"),
      timeoutMinutes: z.number().int().positive().optional().describe("Max. wait for processing (default 60)"),
    },
  },
  safe(async (a) => {
    const args = cliArgs(a);
    if (a.build) args.push("--build", a.build);
    if (a.exportOnly) args.push("--export-only");
    if (a.distribute === false) args.push("--no-distribute");
    if (a.timeoutMinutes) args.push("--timeout", String(a.timeoutMinutes));
    const job = startJob("upload", args, projectDirOf(a));
    return json({ jobId: job.id, logFile: job.logFile, hint: JOB_HINT });
  }),
);

server.registerTool(
  "testflight_distribute",
  {
    description: `Wait until an already uploaded build is processed and release it to the internal TestFlight group (export compliance, What to test, testers). ${JOB_HINT}`,
    inputSchema: {
      ...target,
      ...testflight,
      build: z.string().regex(/^\d+(\.\d+){0,2}$/).describe("Build number (CFBundleVersion) of the uploaded build"),
      timeoutMinutes: z.number().int().positive().optional(),
    },
  },
  safe(async (a) => {
    const args = cliArgs(a);
    if (a.timeoutMinutes) args.push("--timeout", String(a.timeoutMinutes));
    const job = startJob("distribute", [a.build, ...args], projectDirOf(a));
    return json({ jobId: job.id, logFile: job.logFile, hint: JOB_HINT });
  }),
);

server.registerTool(
  "testflight_job",
  {
    description: "State (running | succeeded | failed | died), result or error and the last log lines of a background upload/distribute job.",
    inputSchema: { jobId: z.string(), tail: z.number().int().positive().max(500).optional().describe("Log lines (default 40)") },
  },
  safe(async ({ jobId, tail }) => {
    const job = getJob(jobId, tail ?? 40);
    return { isError: job.state === "failed" || job.state === "died", content: [{ type: "text", text: JSON.stringify(job, null, 2) }] };
  }),
);

server.registerTool(
  "testflight_jobs",
  { description: "Recent background jobs (newest first).", inputSchema: { limit: z.number().int().positive().max(50).optional() } },
  safe(async ({ limit }) => json(listJobs(limit ?? 10).map(({ tail: _t, ...j }) => j))),
);

server.registerTool(
  "testflight_builds",
  {
    description: "Recent builds of the app in App Store Connect with version, build number and processing state.",
    inputSchema: { ...target, limit: z.number().int().positive().max(50).optional() },
  },
  safe(async (a) => {
    const { bundleId } = await resolveDistribution(targetOf(a));
    const client = new AscClient(credentials({}));
    const app = await client.findApp(bundleId);
    if (!app) throw new Error(`No App Store Connect app with bundle id ${bundleId}.`);
    return json({ app, builds: await client.listBuilds(app.id, { limit: a.limit ?? 10 }) });
  }),
);

server.registerTool(
  "testflight_apps",
  { description: "Apps of the App Store Connect team (id, bundle id, name).", inputSchema: {} },
  safe(async () => json(await new AscClient(credentials({})).listApps())),
);

await server.connect(new StdioServerTransport());
