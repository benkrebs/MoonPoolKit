import { AscClient, type App, type BetaGroup, type Build } from "./asc.ts";
import { defaultEnvFiles, loadEnvFiles } from "./config.ts";
import { credentials, type Deps, resolveTarget, type TargetOptions } from "./pipeline.ts";
import type { ResolvedProject } from "./project.ts";

export interface Status {
  ok: boolean;
  envFiles: string[];
  credentials?: { keyId: string; issuerId?: string; keyPath?: string; source: string };
  project?: Omit<ResolvedProject, "exportOptions">;
  app?: App | null;
  builds?: Build[];
  group?: BetaGroup | null;
  problems: string[];
  lines: string[];
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Diagnostics for agents: everything an upload needs, with concrete problems instead of exceptions. */
export async function status(o: TargetOptions, deps: Deps = {}): Promise<Status> {
  const envFiles = loadEnvFiles(defaultEnvFiles(deps.env), deps.env);
  const s: Status = { ok: false, envFiles, problems: [], lines: [] };
  const line = (l: string) => s.lines.push(l);
  line(`config files: ${envFiles.join(", ") || "none"}`);

  let client: AscClient | undefined;
  try {
    const c = credentials(deps);
    s.credentials = { keyId: c.keyId, issuerId: c.issuerId, keyPath: c.keyPath, source: c.source };
    client = new AscClient(c, { fetch: deps.fetch, sleep: deps.sleep });
    line(`API key: ${c.keyId} (issuer ${c.issuerId ?? "individual key"}) from ${c.keyPath ?? c.source}`);
  } catch (e) {
    s.problems.push(errMsg(e));
  }

  try {
    const { exportOptions: _ignored, ...project } = await resolveTarget(o, deps);
    s.project = project;
    line(`project: ${project.container.path}${project.xcodegen ? " (xcodegen)" : ""}`);
    line(`scheme: ${project.scheme} · ${project.configuration} · ${project.destination}`);
    line(`app: ${project.bundleId} · version ${project.marketingVersion ?? "?"} · team ${project.teamId ?? "?"}`);
    const tf = project.testflight;
    line(`TestFlight: group "${tf.group}" · testers ${tf.testers.join(", ") || "(unchanged)"} · mode ${tf.testerMode} · locale ${tf.locale}`);
    line(`output: ${project.outputRoot}/<build>`);
    if (!project.teamId) s.problems.push("No development team: set DEVELOPMENT_TEAM in the project, teamId in .testflight.json or TESTFLIGHT_TEAM_ID.");
  } catch (e) {
    s.problems.push(errMsg(e));
  }

  if (client) {
    const bundleId = s.project?.bundleId ?? o.bundleId;
    try {
      if (bundleId) {
        s.app = await client.findApp(bundleId);
        if (!s.app) s.problems.push(`No App Store Connect app with bundle id ${bundleId} – create it in App Store Connect first.`);
        else {
          line(`App Store Connect: ${s.app.name} (${s.app.id})`);
          s.builds = await client.listBuilds(s.app.id, { limit: 5 });
          for (const b of s.builds) line(`  build ${b.marketingVersion ?? "?"} (${b.version}) ${b.processingState} ${b.uploadedDate ?? ""}`);
          const groupName = s.project?.testflight.group;
          if (groupName) {
            s.group = (await client.listBetaGroups(s.app.id)).find((g) => g.name === groupName) ?? null;
            line(s.group ? `  group "${s.group.name}" (${s.group.isInternalGroup ? "internal" : "external"})` : `  group "${groupName}" will be created`);
          }
        }
      } else {
        await client.listApps();
        line("App Store Connect: API key works");
      }
    } catch (e) {
      s.problems.push(`App Store Connect: ${errMsg(e)}`);
    }
  }

  s.ok = s.problems.length === 0;
  for (const p of s.problems) line(`✗ ${p}`);
  if (s.ok) line("✓ ready to upload");
  return s;
}
