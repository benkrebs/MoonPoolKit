#!/usr/bin/env node
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { DEFAULT_PROMPT_PATH } from "./analyze.ts";
import { AscClient } from "./asc.ts";
import { defaultEnvFiles, loadAscCredentials, loadEnvFiles } from "./config.ts";
import { t } from "./i18n.ts";
import { initProject } from "./init.ts";
import { createContext, deleteFeedback, listFeedback, sync, type Context } from "./pipeline.ts";
import type { FeedbackKind } from "./types.ts";

const HELP = t(
  `asc-feedback – TestFlight-Beta-Feedback → GitHub-Issues

Verwendung: asc-feedback <Befehl> [Optionen]

Befehle:
  init      .asc-feedback.json im iOS-Projekt anlegen (erkennt Bundle-ID + GitHub-Repo)
  doctor    Zugangsdaten, App, Repository und Projekt-Backlog prüfen
  apps      Apps des App-Store-Connect-Teams auflisten
  list      Feedback mit Import-Status anzeigen
  sync      Neues Feedback analysieren und Issues im Projekt-Backlog anlegen
  delete    Feedback in App Store Connect löschen, das bereits ein GitHub-Issue ist
            (--id <id> wiederholbar, oder --imported für alle importierten Einträge)

Optionen:
  -p, --project <dir>     iOS-Projektordner (Standard: aktuelles Verzeichnis)
  -n, --dry-run           sync: analysieren, aber nichts schreiben
  -l, --limit <n>         max. Anzahl Einträge
  -s, --since <datum>     Feedback vor diesem ISO-Datum ignorieren
  -k, --kind <art>        screenshot | crash (wiederholbar)
      --include-skipped   sync: als nicht umsetzbar eingestufte Einträge neu bewerten
      --crash             list: Crash-Log und Analyse der Abstürze mitliefern
      --bundle-id <id>    init: Bundle-ID
      --repo <owner/name> init: GitHub-Repository
      --id <id>           sync/delete: nur diese Feedback-ID (wiederholbar)
      --imported          delete: alle bereits als Issue importierten Einträge
      --force             init: bestehende Konfiguration überschreiben; delete: auch Einträge ohne Issue
      --json              maschinenlesbare Ausgabe

Zugangsdaten (erster Treffer gewinnt): Umgebung, ${defaultEnvFiles().join(", ")}
  ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY_PATH (Alias ASC_KEY_PATH) | ASC_PRIVATE_KEY
  GITHUB_TOKEN (optional, sonst \`gh auth token\`), ANTHROPIC_API_KEY (optional)
  Sprache: MOONPOOL_LANG=de|en
`,
  `asc-feedback – TestFlight beta feedback → GitHub issues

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
      --crash             list: include crash log and analysis of crashes
      --bundle-id <id>    init: bundle identifier
      --repo <owner/name> init: GitHub repository
      --id <id>           sync/delete: only this feedback id (repeatable)
      --imported          delete: every feedback item already imported as an issue
      --force             init: overwrite an existing config; delete: also items without issue
      --json              machine readable output

Credentials (first match wins): environment, ${defaultEnvFiles().join(", ")}
  ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY_PATH (alias ASC_KEY_PATH) | ASC_PRIVATE_KEY
  GITHUB_TOKEN (optional, falls back to \`gh auth token\`), ANTHROPIC_API_KEY (optional)
  Language: MOONPOOL_LANG=de|en
`,
);

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    project: { type: "string", short: "p" },
    "dry-run": { type: "boolean", short: "n" },
    limit: { type: "string", short: "l" },
    since: { type: "string", short: "s" },
    kind: { type: "string", short: "k", multiple: true },
    "include-skipped": { type: "boolean" },
    crash: { type: "boolean" },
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
  if (k !== "screenshot" && k !== "crash") throw new Error(t(`Unbekannte Art: ${k}`, `Unknown kind: ${k}`));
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
  console.log(`  ${t("Env-Dateien", "env files")}: ${envFiles.join(", ") || t("(keine)", "(none)")}`);
  let ctx: Context | undefined;
  await check(t("Konfiguration", "configuration"), () => {
    ctx = createContext(projectDir);
    return `${ctx.cfg.configPath ?? t("(Standardwerte)", "(defaults)")} → ${ctx.gh.slug}`;
  });
  if (!ctx) return false;
  const c = ctx;
  await check("App Store Connect", async () => {
    const app = await c.app();
    return `${app.name} (${app.bundleId}, id ${app.id})`;
  });
  await check(t("GitHub-Repository", "GitHub repository"), async () => {
    const index = await c.issues();
    return t(
      `${c.gh.slug}, ${index.byNumber.size} Beta-Feedback-Issues, ${index.byFeedbackId.size} importierte Feedback-Einträge`,
      `${c.gh.slug}, ${index.byNumber.size} beta-feedback issues, ${index.byFeedbackId.size} imported feedback items`,
    );
  });
  await check(t("GitHub-Projekt-Backlog", "GitHub project backlog"), async () => {
    const b = await c.backlog();
    if (!b) return c.cfg.github.project.enabled ? t("kein Projekt gefunden – Issues werden nur im Repo angelegt", "no project found – issues are only created in the repo")
        : t("deaktiviert", "disabled");
    const status = b.status ? `${c.cfg.github.project.statusField} = ${b.status.optionName}` : t("keine Status-Spalte", "no status column");
    return `#${b.number} ${b.title} (${status})${b.warnings.length ? `\n  ! ${b.warnings.join("\n  ! ")}` : ""}`;
  });
  await check(t("Analyse", "analysis"), () => {
    const prompt = c.cfg.analysis.promptFile ?? DEFAULT_PROMPT_PATH;
    if (!c.cfg.analysis.promptFile && !existsSync(DEFAULT_PROMPT_PATH)) throw new Error(t(`Prompt fehlt: ${prompt}`, `prompt missing: ${prompt}`));
    return `${c.analyzer().name}, ${t("Sprache", "language")} ${c.cfg.analysis.language}, Prompt ${prompt}`;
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
      console.log(`${t("Angelegt", "Created")} ${r.path}\n${JSON.stringify(r.config, null, 2)}`);
      if (r.candidates.length > 1) console.log(`${t("Weitere Bundle-IDs gefunden", "Other bundle ids found")}: ${r.candidates.slice(1).join(", ")}`);
      console.log(`${t("Weiter", "Next")}: asc-feedback doctor`);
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
      const items = await listFeedback(ctx, { kinds, since: values.since, limit: limit ?? 50, crash: values.crash });
      if (values.json) {
        print(items);
        return 0;
      }
      for (const f of items) {
        const state = f.importedAs ? `#${f.importedAs}` : f.skipped ? t("übersprungen", "skipped") : t("NEU", "NEW");
        const comment = (f.comment ?? "").replace(/\s+/g, " ").slice(0, 70);
        console.log(
          `${f.createdDate.slice(0, 16)}  ${f.kind.padEnd(10)} ${state.padEnd(8)} ${(f.build?.version ?? "?") + " (" + (f.build?.buildNumber ?? "?") + ")"}  ${f.device.model ?? ""}  ${comment}`,
        );
        if (f.crash) console.log(`                  ↳ ${f.crash.headline}`);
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
        t(
          `\n${count("created")} angelegt · ${count("occurrence")} zu bestehenden hinzugefügt · ${count("skipped")} übersprungen · ${count("error")} Fehler${report.dryRun ? " (Probelauf)" : ""}`,
          `\n${count("created")} created · ${count("occurrence")} added to existing · ${count("skipped")} skipped · ${count("error")} errors${report.dryRun ? " (dry-run)" : ""}`,
        ),
      );
      return count("error") ? 2 : 0;
    }
    case "delete": {
      if (!values.id?.length && !values.imported) throw new Error(t("delete braucht --id <id> oder --imported", "delete needs --id <id> or --imported"));
      const ctx = createContext(projectDir);
      const results = await deleteFeedback(ctx, { ids: values.id, imported: values.imported, force: values.force, dryRun: values["dry-run"] });
      if (values.json) print(results);
      else for (const r of results) console.log(`${r.deleted ? t("gelöscht", "deleted") : r.error ? t("Fehler  ", "failed ") : t("würde löschen", "would delete")} ${r.kind.padEnd(10)} ${r.feedbackId}${r.issue ? ` #${r.issue}` : ""}${r.error ? `  ${r.error}` : ""}`);
      return results.some((r) => r.error) ? 2 : 0;
    }
    default:
      console.error(`${t("Unbekannter Befehl", "Unknown command")}: ${command}\n\n${HELP}`);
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
