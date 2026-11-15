import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_FILE, detectGitHubRepo } from "./config.ts";

const SKIP_DIRS: Record<string, true> = { node_modules: true, Pods: true, Carthage: true, ".build": true, DerivedData: true, ".git": true };
const NON_APP_SUFFIX = /(Tests|UITests|Extension|Widget\w*|Intents\w*|Watch\w*|Clip|NotificationService|ShareExtension)$/i;

/** Bundle identifiers found in Xcode / XcodeGen / Tuist project files, most likely app id first. */
export function detectBundleIds(dir: string, depth = 3): string[] {
  const counts = new Map<string, number>();
  const visit = (d: string, level: number) => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(d, e.name);
      let text: string | undefined;
      if (e.isDirectory() && e.name.endsWith(".xcodeproj")) {
        const pbx = join(p, "project.pbxproj");
        if (existsSync(pbx)) text = readFileSync(pbx, "utf8");
      } else if (e.isFile() && ["project.yml", "project.yaml", "Project.swift"].includes(e.name)) {
        text = readFileSync(p, "utf8");
      } else if (e.isDirectory() && level < depth && !SKIP_DIRS[e.name] && !e.name.startsWith(".")) {
        visit(p, level + 1);
      }
      if (!text) continue;
      const re = /(?:PRODUCT_BUNDLE_IDENTIFIER\s*[=:]\s*|bundleId:\s*)"?([A-Za-z0-9.\-]+)"?/g;
      for (const m of text.matchAll(re)) {
        const id = m[1]!;
        if (id.includes("$") || NON_APP_SUFFIX.test(id)) continue;
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
  };
  visit(dir, 0);
  // Shortest id first (extensions append segments), then most frequent.
  return [...counts.entries()]
    .sort((a, b) => a[0].split(".").length - b[0].split(".").length || b[1] - a[1])
    .map(([id]) => id);
}

export function initProject(
  dir: string,
  opts: { bundleId?: string; repo?: string; force?: boolean } = {},
): { path: string; config: Record<string, unknown>; candidates: string[] } {
  const path = join(dir, CONFIG_FILE);
  if (existsSync(path) && !opts.force) throw new Error(`${path} already exists (use --force to overwrite).`);
  const candidates = detectBundleIds(dir);
  const bundleId = opts.bundleId ?? candidates[0];
  if (!bundleId) throw new Error("No bundle identifier found in the project – pass --bundle-id.");
  const detected = detectGitHubRepo(dir);
  const repo = opts.repo ?? (detected ? `${detected.owner}/${detected.name}` : undefined);
  const config = {
    app: { bundleId },
    github: {
      ...(repo ? { repo } : {}),
      project: { statusField: "Status", statusValue: "Backlog" },
    },
    analysis: { language: "de", context: "" },
  };
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
  return { path, config, candidates };
}
