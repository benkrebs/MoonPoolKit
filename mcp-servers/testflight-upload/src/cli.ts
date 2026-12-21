#!/usr/bin/env node
import { existsSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { AscClient } from "./asc.ts";
import { defaultEnvFiles, loadEnvFiles, PROJECT_CONFIG_FILE, TesterModeSchema } from "./config.ts";
import { t } from "./i18n.ts";
import { getJob, listJobs, writeResult } from "./jobs.ts";
import { credentials, distributeBuild, resolveDistribution, resolveTarget, type TargetOptions, upload } from "./pipeline.ts";
import { status } from "./status.ts";

const HELP = t(
  `testflight-upload – Xcode-App archivieren, zu App Store Connect hochladen und für interne TestFlight-Tester freigeben

Verwendung: testflight-upload <Befehl> [Optionen]

Befehle:
  status               Erkanntes Projekt, Zugangsdaten, App-Store-Connect-App und letzte Builds anzeigen
  upload               xcodegen (bei project.yml) → Archiv → Upload → auf Verarbeitung warten → interne TestFlight-Gruppe
  distribute <build>   Auf einen bereits hochgeladenen Build warten und ihn für die interne Gruppe freigeben
  builds               Letzte Builds der App in App Store Connect auflisten
  apps                 Apps des App-Store-Connect-Teams auflisten
  init                 ${PROJECT_CONFIG_FILE} mit den erkannten Einstellungen ins Projekt schreiben
  jobs | job <id>      Vom MCP-Server gestartete Hintergrund-Jobs

Optionen:
  -p, --project <dir>       iOS-Projekt (Repo-Wurzel oder Ordner mit dem .xcodeproj; Standard: aktuelles Verzeichnis)
  -b, --build <n>           Build-Nummer (Standard: Zeitstempel YYYYMMDDHHMM)
  -m, --what-to-test <txt>  „Was testen“-Text für die Tester
      --scheme <name>       Xcode-Scheme (Standard: erkannt)
      --configuration <c>   Build-Konfiguration (Standard: Release)
      --bundle-id <id>      Bundle-ID (Standard: aus den Build-Settings)
      --export-only         Archiv + .ipa exportieren, nicht hochladen
      --no-distribute       nur hochladen, nicht auf Verarbeitung/TestFlight-Freigabe warten
      --group <name>        interne TestFlight-Gruppe (Standard: TESTFLIGHT_GROUP oder "Intern")
      --tester <email>      Tester-E-Mail (wiederholbar; Standard: TESTFLIGHT_TESTERS)
      --no-testers          Gruppenmitglieder unverändert lassen
      --tester-mode <m>     add | exact (exact entfernt nicht aufgeführte Gruppenmitglieder)
      --timeout <min>       max. Wartezeit auf die Verarbeitung (Standard 60)
      --force               init: bestehende ${PROJECT_CONFIG_FILE} überschreiben
      --json                maschinenlesbare Ausgabe
      --result-file <f>     {ok, result|error} als JSON schreiben (für MCP-Jobs)

Zugangsdaten (erster Treffer gewinnt): Umgebung, ${defaultEnvFiles().join(", ")}, ~/.appconnect
  ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY_PATH oder ASC_KEY_PATH (relativ zur .env) | ASC_PRIVATE_KEY
  TESTFLIGHT_TEAM_ID, TESTFLIGHT_GROUP, TESTFLIGHT_TESTERS, TESTFLIGHT_TESTER_MODE, TESTFLIGHT_LOCALE
  Sprache: MOONPOOL_LANG=de|en
`,
  `testflight-upload – archive an Xcode app, upload it to App Store Connect, release it to internal TestFlight testers

Usage: testflight-upload <command> [options]

Commands:
  status               Show resolved project, credentials, App Store Connect app and latest builds
  upload               xcodegen (if project.yml) → archive → upload → wait for processing → internal TestFlight group
  distribute <build>   Wait for an already uploaded build and release it to the internal group
  builds               List recent builds of the app in App Store Connect
  apps                 List apps of the App Store Connect team
  init                 Write ${PROJECT_CONFIG_FILE} with the detected settings into the project
  jobs | job <id>      Background jobs started by the MCP server

Options:
  -p, --project <dir>       iOS project (repo root or directory with the .xcodeproj; default: cwd)
  -b, --build <n>           build number (default: timestamp YYYYMMDDHHMM)
  -m, --what-to-test <txt>  "What to test" text for testers
      --scheme <name>       Xcode scheme (default: detected)
      --configuration <c>   build configuration (default: Release)
      --bundle-id <id>      bundle identifier (default: from build settings)
      --export-only         archive + export .ipa, do not upload
      --no-distribute       upload only, do not wait for processing / TestFlight release
      --group <name>        internal TestFlight group (default: TESTFLIGHT_GROUP or "Intern")
      --tester <email>      tester e-mail (repeatable; default: TESTFLIGHT_TESTERS)
      --no-testers          leave the group members unchanged
      --tester-mode <m>     add | exact (exact removes group members not listed)
      --timeout <min>       max. wait for processing (default 60)
      --force               init: overwrite an existing ${PROJECT_CONFIG_FILE}
      --json                machine readable output
      --result-file <f>     write {ok, result|error} as JSON (used by MCP jobs)

Credentials (first match wins): environment, ${defaultEnvFiles().join(", ")}, ~/.appconnect
  ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY_PATH or ASC_KEY_PATH (relative to the .env) | ASC_PRIVATE_KEY
  TESTFLIGHT_TEAM_ID, TESTFLIGHT_GROUP, TESTFLIGHT_TESTERS, TESTFLIGHT_TESTER_MODE, TESTFLIGHT_LOCALE
  Language: MOONPOOL_LANG=de|en
`,
);

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    project: { type: "string", short: "p" },
    build: { type: "string", short: "b" },
    "what-to-test": { type: "string", short: "m" },
    scheme: { type: "string" },
    configuration: { type: "string" },
    "bundle-id": { type: "string" },
    "export-only": { type: "boolean" },
    "no-distribute": { type: "boolean" },
    group: { type: "string" },
    tester: { type: "string", multiple: true },
    "no-testers": { type: "boolean" },
    "tester-mode": { type: "string" },
    timeout: { type: "string" },
    limit: { type: "string", short: "l" },
    force: { type: "boolean" },
    json: { type: "boolean" },
    "result-file": { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

const [command, ...rest] = positionals;
const asJson = values.json === true;
const resultFile = values["result-file"];
const log = (line: string) => (asJson ? process.stderr : process.stdout).write(`${line}\n`);

const target: TargetOptions = {
  projectDir: values.project ?? process.cwd(),
  scheme: values.scheme,
  configuration: values.configuration,
  bundleId: values["bundle-id"],
  group: values.group,
  testers: values["no-testers"] ? [] : values.tester,
  testerMode: values["tester-mode"] ? TesterModeSchema.parse(values["tester-mode"]) : undefined,
  whatToTest: values["what-to-test"],
};
const timeoutMinutes = values.timeout ? Number(values.timeout) : undefined;

function print(value: unknown, human: () => string) {
  if (asJson) process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  else process.stdout.write(`${human()}\n`);
}

async function main(): Promise<unknown> {
  switch (command) {
    case "status": {
      const s = await status(target);
      print(s, () => s.lines.join("\n"));
      return s;
    }
    case "upload": {
      const r = await upload(
        { ...target, build: values.build, upload: !values["export-only"], distribute: values["no-distribute"] ? false : undefined, timeoutMinutes },
        { log },
      );
      print(r, () => (r.distribution ? `✓ ${r.project.bundleId} ${r.project.marketingVersion ?? ""} (${r.build.build}) ${t("ist auf TestFlight", "is on TestFlight")}` : `✓ ${t("fertig", "done")}: ${r.build.outDir}`));
      return r;
    }
    case "distribute": {
      const build = rest[0] ?? values.build;
      if (!build) throw new Error(t("Verwendung: testflight-upload distribute <build-nummer>", "usage: testflight-upload distribute <build-number>"));
      const r = await distributeBuild(await resolveDistribution(target), build, { timeoutMinutes, whatToTest: target.whatToTest }, { log });
      print(r, () => `✓ build ${r.build.version} → "${r.group.name}"`);
      return r;
    }
    case "builds": {
      const { bundleId } = await resolveDistribution(target);
      const client = new AscClient(credentials({}));
      const app = await client.findApp(bundleId);
      if (!app) throw new Error(t(`Keine App-Store-Connect-App mit Bundle-ID ${bundleId}.`, `No App Store Connect app with bundle id ${bundleId}.`));
      const builds = await client.listBuilds(app.id, { limit: Number(values.limit ?? 10) });
      print({ app, builds }, () =>
        [`${app.name} (${bundleId})`, ...builds.map((b) => `  ${b.marketingVersion ?? "?"} (${b.version})  ${b.processingState}${b.expired ? t(" abgelaufen", " expired") : ""}  ${b.uploadedDate ?? ""}`)].join("\n"),
      );
      return { app, builds };
    }
    case "apps": {
      loadEnvFiles();
      const apps = await new AscClient(credentials({})).listApps();
      print(apps, () => apps.map((a) => `${a.bundleId.padEnd(40)} ${a.name}  (${a.id})`).join("\n"));
      return apps;
    }
    case "init": {
      const p = await resolveTarget(target);
      const file = join(p.rootDir, PROJECT_CONFIG_FILE);
      if (existsSync(file) && !values.force) throw new Error(t(`${file} existiert (mit --force überschreiben).`, `${file} exists (use --force to overwrite).`));
      const xcodeDir = relative(p.rootDir, p.xcodeDir);
      const config = {
        ...(xcodeDir ? { xcodeDir } : {}),
        scheme: p.scheme,
        bundleId: p.bundleId,
        ...(p.teamId ? { teamId: p.teamId } : {}),
        testflight: { group: p.testflight.group, ...(target.whatToTest ? { whatToTest: target.whatToTest } : {}) },
      };
      writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
      print({ file, config }, () => `${t("geschrieben", "wrote")} ${file}\n${JSON.stringify(config, null, 2)}`);
      return { file, config };
    }
    case "jobs": {
      const jobs = listJobs(Number(values.limit ?? 10));
      print(jobs, () => jobs.map((j) => `${j.id}  ${j.state}  ${j.cwd}`).join("\n") || t("keine Jobs", "no jobs"));
      return jobs;
    }
    case "job": {
      const job = getJob(rest[0] ?? "", 60);
      print(job, () => `${job.id}: ${job.state}${job.error ? `\n${job.error}` : ""}\n\n${job.tail}`);
      return job;
    }
    default:
      process.stdout.write(HELP);
      if (command && command !== "help") process.exitCode = 2;
      return undefined;
  }
}

if (values.help) {
  process.stdout.write(HELP);
} else {
  try {
    const result = await main();
    if (resultFile) writeResult(resultFile, { ok: true, result });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    process.stderr.write(`✗ ${message}\n`);
    if (resultFile) writeResult(resultFile, { ok: false, error: message });
    process.exitCode = 1;
  }
}
