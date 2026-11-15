import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AscCredentials } from "./config.ts";
import { exec as defaultExec, type Exec, summarizeFailure } from "./exec.ts";
import { containerArgs, findAppIcons, type ResolvedProject, xcodegenGenerate } from "./project.ts";

export type Log = (line: string) => void;

/** Build number from the local time: YYYYMMDDHHMM (monotonic, numeric – like MoonPool's upload.sh). */
export function timestampBuildNumber(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}${p(now.getHours())}${p(now.getMinutes())}`;
}

export function validateBuildNumber(build: string): string {
  if (!/^\d+(\.\d+){0,2}$/.test(build)) throw new Error(`Build number must be numeric (e.g. 42 or 1.2.3): ${build}`);
  return build;
}

const xmlEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function exportOptionsPlist(opts: {
  teamId?: string;
  upload: boolean;
  extra?: Record<string, string | boolean | number>;
}): string {
  const values: Record<string, string | boolean | number> = {
    method: "app-store-connect",
    destination: opts.upload ? "upload" : "export",
    signingStyle: "automatic",
    uploadSymbols: true,
    manageAppVersionAndBuildNumber: false,
    ...(opts.teamId ? { teamID: opts.teamId } : {}),
    ...opts.extra,
  };
  const body = Object.entries(values)
    .map(([k, v]) => {
      const value =
        typeof v === "boolean" ? `<${v}/>` : typeof v === "number" ? `<integer>${v}</integer>` : `<string>${xmlEscape(v)}</string>`;
      return `\t<key>${xmlEscape(k)}</key>\n\t${value}`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${body}
</dict>
</plist>
`;
}

/** Returns the app icons that have an alpha channel (App Store Connect rejects them). */
export async function iconsWithAlpha(project: ResolvedProject, exec: Exec = defaultExec): Promise<string[]> {
  const icons = findAppIcons(project.xcodeDir, (p) => JSON.parse(readFileSync(p, "utf8")));
  const bad: string[] = [];
  for (const icon of icons) {
    const r = await exec("sips", ["-g", "hasAlpha", icon], { cwd: project.xcodeDir });
    if (r.code === 0 && /hasAlpha:\s*yes/.test(r.output)) bad.push(icon);
  }
  return bad;
}

export interface BuildOptions {
  build: string;
  /** false: archive + export the .ipa only. */
  upload: boolean;
  creds?: AscCredentials;
  exec?: Exec;
  log?: Log;
}

export interface BuildResult {
  build: string;
  outDir: string;
  archivePath: string;
  exportPath: string;
  uploaded: boolean;
  /** Exported .ipa/.pkg (export-only mode). */
  artifacts: string[];
  logFiles: string[];
}

/** xcodebuild authentication flags; writes an inline key to a temp file when needed. Returns cleanup. */
function authArgs(creds: AscCredentials | undefined, outDir: string): { args: string[]; cleanup: () => void } {
  if (!creds) return { args: [], cleanup: () => {} };
  if (!creds.issuerId) throw new Error("xcodebuild needs a team API key with issuer id (ASC_ISSUER_ID).");
  let keyPath = creds.keyPath;
  let cleanup = () => {};
  if (!keyPath) {
    keyPath = join(outDir, `AuthKey_${creds.keyId}.p8`);
    writeFileSync(keyPath, creds.privateKey, { mode: 0o600 });
    const tmp = keyPath;
    cleanup = () => rmSync(tmp, { force: true });
  }
  return {
    args: ["-authenticationKeyPath", keyPath, "-authenticationKeyID", creds.keyId, "-authenticationKeyIssuerID", creds.issuerId],
    cleanup,
  };
}

/** xcodegen (optional) → icon check → xcodebuild archive → xcodebuild -exportArchive (uploads when `upload`). */
export async function archiveAndUpload(project: ResolvedProject, opts: BuildOptions): Promise<BuildResult> {
  const exec = opts.exec ?? defaultExec;
  const log = opts.log ?? (() => {});
  const build = validateBuildNumber(opts.build);
  const outDir = join(project.outputRoot, build);
  const archivePath = join(outDir, `${project.scheme}.xcarchive`);
  const exportPath = join(outDir, "export");
  mkdirSync(outDir, { recursive: true });
  const logFiles = [join(outDir, "archive.log"), join(outDir, "export.log")];

  if (project.xcodegen) {
    log("▸ xcodegen generate");
    await xcodegenGenerate(project.xcodeDir, exec, join(outDir, "xcodegen.log"));
  }

  if (project.checkIconAlpha && project.platform === "iOS") {
    const bad = await iconsWithAlpha(project, exec);
    if (bad.length) {
      throw new Error(`App icon has an alpha channel — App Store Connect rejects it:\n${bad.join("\n")}\n(set "checkIconAlpha": false to skip)`);
    }
  }

  const optionsPath = join(outDir, "ExportOptions.plist");
  writeFileSync(optionsPath, exportOptionsPlist({ teamId: project.teamId, upload: opts.upload, extra: project.exportOptions }));

  const auth = authArgs(opts.creds, outDir);
  try {
    log(`▸ Archiving ${project.scheme} (${project.configuration}, build ${build}) …`);
    const archive = await exec(
      "xcodebuild",
      [
        "archive",
        ...containerArgs(project.container),
        "-scheme",
        project.scheme,
        "-configuration",
        project.configuration,
        "-destination",
        project.destination,
        "-archivePath",
        archivePath,
        "-allowProvisioningUpdates",
        ...auth.args,
        `CURRENT_PROJECT_VERSION=${build}`,
      ],
      { cwd: project.xcodeDir, logFile: logFiles[0] },
    );
    if (archive.code !== 0) throw new Error(`xcodebuild archive failed (log: ${logFiles[0]}).\n${summarizeFailure(archive.output)}`);

    log(opts.upload ? "▸ Exporting and uploading to App Store Connect …" : "▸ Exporting …");
    const exported = await exec(
      "xcodebuild",
      ["-exportArchive", "-archivePath", archivePath, "-exportOptionsPlist", optionsPath, "-exportPath", exportPath, "-allowProvisioningUpdates", ...auth.args],
      { cwd: project.xcodeDir, logFile: logFiles[1] },
    );
    if (exported.code !== 0) {
      const hint =
        !opts.upload && /No signing certificate/.test(exported.output)
          ? "\n\nHint: export-only needs a local Apple Distribution certificate in the keychain. Cloud signing with the API key only works when uploading (omit export-only)."
          : "";
      throw new Error(`xcodebuild -exportArchive failed (log: ${logFiles[1]}).\n${summarizeFailure(exported.output)}${hint}`);
    }
  } finally {
    auth.cleanup();
  }

  const artifacts = existsSync(exportPath)
    ? readdirSync(exportPath)
        .filter((n) => /\.(ipa|pkg)$/.test(n))
        .map((n) => join(exportPath, n))
    : [];
  log(opts.upload ? `✓ Build ${build} uploaded` : `✓ Build ${build} exported: ${artifacts.join(", ") || exportPath}`);
  return { build, outDir, archivePath, exportPath, uploaded: opts.upload, artifacts, logFiles };
}
