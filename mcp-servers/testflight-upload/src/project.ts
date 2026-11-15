import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import {
  CACHE_DIR,
  expandHome,
  loadProjectConfig,
  type Platform,
  type ProjectConfig,
  testflightDefaults,
  type TesterMode,
} from "./config.ts";
import { exec as defaultExec, type Exec, summarizeFailure } from "./exec.ts";

export interface ResolvedProject {
  /** Directory of .testflight.json, or the given directory. */
  rootDir: string;
  configPath: string | null;
  /** Directory containing the Xcode project / project.yml. */
  xcodeDir: string;
  container: { kind: "workspace" | "project"; path: string };
  xcodegen: boolean;
  scheme: string;
  configuration: string;
  platform: Platform;
  /** xcodebuild -destination for archiving. */
  destination: string;
  bundleId: string;
  teamId?: string;
  marketingVersion?: string;
  productName?: string;
  checkIconAlpha: boolean;
  exportOptions: ProjectConfig["exportOptions"];
  outputRoot: string;
  testflight: {
    group: string;
    testers: string[];
    testerMode: TesterMode;
    whatToTest?: string;
    locale: string;
    usesNonExemptEncryption: boolean;
    distribute: boolean;
  };
}

export interface ResolveOptions {
  /** Partial ProjectConfig merged over .testflight.json (e.g. from CLI flags / MCP arguments). */
  overrides?: unknown;
  exec?: Exec;
  env?: NodeJS.ProcessEnv;
  /** Generate the Xcode project with xcodegen if it does not exist yet (default true). */
  generate?: boolean;
}

const SKIP_DIRS: Record<string, true> = {
  node_modules: true,
  build: true,
  DerivedData: true,
  Pods: true,
  Carthage: true,
  ".build": true,
  ".git": true,
  ".omp": true,
};
const AUX_SCHEME = /(Tests|UITests|Widgets?|Extension|Watch|Notify|Intents|Clip|Share|Keyboard)$/i;

const isDir = (p: string) => existsSync(p) && statSync(p).isDirectory();
const list = (dir: string) => (isDir(dir) ? readdirSync(dir) : []);

function hasXcodeProject(dir: string): boolean {
  return list(dir).some((n) => n.endsWith(".xcodeproj") || n.endsWith(".xcworkspace") || n === "project.yml");
}

/** Finds the directory with the Xcode project: the directory itself, ios/, iOS/, app/, or a single child that has one. */
export function detectXcodeDir(root: string): string {
  if (hasXcodeProject(root)) return root;
  for (const sub of ["ios", "iOS", "app", "App"]) if (hasXcodeProject(join(root, sub))) return join(root, sub);
  const children = list(root)
    .filter((n) => !n.startsWith(".") && !SKIP_DIRS[n])
    .map((n) => join(root, n))
    .filter((p) => isDir(p) && hasXcodeProject(p));
  if (children.length === 1) return children[0]!;
  if (children.length > 1) {
    throw new Error(
      `Several Xcode projects below ${root}: ${children.map((c) => relative(root, c)).join(", ")}. Set "xcodeDir" in .testflight.json or pass projectDir.`,
    );
  }
  throw new Error(`No Xcode project (.xcodeproj, .xcworkspace or project.yml) found in ${root}.`);
}

export function detectContainer(xcodeDir: string, cfg: Pick<ProjectConfig, "workspace" | "project">): ResolvedProject["container"] | null {
  if (cfg.workspace) return { kind: "workspace", path: resolve(xcodeDir, cfg.workspace) };
  if (cfg.project) return { kind: "project", path: resolve(xcodeDir, cfg.project) };
  const names = list(xcodeDir);
  const ws = names.filter((n) => n.endsWith(".xcworkspace"));
  if (ws.length === 1) return { kind: "workspace", path: join(xcodeDir, ws[0]!) };
  const projects = names.filter((n) => n.endsWith(".xcodeproj"));
  if (projects.length === 1) return { kind: "project", path: join(xcodeDir, projects[0]!) };
  if (ws.length > 1 || projects.length > 1) {
    throw new Error(`Several Xcode projects/workspaces in ${xcodeDir}. Set "workspace" or "project" in .testflight.json.`);
  }
  return null;
}

export const containerArgs = (c: ResolvedProject["container"]) => [c.kind === "workspace" ? "-workspace" : "-project", c.path];

/** Picks the app scheme: same name as the project, otherwise the first scheme that is not a test/extension scheme. */
export function pickScheme(schemes: string[], containerName: string): string | undefined {
  return schemes.find((s) => s === containerName) ?? schemes.find((s) => !AUX_SCHEME.test(s)) ?? schemes[0];
}

interface BuildSettingsEntry {
  target?: string;
  buildSettings?: Record<string, string>;
}

/** Chooses the build settings of the app target: target named like the scheme, else the first `.app` product. */
export function pickAppSettings(entries: BuildSettingsEntry[], scheme: string): Record<string, string> | undefined {
  const apps = entries.filter((e) => e.buildSettings?.WRAPPER_EXTENSION === "app");
  return (apps.find((e) => e.target === scheme) ?? entries.find((e) => e.target === scheme) ?? apps[0] ?? entries[0])?.buildSettings;
}

