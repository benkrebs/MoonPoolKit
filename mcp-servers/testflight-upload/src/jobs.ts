import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CACHE_DIR, PACKAGE_DIR } from "./config.ts";

export const JOBS_DIR = join(CACHE_DIR, "jobs");
export const CLI_PATH = join(PACKAGE_DIR, "src", "cli.ts");

export interface JobMeta {
  id: string;
  command: string;
  args: string[];
  cwd: string;
  pid: number;
  startedAt: string;
  logFile: string;
  resultFile: string;
}

export interface JobResult {
  ok: boolean;
  finishedAt: string;
  result?: unknown;
  error?: string;
}

export type JobState = "running" | "succeeded" | "failed" | "died";

export interface JobStatus extends JobMeta {
  state: JobState;
  finishedAt?: string;
  result?: unknown;
  error?: string;
  /** Last lines of the log. */
  tail: string;
}

export interface JobArgs {
  projectDir: string;
  scheme?: string;
  configuration?: string;
  bundleId?: string;
  whatToTest?: string;
  group?: string;
  testers?: string[];
  testerMode?: string;
}

/** CLI flags shared by the background jobs. */
export function jobArgs(a: JobArgs): string[] {
  const args = ["--project", a.projectDir, "--json"];
  const flag = (name: string, v: string | undefined) => v !== undefined && args.push(`--${name}`, v);
  flag("scheme", a.scheme);
  flag("configuration", a.configuration);
  flag("bundle-id", a.bundleId);
  flag("what-to-test", a.whatToTest);
  flag("group", a.group);
  flag("tester-mode", a.testerMode);
  // An empty list is explicit: without the flag the CLI would fall back to TESTFLIGHT_TESTERS.
  if (a.testers?.length === 0) args.push("--no-testers");
  for (const t of a.testers ?? []) args.push("--tester", t);
  return args;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Starts `testflight-upload <command> …args --result-file <f>` detached; survives MCP server restarts. */
export function startJob(command: string, args: string[], cwd: string, jobsDir = JOBS_DIR): JobMeta {
  mkdirSync(jobsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "");
  const id = `${stamp}-${command}-${Math.random().toString(36).slice(2, 6)}`;
  const logFile = join(jobsDir, `${id}.log`);
  const resultFile = join(jobsDir, `${id}.result.json`);
  const fd = openSync(logFile, "a");
  const child = spawn(process.execPath, [CLI_PATH, command, ...args, "--result-file", resultFile], {
    cwd,
    detached: true,
    stdio: ["ignore", fd, fd],
    // MCP job output is read by agents: keep the CLI child English.
    env: { ...process.env, FORCE_COLOR: "0", MOONPOOL_LANG: "en" },
  });
  child.unref();
  const meta: JobMeta = { id, command, args, cwd, pid: child.pid ?? -1, startedAt: new Date().toISOString(), logFile, resultFile };
  writeFileSync(join(jobsDir, `${id}.json`), JSON.stringify(meta, null, 2));
  return meta;
}

export function tailFile(file: string, lines: number): string {
  if (!existsSync(file)) return "";
  return readFileSync(file, "utf8").trimEnd().split("\n").slice(-lines).join("\n");
}

export function getJob(id: string, tailLines = 40, jobsDir = JOBS_DIR): JobStatus {
  if (!/^[\w-]+$/.test(id)) throw new Error(`Invalid job id: ${id}`);
  const metaFile = join(jobsDir, `${id}.json`);
  if (!existsSync(metaFile)) throw new Error(`Unknown job ${id}.`);
  const meta = JSON.parse(readFileSync(metaFile, "utf8")) as JobMeta;
  const tail = tailFile(meta.logFile, tailLines);
  if (existsSync(meta.resultFile)) {
    const r = JSON.parse(readFileSync(meta.resultFile, "utf8")) as JobResult;
    return { ...meta, state: r.ok ? "succeeded" : "failed", finishedAt: r.finishedAt, result: r.result, error: r.error, tail };
  }
  return { ...meta, state: isAlive(meta.pid) ? "running" : "died", tail };
}

export function listJobs(limit = 10, jobsDir = JOBS_DIR): JobStatus[] {
  if (!existsSync(jobsDir)) return [];
  return readdirSync(jobsDir)
    .filter((n) => /^[\w-]+\.json$/.test(n) && !n.endsWith(".result.json"))
    .map((n) => ({ n, t: statSync(join(jobsDir, n)).mtimeMs }))
    .sort((a, b) => b.t - a.t)
    .slice(0, limit)
    .map(({ n }) => getJob(n.replace(/\.json$/, ""), 5, jobsDir));
}

export function writeResult(file: string, r: Omit<JobResult, "finishedAt">): void {
  writeFileSync(file, JSON.stringify({ ...r, finishedAt: new Date().toISOString() }, null, 2));
}
