#!/usr/bin/env node
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { DEFAULT_PROMPT_PATH } from "./analyze.ts";
import { AscClient } from "./asc.ts";
import { defaultEnvFiles, loadAscCredentials, loadEnvFiles } from "./config.ts";
import { initProject } from "./init.ts";
import { createContext, deleteFeedback, listFeedback, sync, type Context } from "./pipeline.ts";
import type { FeedbackKind } from "./types.ts";

const HELP = `asc-feedback – TestFlight beta feedback → GitHub issues

Usage: asc-feedback <command> [options]

Commands:
  init      Create .asc-feedback.json in the iOS project (detects bundle id + GitHub repo)
  doctor    Check credentials, app, repository and project backlog
  apps      List apps of the App Store Connect team
  list      Show feedback with import state
  sync      Analyse new feedback and create issues in the project backlog
  delete    Delete feedback in App Store Connect that is already a GitHub issue
            (--id <id> repeatable, or --imported for all imported items)

Options:
  -p, --project <dir>     iOS project directory (default: cwd)
  -n, --dry-run           sync: analyse but do not write anything
  -l, --limit <n>         max. number of items
  -s, --since <date>      ignore feedback before this ISO date
  -k, --kind <kind>       screenshot | crash (repeatable)
      --include-skipped   sync: re-evaluate items judged as not actionable
      --bundle-id <id>    init: bundle identifier
      --repo <owner/name> init: GitHub repository
      --id <id>           sync/delete: only this feedback id (repeatable)
      --imported          delete: every feedback item already imported as an issue
      --force             init: overwrite an existing config; delete: also items without issue
      --json              machine readable output

Credentials (first match wins): environment, ${defaultEnvFiles().join(", ")}
  ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY_PATH (alias ASC_KEY_PATH) | ASC_PRIVATE_KEY
  GITHUB_TOKEN (optional, falls back to \`gh auth token\`), ANTHROPIC_API_KEY (optional)
`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    project: { type: "string", short: "p" },
    "dry-run": { type: "boolean", short: "n" },
    limit: { type: "string", short: "l" },
    since: { type: "string", short: "s" },
    kind: { type: "string", short: "k", multiple: true },
    "include-skipped": { type: "boolean" },
    "bundle-id": { type: "string" },
    repo: { type: "string" },
    force: { type: "boolean" },
    id: { type: "string", multiple: true },
    imported: { type: "boolean" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

const projectDir = values.project ?? process.cwd();
const limit = values.limit ? Number(values.limit) : undefined;
const kinds = values.kind?.map((k) => {
  if (k !== "screenshot" && k !== "crash") throw new Error(`Unknown kind: ${k}`);
  return k satisfies FeedbackKind;
});
const print = (v: unknown) => console.log(values.json ? JSON.stringify(v, null, 2) : v);

async function doctor(): Promise<boolean> {
  let ok = true;
  const check = async (label: string, fn: () => Promise<string> | string) => {
    try {
      console.log(`✓ ${label}: ${await fn()}`);
    } catch (e) {
      ok = false;
      console.log(`✗ ${label}: ${e instanceof Error ? e.message : e}`);
    }
  };
  const envFiles = loadEnvFiles();
  console.log(`  env files: ${envFiles.join(", ") || "(none)"}`);
  let ctx: Context | undefined;
  await check("configuration", () => {
    ctx = createContext(projectDir);
    return `${ctx.cfg.configPath ?? "(defaults)"} → ${ctx.gh.slug}`;
  });
  if (!ctx) return false;
  const c = ctx;
  await check("App Store Connect", async () => {
    const app = await c.app();
    return `${app.name} (${app.bundleId}, id ${app.id})`;
  });
  await check("GitHub repository", async () => {
    const index = await c.issues();
    return `${c.gh.slug}, ${index.byNumber.size} beta-feedback issues, ${index.byFeedbackId.size} imported feedback items`;
  });
  await check("GitHub project backlog", async () => {
    const b = await c.backlog();
    if (!b) return c.cfg.github.project.enabled ? "no project found – issues are only created in the repo" : "disabled";
    const status = b.status ? `${c.cfg.github.project.statusField} = ${b.status.optionName}` : "no status column";
    return `#${b.number} ${b.title} (${status})${b.warnings.length ? `\n  ! ${b.warnings.join("\n  ! ")}` : ""}`;
  });
  await check("analysis", () => {
    const prompt = c.cfg.analysis.promptFile ?? DEFAULT_PROMPT_PATH;
    if (!c.cfg.analysis.promptFile && !existsSync(DEFAULT_PROMPT_PATH)) throw new Error(`prompt missing: ${prompt}`);
    return `${c.analyzer().name}, language ${c.cfg.analysis.language}, prompt ${prompt}`;
  });
  return ok;
}

async function main(): Promise<number> {
  const command = positionals[0];
  if (!command || values.help) {
    console.log(HELP);
    // Asked for help: success; no command at all: usage error.
    return command || values.help ? 0 : 1;
  }
  switch (command) {
    case "init": {
      const r = initProject(projectDir, { bundleId: values["bundle-id"], repo: values.repo, force: values.force });
      console.log(`Created ${r.path}\n${JSON.stringify(r.config, null, 2)}`);
      if (r.candidates.length > 1) console.log(`Other bundle ids found: ${r.candidates.slice(1).join(", ")}`);
      console.log("Next: asc-feedback doctor");
      return 0;
    }
    case "doctor":
      return (await doctor()) ? 0 : 1;
    case "apps": {
      loadEnvFiles();
      const apps = await new AscClient(loadAscCredentials()).listApps();
      if (values.json) print(apps);
      else for (const a of apps) console.log(`${a.id.padEnd(12)} ${a.bundleId.padEnd(40)} ${a.name}`);
      return 0;
    }
    case "list": {
      const ctx = createContext(projectDir);
      const items = await listFeedback(ctx, { kinds, since: values.since, limit: limit ?? 50 });
      if (values.json) {
        print(items);
        return 0;
      }
      for (const f of items) {
        const state = f.importedAs ? `#${f.importedAs}` : f.skipped ? "skipped" : "NEW";
        const comment = (f.comment ?? "").replace(/\s+/g, " ").slice(0, 70);
        console.log(
          `${f.createdDate.slice(0, 16)}  ${f.kind.padEnd(10)} ${state.padEnd(8)} ${(f.build?.version ?? "?") + " (" + (f.build?.buildNumber ?? "?") + ")"}  ${f.device.model ?? ""}  ${comment}`,
        );
      }
      return 0;
    }
    case "sync": {
      const ctx = createContext(projectDir);
      const report = await sync(ctx, {
        dryRun: values["dry-run"],
        limit,
        since: values.since,
        kinds,
        includeSkipped: values["include-skipped"],
        ids: values.id,
      });
      if (values.json) print(report);
      const count = (a: string) => report.results.filter((r) => r.action === a).length;
      console.error(
        `\n${count("created")} created · ${count("occurrence")} added to existing · ${count("skipped")} skipped · ${count("error")} errors${report.dryRun ? " (dry-run)" : ""}`,
      );
      return count("error") ? 2 : 0;
    }
    case "delete": {
      if (!values.id?.length && !values.imported) throw new Error("delete needs --id <id> or --imported");
      const ctx = createContext(projectDir);
      const results = await deleteFeedback(ctx, { ids: values.id, imported: values.imported, force: values.force, dryRun: values["dry-run"] });
      if (values.json) print(results);
      else for (const r of results) console.log(`${r.deleted ? "deleted" : r.error ? "failed " : "would delete"} ${r.kind.padEnd(10)} ${r.feedbackId}${r.issue ? ` #${r.issue}` : ""}${r.error ? `  ${r.error}` : ""}`);
      return results.some((r) => r.error) ? 2 : 0;
    }
    default:
      console.error(`Unknown command: ${command}\n\n${HELP}`);
      return 1;
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
