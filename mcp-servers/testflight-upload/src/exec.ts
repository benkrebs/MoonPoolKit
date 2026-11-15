import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";

export interface ExecOptions {
  cwd: string;
  /** Full output is appended here; the returned `output` then only keeps the tail. */
  logFile?: string;
  env?: NodeJS.ProcessEnv;
}

export interface ExecResult {
  code: number;
  /** Combined stdout + stderr (tail only when `logFile` is set). */
  output: string;
}

export type Exec = (cmd: string, args: string[], opts: ExecOptions) => Promise<ExecResult>;

const TAIL_BYTES = 256 * 1024;

export const exec: Exec = (cmd, args, opts) => {
  const { promise, resolve, reject } = Promise.withResolvers<ExecResult>();
  const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, stdio: ["ignore", "pipe", "pipe"] });
  const log = opts.logFile ? createWriteStream(opts.logFile, { flags: "a" }) : null;
  let output = "";
  const onData = (chunk: Buffer) => {
    log?.write(chunk);
    output += chunk.toString("utf8");
    if (log && output.length > TAIL_BYTES * 2) output = output.slice(-TAIL_BYTES);
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child.on("error", (e) => {
    log?.end();
    reject(new Error(`${cmd}: ${e.message}`));
  });
  child.on("close", (code) => {
    const done = () => resolve({ code: code ?? 1, output: log ? output.slice(-TAIL_BYTES) : output });
    if (log) log.end(done);
    else done();
  });
  return promise;
};

/** Lines worth showing from a failed xcodebuild run: errors plus the last lines. */
export function summarizeFailure(output: string, tail = 30): string {
  const lines = output.split("\n");
  const errors = [...new Set(lines.filter((l) => /\berror\b[: ]|\*\* .* FAILED \*\*|^\s*Error Domain=/i.test(l)).map((l) => l.trim()))];
  const last = lines.slice(-tail).join("\n").trim();
  return [errors.length ? `errors:\n${errors.slice(0, 30).join("\n")}` : "", `last output:\n${last}`].filter(Boolean).join("\n\n");
}
