import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { z } from "zod";

export const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** Legacy tool-local configuration (git-ignored) inside the package: `config/.env` and `config/keys/AuthKey_<ID>.p8`. */
export const LEGACY_CONFIG_DIR = join(PACKAGE_DIR, "config");
export const PROJECT_CONFIG_FILE = ".testflight.json";
export const CACHE_DIR = process.env.TESTFLIGHT_CACHE_DIR ?? join(homedir(), ".cache", "testflight-upload");
/** Legacy key directory used by MoonPool's upload.sh (AuthKey_*.p8, keyID.md, issuerID.md). */
export const APPCONNECT_DIR = join(homedir(), ".appconnect");

export const expandHome = (p: string): string => (p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : p);

const home = (env: NodeJS.ProcessEnv): string => env.HOME || homedir();

/** Tool configuration directory (`.env`, `keys/`): TESTFLIGHT_CONFIG_DIR or ~/.config/testflight-upload. */
export function toolConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.TESTFLIGHT_CONFIG_DIR || join(home(env), ".config", "testflight-upload");
}

/** Directories searched for `.env` and `keys/`; an explicit TESTFLIGHT_CONFIG_DIR replaces both defaults. */
export function toolConfigDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  return env.TESTFLIGHT_CONFIG_DIR ? [env.TESTFLIGHT_CONFIG_DIR] : [toolConfigDir(env), LEGACY_CONFIG_DIR];
}

/** Central MoonPool secrets (written by the MoonPool gateway): MOONPOOL_SECRETS_FILE or ~/.config/moonpool/secrets.env. */
export function moonpoolSecretsFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.MOONPOOL_SECRETS_FILE || join(home(env), ".config", "moonpool", "secrets.env");
}

/**
 * Env files in precedence order (first definition wins, the process environment always wins):
 * TESTFLIGHT_ENV_FILE → MoonPool secrets.env → ~/.config/testflight-upload/.env → legacy <pkg>/config/.env
 */
export function defaultEnvFiles(env: NodeJS.ProcessEnv = process.env): string[] {
  const files = [env.TESTFLIGHT_ENV_FILE ?? "", moonpoolSecretsFile(env), ...toolConfigDirs(env).map((d) => join(d, ".env"))];
  return [...new Set(files.filter(Boolean))];
}

/** Keys that name the same private key: the first file defining any of them wins for all of them. */
const PRIVATE_KEY_VARS = ["ASC_PRIVATE_KEY", "ASC_KEY_PATH", "ASC_PRIVATE_KEY_PATH"];

/**
 * Loads KEY=VALUE files without overriding variables that are already set.
 * Relative values of `*_PATH` keys resolve against the directory of the file that defines them.
 * The private key (ASC_PRIVATE_KEY, ASC_KEY_PATH and its alias ASC_PRIVATE_KEY_PATH) is taken from one source only,
 * so a key in a higher-precedence file is never shadowed by an alias in a lower one.
 */
export function loadEnvFiles(files?: string[], env: NodeJS.ProcessEnv = process.env): string[] {
  const loaded: string[] = [];
  for (const file of files ?? defaultEnvFiles(env)) {
    if (!existsSync(file)) continue;
    const parsed = parseEnv(readFileSync(file, "utf8"));
    const keySet = PRIVATE_KEY_VARS.some((k) => env[k]);
    for (const [k, raw] of Object.entries(parsed)) {
      if (env[k] !== undefined || raw === undefined) continue;
      if (keySet && PRIVATE_KEY_VARS.includes(k)) continue;
      let v = raw;
      if (k.endsWith("_PATH") && v && !isAbsolute(v) && !v.startsWith("~")) v = resolve(dirname(file), v);
      env[k] = v;
    }
    loaded.push(file);
  }
  return loaded;
}

// ---- App Store Connect API key ---------------------------------------------

export interface AscCredentials {
  keyId: string;
  /** Missing for individual API keys. */
  issuerId?: string;
  privateKey: string;
  /** Path of the .p8 file, if the key came from a file (xcodebuild needs a file). */
  keyPath?: string;
  /** Human readable origin, for status output. */
  source: string;
}

/**
 * Resolves the App Store Connect API key:
 * 1. ASC_KEY_ID (+ ASC_ISSUER_ID) with ASC_PRIVATE_KEY, ASC_KEY_PATH / ASC_PRIVATE_KEY_PATH (alias) or a file
 *    AuthKey_<ID>.p8 in the tool config dirs, ~/.config/moonpool/keys, ~/.appconnect, ~/.appstoreconnect/private_keys,
 *    ~/.private_keys
 * 2. ~/.appconnect/keyID.md + issuerID.md (MoonPool layout, the "Admin" key is preferred – needed for cloud signing)
 */
