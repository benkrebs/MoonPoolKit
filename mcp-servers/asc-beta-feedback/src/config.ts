import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { z } from "zod";

export const CONFIG_FILE = ".asc-feedback.json";

const home = (env: NodeJS.ProcessEnv): string => env.HOME || homedir();

/** Central MoonPool secrets (written by the MoonPool gateway): MOONPOOL_SECRETS_FILE or ~/.config/moonpool/secrets.env. */
export function moonpoolSecretsFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.MOONPOOL_SECRETS_FILE || join(home(env), ".config", "moonpool", "secrets.env");
}

/**
 * Env files in precedence order (first definition wins, the process environment always wins):
 * ASC_FEEDBACK_ENV_FILE → MoonPool secrets.env → ~/.config/asc-feedback/.env
 */
export function defaultEnvFiles(env: NodeJS.ProcessEnv = process.env): string[] {
  const files = [env.ASC_FEEDBACK_ENV_FILE ?? "", moonpoolSecretsFile(env), join(home(env), ".config", "asc-feedback", ".env")];
  return [...new Set(files.filter(Boolean))];
}

/** Keys that name the same private key: the first file defining any of them wins for all of them. */
const PRIVATE_KEY_VARS = ["ASC_PRIVATE_KEY", "ASC_PRIVATE_KEY_PATH", "ASC_KEY_PATH"];

const labelList = z.array(z.string());

const ProjectSchema = z.preprocess(
  (v) => (v === false ? { enabled: false } : v),
  z.object({
    enabled: z.boolean().default(true),
    /** User or organisation login that owns the project. Omit owner+number to auto-detect via the repo. */
    owner: z.string().optional(),
    number: z.number().int().positive().optional(),
    statusField: z.string().default("Status"),
    statusValue: z.string().default("Backlog"),
  }),
);

export const ConfigSchema = z.object({
  app: z
    .object({
      id: z.string().optional(),
      bundleId: z.string().optional(),
    })
    .refine((a) => a.id || a.bundleId, { message: "app.id or app.bundleId is required" }),
  github: z
    .object({
      /** owner/name – defaults to the `origin` remote of the project directory. */
      repo: z
        .string()
        .regex(/^[\w.-]+\/[\w.-]+$/)
        .optional(),
      project: ProjectSchema.prefault({}),
      labels: z
        .object({
          common: labelList.default(["beta-feedback"]),
          fix: labelList.default(["bug"]),
          feature: labelList.default(["feature-request"]),
          improvement: labelList.default(["improvement"]),
          crash: labelList.default(["crash"]),
        })
        .prefault({}),
      /** Optional GitHub issue types (organisation repos only), e.g. { "fix": "Bug", "feature": "Feature" }. */
      issueTypes: z
        .object({ fix: z.string(), feature: z.string(), improvement: z.string() })
        .partial()
        .optional(),
      assignees: z.array(z.string()).default([]),
      /** upload: commit screenshots/crash logs to `assetsBranch`; link: use expiring ASC URLs; none: omit. */
      screenshots: z.enum(["upload", "link", "none"]).default("upload"),
      assetsBranch: z.string().default("beta-feedback-assets"),
      /** Comment on closed issues when a grouped crash/duplicate occurs again. */
      commentOnClosedRecurrence: z.boolean().default(true),
    })
    .prefault({}),
  feedback: z
    .object({
      kinds: z.array(z.enum(["screenshot", "crash"])).default(["screenshot", "crash"]),
      /** ISO date; older feedback is ignored. */
      since: z.string().optional(),
      /** Only feedback for this marketing version (e.g. "2.3.0"). */
      version: z.string().optional(),
      /** Put the tester's e-mail into the issue (off by default – issues may be visible to many people). */
      includeTesterEmail: z.boolean().default(false),
    })
    .prefault({}),
  analysis: z
    .object({
      /** auto: anthropic when ANTHROPIC_API_KEY is set, otherwise heuristic. */
      provider: z.enum(["auto", "anthropic", "heuristic"]).default("auto"),
      model: z.string().optional(),
      language: z.enum(["de", "en"]).default("de"),
      /** Path (relative to the config file) of a custom classification prompt. */
      promptFile: z.string().optional(),
      /** Let the analyser detect duplicates among open beta-feedback issues. */
      dedupe: z.boolean().default(true),
      /** Send screenshots to the model (vision). */
      includeImages: z.boolean().default(true),
      /** Extra product context passed to the model (what the app does, domain terms …). */
      context: z.string().optional(),
    })
    .prefault({}),
});

export type Config = z.infer<typeof ConfigSchema>;

export interface ResolvedConfig extends Config {
  /** Directory containing the config file (= project root). */
  projectDir: string;
  configPath: string | null;
  repo: { owner: string; name: string };
}

/**
 * Loads KEY=VALUE files without overriding variables that are already set.
 * The private key (ASC_PRIVATE_KEY, ASC_PRIVATE_KEY_PATH and its alias ASC_KEY_PATH) is taken from one source only,
 * so a key in a higher-precedence file is never shadowed by an alias in a lower one.
 */
