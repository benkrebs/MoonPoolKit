import { setTimeout as delay } from "node:timers/promises";
import type { AscClient, Build } from "./asc.ts";
import type { TesterMode } from "./config.ts";

export interface DistributeOptions {
  bundleId: string;
  /** CFBundleVersion of the uploaded build. */
  build: string;
  group: string;
  testers: string[];
  testerMode: TesterMode;
  whatToTest?: string;
  locale: string;
  usesNonExemptEncryption: boolean;
  /** Max. wait for processing (default 60 min). */
  timeoutMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<unknown>;
  log?: (line: string) => void;
}

export interface DistributeResult {
  app: { id: string; name: string; bundleId: string };
  build: Build;
  group: { id: string; name: string; created: boolean };
  testersAdded: string[];
  testersRemoved: string[];
  whatToTest?: "created" | "updated";
  warnings: string[];
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Polls App Store Connect until the build is processed (VALID). */
export async function waitForBuild(
  client: AscClient,
  appId: string,
  version: string,
  opts: Pick<DistributeOptions, "timeoutMs" | "pollMs" | "sleep" | "log"> = {},
): Promise<Build> {
  const timeoutMs = opts.timeoutMs ?? 60 * 60_000;
  const pollMs = opts.pollMs ?? 30_000;
  const sleep = opts.sleep ?? ((ms: number) => delay(ms));
  const started = Date.now();
  let last = "";
  for (let waited = 0; ; waited += pollMs) {
    const [build] = await client.listBuilds(appId, { version, limit: 1 });
    const state = build?.processingState ?? "NOT_FOUND";
    if (state !== last) opts.log?.(`build ${version}: ${state}`);
    last = state;
    if (build && state === "VALID") return build;
    if (build && (state === "FAILED" || state === "INVALID")) {
      throw new Error(`Build ${version} is ${state} in App Store Connect (see the e-mail from Apple / App Store Connect → TestFlight).`);
    }
    if (waited >= timeoutMs || Date.now() - started >= timeoutMs) {
      throw new Error(`Build ${version} still ${state} after ${Math.round(timeoutMs / 60_000)} min. Run distribute again later.`);
    }
    await sleep(pollMs);
  }
}

/**
 * Makes a processed build available to an internal TestFlight group:
 * export compliance → "What to test" → internal group (created if missing) → testers → build access.
 */
export async function distribute(client: AscClient, o: DistributeOptions): Promise<DistributeResult> {
  const log = o.log ?? (() => {});
  const warnings: string[] = [];
  const app = await client.findApp(o.bundleId);
  if (!app) throw new Error(`No App Store Connect app with bundle id ${o.bundleId}. Create it first (App Store Connect → Apps → + → New App).`);
  log(`app ${app.name} (${app.id})`);

  let build = await waitForBuild(client, app.id, o.build, o);

  if (build.usesNonExemptEncryption == null) {
    await client.setUsesNonExemptEncryption(build.id, o.usesNonExemptEncryption);
    build = { ...build, usesNonExemptEncryption: o.usesNonExemptEncryption };
    log(`export compliance: usesNonExemptEncryption=${o.usesNonExemptEncryption}`);
  }

  let whatToTest: DistributeResult["whatToTest"];
  if (o.whatToTest) {
    try {
      whatToTest = await client.setWhatToTest(build.id, o.locale, o.whatToTest);
      log(`what to test (${o.locale}): ${whatToTest}`);
    } catch (e) {
      warnings.push(`what to test skipped: ${errMsg(e)}`);
    }
  }

  const groups = await client.listBetaGroups(app.id);
  let group = groups.find((g) => g.isInternalGroup && g.name === o.group);
  let created = false;
  if (!group) {
    if (groups.some((g) => g.name === o.group)) throw new Error(`Beta group "${o.group}" exists but is external; choose an internal group.`);
    group = await client.createInternalGroup(app.id, o.group);
    created = true;
    log(`created internal group "${o.group}"`);
  }

  const testersAdded: string[] = [];
  const testersRemoved: string[] = [];
  const wanted = new Set(o.testers.map((e) => e.toLowerCase()));
  if (wanted.size > 0) {
    const members = await client.listGroupTesters(group.id);
    const memberEmails = new Set(members.map((t) => t.email?.toLowerCase()));
    if (o.testerMode === "exact") {
      const extra = members.filter((t) => !wanted.has(t.email?.toLowerCase() ?? ""));
      if (extra.length) {
        try {
          await client.removeGroupTesters(group.id, extra.map((t) => t.id));
          testersRemoved.push(...extra.map((t) => t.email ?? t.id));
          log(`removed testers: ${testersRemoved.join(", ")}`);
        } catch (e) {
          warnings.push(`removing testers: ${errMsg(e)}`);
        }
      }
    }
    const missing = [...wanted].filter((e) => !memberEmails.has(e));
    if (missing.length) {
      const users = await client.listUsers();
      for (const email of missing) {
        const user = users.find((u) => u.username?.toLowerCase() === email);
        if (!user) {
          warnings.push(`${email} is not an App Store Connect user of the team – internal groups only accept team members.`);
          continue;
        }
        try {
          await client.addTesterToGroup(group.id, { email, firstName: user.firstName, lastName: user.lastName });
          testersAdded.push(email);
          log(`added tester ${email}`);
        } catch (e) {
          warnings.push(`tester ${email}: ${errMsg(e)}`);
        }
      }
    }
  }

  if (!group.hasAccessToAllBuilds) {
    await client.addBuildToGroup(group.id, build.id);
    log(`build ${o.build} added to "${group.name}"`);
  }
  for (const w of warnings) log(`⚠ ${w}`);
  log(`✓ build ${o.build} is available to internal TestFlight group "${group.name}"`);

  return { app, build, group: { id: group.id, name: group.name, created }, testersAdded, testersRemoved, whatToTest, warnings };
}