export function loadAscCredentials(env: NodeJS.ProcessEnv = process.env, appconnectDir = env.ASC_DIR ?? APPCONNECT_DIR): AscCredentials {
  let keyId = env.ASC_KEY_ID?.trim();
  let issuerId = env.ASC_ISSUER_ID?.trim() || undefined;
  let source = "environment";
  if (!keyId) {
    const ids = join(appconnectDir, "keyID.md");
    const issuer = join(appconnectDir, "issuerID.md");
    if (!existsSync(ids) || !existsSync(issuer)) {
      throw new Error(
        `No App Store Connect API key configured. Set ASC_KEY_ID, ASC_ISSUER_ID and ASC_PRIVATE_KEY_PATH in the MoonPool proxy (${moonpoolSecretsFile(env)}) or in ${join(toolConfigDir(env), ".env")}.`,
      );
    }
    const text = readFileSync(ids, "utf8");
    keyId = text.match(/Admin\s*:\s*([A-Z0-9]{10})/)?.[1] ?? text.match(/\b[A-Z0-9]{10}\b/)?.[0];
    if (!keyId) throw new Error(`No key id found in ${ids}.`);
    issuerId = readFileSync(issuer, "utf8").trim();
    source = appconnectDir;
  }

  const inline = env.ASC_PRIVATE_KEY?.replace(/\\n/g, "\n");
  if (inline) return { keyId, issuerId, privateKey: inline, source: `${source} (ASC_PRIVATE_KEY)` };

  const file = `AuthKey_${keyId}.p8`;
  const candidates = [
    env.ASC_KEY_PATH,
    env.ASC_PRIVATE_KEY_PATH,
    ...toolConfigDirs(env).map((d) => join(d, "keys", file)),
    join(home(env), ".config", "moonpool", "keys", file),
    join(appconnectDir, file),
    join(home(env), ".appstoreconnect", "private_keys", file),
    join(home(env), ".private_keys", file),
  ]
    .filter((p): p is string => !!p)
    .map(expandHome);
  const keyPath = candidates.find((p) => existsSync(p));
  if (!keyPath) throw new Error(`Private key for ${keyId} not found (looked in: ${candidates.join(", ")}).`);
  return { keyId, issuerId, privateKey: readFileSync(keyPath, "utf8"), keyPath, source };
}

// ---- Project configuration (.testflight.json, optional) --------------------

export const TesterModeSchema = z.enum(["add", "exact"]);
export type TesterMode = z.infer<typeof TesterModeSchema>;

export const PlatformSchema = z.enum(["iOS", "macOS", "tvOS", "visionOS"]);
export type Platform = z.infer<typeof PlatformSchema>;

export const ProjectConfigSchema = z.object({
  /** Directory with the .xcodeproj / .xcworkspace / project.yml, relative to the config file (default: auto-detect). */
  xcodeDir: z.string().optional(),
  /** .xcworkspace (relative to xcodeDir) – takes precedence over `project`. */
  workspace: z.string().optional(),
  /** .xcodeproj (relative to xcodeDir). */
  project: z.string().optional(),
  scheme: z.string().optional(),
  configuration: z.string().default("Release"),
  platform: PlatformSchema.default("iOS"),
  /** Run `xcodegen generate` before building (default: when project.yml exists). */
  xcodegen: z.boolean().optional(),
  /** Defaults to PRODUCT_BUNDLE_IDENTIFIER of the scheme's app target. */
  bundleId: z.string().optional(),
  /** Defaults to DEVELOPMENT_TEAM of the app target, then TESTFLIGHT_TEAM_ID. */
  teamId: z.string().optional(),
  /** Abort when an app icon has an alpha channel (App Store Connect rejects those). */
  checkIconAlpha: z.boolean().default(true),
  /** Extra keys for ExportOptions.plist. */
  exportOptions: z.record(z.string(), z.union([z.string(), z.boolean(), z.number()])).default({}),
  /** Where archives/exports go (default: ~/.cache/testflight-upload/builds/<scheme>/<build>). */
  outputDir: z.string().optional(),
  testflight: z
    .object({
      /** Internal beta group (created with access to all builds if missing). Default TESTFLIGHT_GROUP or "Intern". */
      group: z.string().optional(),
      /** E-mail addresses of App Store Connect users that should be in the group. Default TESTFLIGHT_TESTERS. */
      testers: z.array(z.string()).optional(),
      /** add: only add missing testers · exact: also remove members not in `testers`. Default TESTFLIGHT_TESTER_MODE or add. */
      testerMode: TesterModeSchema.optional(),
      /** "What to test" text of the build. */
      whatToTest: z.string().optional(),
      locale: z.string().optional(),
      /** Export compliance answer when the build does not declare ITSAppUsesNonExemptEncryption. */
      usesNonExemptEncryption: z.boolean().default(false),
      /** Wait for processing and distribute to the group after the upload. */
      distribute: z.boolean().default(true),
    })
    .prefault({}),
});
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;

export function findUp(startDir: string, name: string): string | null {
  let dir = resolve(startDir);
  for (;;) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function loadProjectConfig(dir: string, overrides: unknown = {}): { config: ProjectConfig; configPath: string | null } {
  const configPath = findUp(dir, PROJECT_CONFIG_FILE);
  const raw = configPath ? JSON.parse(readFileSync(configPath, "utf8")) : {};
  const result = ProjectConfigSchema.safeParse(deepMerge(raw, overrides));
  if (!result.success) {
    throw new Error(`Invalid configuration in ${configPath ?? "overrides"}:\n${z.prettifyError(result.error)}`);
  }
  return { config: result.data, configPath };
}

/** TestFlight defaults shared by all projects (tool config / global env). */
export function testflightDefaults(env: NodeJS.ProcessEnv = process.env) {
  const testers = (env.TESTFLIGHT_TESTERS ?? "")
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const mode = TesterModeSchema.safeParse(env.TESTFLIGHT_TESTER_MODE);
  return {
    group: env.TESTFLIGHT_GROUP || "Intern",
    testers,
    testerMode: mode.success ? mode.data : ("add" as TesterMode),
    locale: env.TESTFLIGHT_LOCALE || "de-DE",
    teamId: env.TESTFLIGHT_TEAM_ID || undefined,
  };
}

export function deepMerge(a: unknown, b: unknown): unknown {
  if (isPlainObject(a) && isPlainObject(b)) {
    const out: Record<string, unknown> = { ...a };
    for (const [k, v] of Object.entries(b)) {
      if (v === undefined) continue;
      out[k] = k in out ? deepMerge(out[k], v) : v;
    }
    return out;
  }
  return b === undefined ? a : b;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