async function run(exec: Exec, cmd: string, args: string[], cwd: string): Promise<string> {
  const r = await exec(cmd, args, { cwd });
  if (r.code !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (exit ${r.code}).\n${summarizeFailure(r.output)}`);
  return r.output;
}

/** xcodebuild may print warnings before the JSON document. */
export function parseJsonOutput<T>(output: string): T {
  const start = output.search(/^[[{]/m);
  if (start < 0) throw new Error(`No JSON in xcodebuild output:\n${output.slice(0, 500)}`);
  return JSON.parse(output.slice(start)) as T;
}

export async function xcodegenGenerate(xcodeDir: string, exec: Exec = defaultExec, logFile?: string): Promise<void> {
  const r = await exec("xcodegen", ["generate"], { cwd: xcodeDir, logFile });
  if (r.code !== 0) throw new Error(`xcodegen generate failed (exit ${r.code}).\n${summarizeFailure(r.output)}`);
}

export async function resolveProject(dir: string, opts: ResolveOptions = {}): Promise<ResolvedProject> {
  const exec = opts.exec ?? defaultExec;
  const defaults = testflightDefaults(opts.env);
  const { config: cfg, configPath } = loadProjectConfig(dir, opts.overrides);
  const rootDir = configPath ? dirname(configPath) : resolve(dir);
  const xcodeDir = cfg.xcodeDir ? resolve(rootDir, cfg.xcodeDir) : detectXcodeDir(rootDir);
  const xcodegen = cfg.xcodegen ?? existsSync(join(xcodeDir, "project.yml"));

  let container = detectContainer(xcodeDir, cfg);
  if (!container && xcodegen && opts.generate !== false) {
    await xcodegenGenerate(xcodeDir, exec);
    container = detectContainer(xcodeDir, cfg);
  }
  if (!container) throw new Error(`No .xcodeproj/.xcworkspace in ${xcodeDir}${xcodegen ? " (run xcodegen generate)" : ""}.`);

  const containerName = basename(container.path).replace(/\.(xcodeproj|xcworkspace)$/, "");
  let scheme = cfg.scheme;
  if (!scheme) {
    const listed = parseJsonOutput<{ project?: { schemes?: string[] }; workspace?: { schemes?: string[] } }>(
      await run(exec, "xcodebuild", ["-list", "-json", ...containerArgs(container)], xcodeDir),
    );
    scheme = pickScheme(listed.workspace?.schemes ?? listed.project?.schemes ?? [], containerName);
    if (!scheme) throw new Error(`No schemes in ${container.path}. Set "scheme" in .testflight.json.`);
  }

  const destination = `generic/platform=${cfg.platform}`;
  const entries = parseJsonOutput<BuildSettingsEntry[]>(
    await run(
      exec,
      "xcodebuild",
      ["-showBuildSettings", "-json", ...containerArgs(container), "-scheme", scheme, "-configuration", cfg.configuration, "-destination", destination],
      xcodeDir,
    ),
  );
  const settings = pickAppSettings(entries, scheme) ?? {};
  const bundleId = cfg.bundleId ?? settings.PRODUCT_BUNDLE_IDENTIFIER;
  if (!bundleId) throw new Error(`Cannot determine the bundle id of scheme ${scheme}. Set "bundleId" in .testflight.json.`);

  return {
    rootDir,
    configPath,
    xcodeDir,
    container,
    xcodegen,
    scheme,
    configuration: cfg.configuration,
    platform: cfg.platform,
    destination,
    bundleId,
    teamId: cfg.teamId ?? (settings.DEVELOPMENT_TEAM || undefined) ?? defaults.teamId,
    marketingVersion: settings.MARKETING_VERSION || undefined,
    productName: settings.PRODUCT_NAME || undefined,
    checkIconAlpha: cfg.checkIconAlpha,
    exportOptions: cfg.exportOptions,
    outputRoot: cfg.outputDir ? resolve(rootDir, expandHome(cfg.outputDir)) : join(CACHE_DIR, "builds", scheme),
    testflight: testflightSettings(cfg.testflight, defaults),
  };
}

export function testflightSettings(
  tf: ProjectConfig["testflight"],
  defaults: ReturnType<typeof testflightDefaults>,
): ResolvedProject["testflight"] {
  return {
    group: tf.group ?? defaults.group,
    testers: tf.testers ?? defaults.testers,
    testerMode: tf.testerMode ?? defaults.testerMode,
    whatToTest: tf.whatToTest,
    locale: tf.locale ?? defaults.locale,
    usesNonExemptEncryption: tf.usesNonExemptEncryption,
    distribute: tf.distribute,
  };
}

/** App icon PNGs (light appearance only – dark/tinted variants may be transparent) below the Xcode directory. */
export function findAppIcons(xcodeDir: string, readJson: (p: string) => unknown): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 8) return;
    for (const name of list(dir)) {
      const p = join(dir, name);
      if (SKIP_DIRS[name] || name.endsWith(".xcodeproj") || name.startsWith(".")) continue;
      if (!isDir(p)) continue;
      if (name.endsWith(".appiconset")) {
        const contents = join(p, "Contents.json");
        if (!existsSync(contents)) continue;
        const json = readJson(contents) as { images?: { filename?: string; appearances?: unknown[] }[] };
        for (const img of json.images ?? []) {
          if (img.filename?.toLowerCase().endsWith(".png") && !img.appearances?.length) out.push(join(p, img.filename));
        }
      } else walk(p, depth + 1);
    }
  };
  walk(xcodeDir, 0);
  return out.filter((p) => existsSync(p));
}
