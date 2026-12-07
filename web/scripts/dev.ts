#!/usr/bin/env node
// `npm run dev`: the server (node --watch, environment from web/.env) on :8080 and Vite on :5173, which proxies
// /api, /raw, /web, /auth, /app-api, /health and /ws to the server. Ctrl-C stops both.

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envFile = path.join(root, ".env");
// web/.env first (does not override the shell environment), then local defaults.
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
const env = {
  ...process.env,
  DATA_DIR: process.env.DATA_DIR ?? path.join(root, "data"),
  COOKIE_SECURE: process.env.COOKIE_SECURE ?? "false",
  LOG_LEVEL: process.env.LOG_LEVEL ?? "debug",
};
const vite = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "vite.cmd" : "vite");

const children: ChildProcess[] = [
  spawn(process.execPath, ["--watch", "server/main.ts"], {
    cwd: root,
    env,
    stdio: "inherit",
  }),
];
if (fs.existsSync(vite)) children.push(spawn(vite, ["app"], { cwd: root, env, stdio: "inherit" }));
else process.stderr.write("dev: vite not installed (npm install) – starting the server only\n");

let stopping = false;
const stop = (code: number): void => {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  process.exitCode = code;
};
for (const child of children) child.once("exit", (code) => stop(code ?? 0));
process.once("SIGINT", () => stop(0));
process.once("SIGTERM", () => stop(0));