export function loadEnvFiles(files?: string[], env: NodeJS.ProcessEnv = process.env): string[] {
  const loaded: string[] = [];
  for (const file of files ?? defaultEnvFiles(env)) {
    if (!file || !existsSync(file)) continue;
    const parsed = parseEnv(readFileSync(file, "utf8"));
    const keySet = PRIVATE_KEY_VARS.some((k) => env[k]);
    for (const [k, v] of Object.entries(parsed)) {
      if (env[k] !== undefined || v === undefined) continue;
      if (keySet && PRIVATE_KEY_VARS.includes(k)) continue;
      env[k] = v;
    }
    loaded.push(file);
  }
  return loaded;
}

export function findConfigFile(startDir: string): string | null {
  let dir = resolve(startDir);
  for (;;) {
    const candidate = join(dir, CONFIG_FILE);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function parseGitHubRemote(url: string): { owner: string; name: string } | null {
  const m = url.trim().match(/github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  return m ? { owner: m[1]!, name: m[2]! } : null;
}

export function detectGitHubRepo(dir: string): { owner: string; name: string } | null {
  try {
    const url = execFileSync("git", ["config", "--get", "remote.origin.url"], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return parseGitHubRemote(url);
  } catch {
    return null;
  }
}

/**
 * Resolves the project configuration. `overrides` lets callers (MCP tools, tests)
 * run without a config file, e.g. `{ app: { bundleId }, github: { repo } }`.
 */
export function loadConfig(projectDir: string, overrides?: unknown): ResolvedConfig {
  const configPath = findConfigFile(projectDir);
  const raw = configPath ? JSON.parse(readFileSync(configPath, "utf8")) : {};
  const merged = deepMerge(raw, overrides ?? {});
  const result = ConfigSchema.safeParse(merged);
  if (!result.success) {
    const where = configPath ?? `${projectDir} (no ${CONFIG_FILE} found)`;
    throw new Error(`Invalid configuration in ${where}:\n${z.prettifyError(result.error)}`);
  }
  const root = configPath ? dirname(configPath) : resolve(projectDir);
  const cfg = result.data;
  const repo = cfg.github.repo
    ? { owner: cfg.github.repo.split("/")[0]!, name: cfg.github.repo.split("/")[1]! }
    : detectGitHubRepo(root);
  if (!repo) {
    throw new Error(
      `Cannot determine the GitHub repository for ${root}. Set "github.repo" in ${CONFIG_FILE} or add a GitHub "origin" remote.`,
    );
  }
  return { ...cfg, projectDir: root, configPath, repo };
}

function deepMerge(a: unknown, b: unknown): unknown {
  if (isPlainObject(a) && isPlainObject(b)) {
    const out: Record<string, unknown> = { ...a };
    for (const [k, v] of Object.entries(b)) out[k] = k in out ? deepMerge(out[k], v) : v;
    return out;
  }
  return b === undefined ? a : b;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export interface AscCredentials {
  keyId: string;
  /** Missing for individual API keys. */
  issuerId?: string;
  privateKey: string;
}

export function loadAscCredentials(env: NodeJS.ProcessEnv = process.env): AscCredentials {
  const keyId = env.ASC_KEY_ID;
  if (!keyId) throw new Error(`ASC_KEY_ID is not set (App Store Connect API key id; MoonPool proxy → ${moonpoolSecretsFile(env)}).`);
  let privateKey = env.ASC_PRIVATE_KEY?.replace(/\\n/g, "\n");
  if (!privateKey) {
    const file = `AuthKey_${keyId}.p8`;
    const candidates = [
      env.ASC_PRIVATE_KEY_PATH,
      env.ASC_KEY_PATH,
      join(home(env), ".config", "moonpool", "keys", file),
      join(home(env), ".appstoreconnect", "private_keys", file),
      join(home(env), ".private_keys", file),
    ]
      .filter((p): p is string => !!p)
      .map((p) => (p.startsWith("~/") ? join(home(env), p.slice(2)) : p));
    const path = candidates.find((p) => existsSync(p));
    if (!path) {
      throw new Error(
        `No App Store Connect private key found. Set ASC_PRIVATE_KEY_PATH (MoonPool proxy → ${moonpoolSecretsFile(env)}) or ASC_PRIVATE_KEY (looked in: ${candidates.join(", ")}).`,
      );
    }
    privateKey = readFileSync(path, "utf8");
  }
  return { keyId, issuerId: env.ASC_ISSUER_ID || undefined, privateKey };
}

export function loadGitHubToken(env: NodeJS.ProcessEnv = process.env): string {
  const token = env.GITHUB_TOKEN || env.GH_TOKEN;
  if (token) return token;
  try {
    const t = execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (t) return t;
  } catch {
    /* fall through */
  }
  throw new Error("No GitHub token. Set GITHUB_TOKEN or run `gh auth login` (scopes: repo, project).");
}
