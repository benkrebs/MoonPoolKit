import { AscClient, type FetchLike } from "./asc.ts";
import { archiveAndUpload, type BuildResult, type Log, timestampBuildNumber, validateBuildNumber } from "./build.ts";
import { type AscCredentials, loadAscCredentials, loadEnvFiles, loadProjectConfig, type TesterMode, testflightDefaults } from "./config.ts";
import { distribute, type DistributeResult } from "./distribute.ts";
import type { Exec } from "./exec.ts";
import { type ResolvedProject, resolveProject, testflightSettings } from "./project.ts";

/** Options shared by CLI flags and MCP arguments; undefined = use .testflight.json / defaults. */
export interface TargetOptions {
  projectDir: string;
  scheme?: string;
  configuration?: string;
  bundleId?: string;
  group?: string;
  testers?: string[];
  testerMode?: TesterMode;
  whatToTest?: string;
  locale?: string;
}

export interface UploadOptions extends TargetOptions {
  /** Default: timestamp YYYYMMDDHHMM. */
  build?: string;
  /** false: archive + export only, nothing is uploaded. */
  upload?: boolean;
  /** false: skip waiting for processing / TestFlight distribution. Default from config (true). */
  distribute?: boolean;
  timeoutMinutes?: number;
}

export interface Deps {
  exec?: Exec;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<unknown>;
  env?: NodeJS.ProcessEnv;
  log?: Log;
  creds?: AscCredentials;
}

export function overridesFrom(o: TargetOptions) {
  return {
    scheme: o.scheme,
    configuration: o.configuration,
    bundleId: o.bundleId,
    testflight: { group: o.group, testers: o.testers, testerMode: o.testerMode, whatToTest: o.whatToTest, locale: o.locale },
  };
}

export function credentials(deps: Deps): AscCredentials {
  if (deps.creds) return deps.creds;
  loadEnvFiles(undefined, deps.env);
  return loadAscCredentials(deps.env);
}

export async function resolveTarget(o: TargetOptions, deps: Deps = {}): Promise<ResolvedProject> {
  loadEnvFiles(undefined, deps.env);
  return resolveProject(o.projectDir, { overrides: overridesFrom(o), exec: deps.exec, env: deps.env });
}

/** bundle id + TestFlight settings; only runs xcodebuild when the bundle id is neither given nor configured. */
export async function resolveDistribution(o: TargetOptions, deps: Deps = {}): Promise<Pick<ResolvedProject, "bundleId" | "testflight">> {
  loadEnvFiles(undefined, deps.env);
  const { config } = loadProjectConfig(o.projectDir, overridesFrom(o));
  if (!config.bundleId) return resolveTarget(o, deps);
  return { bundleId: config.bundleId, testflight: testflightSettings(config.testflight, testflightDefaults(deps.env)) };
}

export interface UploadResult {
  project: Pick<ResolvedProject, "xcodeDir" | "scheme" | "bundleId" | "teamId" | "marketingVersion" | "configuration">;
  build: BuildResult;
  distribution?: DistributeResult;
}

/** Full pipeline: resolve project → archive → export/upload → wait for processing → internal TestFlight. */
export async function upload(o: UploadOptions, deps: Deps = {}): Promise<UploadResult> {
  const log = deps.log ?? (() => {});
  const doUpload = o.upload !== false;
  const creds = doUpload ? credentials(deps) : undefined;
  const project = await resolveTarget(o, deps);
  const build = validateBuildNumber(o.build ?? timestampBuildNumber());
  log(`project ${project.container.path} · scheme ${project.scheme} · ${project.bundleId} · version ${project.marketingVersion ?? "?"} (${build})`);

  const built = await archiveAndUpload(project, { build, upload: doUpload, creds, exec: deps.exec, log });
  const summary = {
    xcodeDir: project.xcodeDir,
    scheme: project.scheme,
    bundleId: project.bundleId,
    teamId: project.teamId,
    marketingVersion: project.marketingVersion,
    configuration: project.configuration,
  };
  if (!doUpload || (o.distribute ?? project.testflight.distribute) === false) return { project: summary, build: built };

  log("▸ Waiting for App Store Connect processing …");
  const distribution = await distributeBuild(project, build, o, { ...deps, creds });
  return { project: summary, build: built, distribution };
}

export async function distributeBuild(
  project: Pick<ResolvedProject, "bundleId" | "testflight">,
  build: string,
  o: { timeoutMinutes?: number; whatToTest?: string },
  deps: Deps = {},
): Promise<DistributeResult> {
  const client = new AscClient(credentials(deps), { fetch: deps.fetch, sleep: deps.sleep });
  const tf = project.testflight;
  return distribute(client, {
    bundleId: project.bundleId,
    build: validateBuildNumber(build),
    group: tf.group,
    testers: tf.testers,
    testerMode: tf.testerMode,
    whatToTest: o.whatToTest ?? tf.whatToTest,
    locale: tf.locale,
    usesNonExemptEncryption: tf.usesNonExemptEncryption,
    timeoutMs: (o.timeoutMinutes ?? 60) * 60_000,
    sleep: deps.sleep,
    log: deps.log,
  });
}
