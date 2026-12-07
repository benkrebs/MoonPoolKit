// Tests for scripts/install.sh – no network: the kit is cloned from a local git repository with tags, temporary
// HOME, stub npm/brew (and open/osascript/ditto for the app install on macOS).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const SOURCE = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(SOURCE, "scripts", "install.sh");
const darwin = process.platform === "darwin";
const GIT_ENV = { GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };

interface Env {
  root: string;
  home: string;
  bin: string;
  origin: string;
  log: string;
}

function stub(bin: string, name: string, body: string) {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

/** Local "origin" with the kit committed on main plus the given tags (each on its own commit). */
function setup(tags: string[]): Env {
  const root = mkdtempSync(join(tmpdir(), "moonpoolkit-install-"));
  const origin = join(root, "origin");
  const skip = new Set(["node_modules", ".git", "website", "relay", "web", "templates"]);
  cpSync(SOURCE, origin, { recursive: true, filter: (src) => !skip.has(basename(src)) });
  const git = (...args: string[]) => execFileSync("git", ["-C", origin, ...args], { env: { ...process.env, ...GIT_ENV }, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "kit");
  for (const tag of tags) {
    git("commit", "-q", "--allow-empty", "-m", `release ${tag}`);
    git("tag", tag);
  }
  git("commit", "-q", "--allow-empty", "-m", "work in progress");
  const home = join(root, "home");
  mkdirSync(home);
  const bin = join(root, "stubs");
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "node"));
  const log = join(root, "calls.log");
  writeFileSync(log, "");
  stub(bin, "npm", `printf '%s\\n' "npm $*" >> "${log}"`);
  stub(bin, "brew", `printf '%s\\n' "brew $*" >> "${log}"; [ "$1" = --version ] && echo "Homebrew 4.6.0"; exit 0`);
  stub(bin, "open", `printf '%s\\n' "open $*" >> "${log}"`);
  stub(bin, "osascript", `printf '%s\\n' "osascript $*" >> "${log}"`);
  return { root, home, bin, origin, log };
}

function install(e: Env, args: string[], extra: Record<string, string> = {}) {
  const r = spawnSync("bash", [SCRIPT, ...args], {
    env: { HOME: e.home, PATH: `${e.bin}:/usr/bin:/bin`, MOONPOOL_KIT_REPO: e.origin, ...extra },
    encoding: "utf8",
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const kitDir = (e: Env) => join(e.home, ".local/share/moonpool/kit");
const head = (e: Env) => execFileSync("git", ["-C", kitDir(e), "describe", "--tags", "--always"], { encoding: "utf8" }).trim();
const setupJson = (e: Env) => join(e.home, ".config/moonpool/setup.json");

describe("install.sh", () => {
  test("release channel: newest stable tag, setup.json merged atomically with 0600, kit set up", () => {
    const e = setup(["v0.9.0", "v0.10.0", "v0.11.0-rc1"]);
    mkdirSync(dirname(setupJson(e)), { recursive: true });
    writeFileSync(setupJson(e), JSON.stringify({ complete: true, agents: ["omp"], channels: { moonpool: "main" } }));
    const r = install(e, ["--yes", "--no-proxy", "--agents", "omp"]);
    assert.equal(r.code, 0, r.err + r.out);
    assert.match(r.out, /Kanal release: v0\.10\.0/);
    assert.equal(head(e), "v0.10.0");
    assert.deepEqual(JSON.parse(readFileSync(setupJson(e), "utf8")), { complete: true, agents: ["omp"], channels: { moonpool: "main", kit: "release" } });
    assert.equal(statSync(setupJson(e)).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(dirname(setupJson(e))), ["setup.json"], "no temp files left");
    assert.match(r.out, /MOONPOOL_RESULT \{"ok":true/);
    assert.ok(readFileSync(e.log, "utf8").includes("npm ci --omit=dev"));
    assert.ok(existsSync(join(e.home, ".omp/agent/skills/testflight-upload")));
  });

  test("release channel without a stable tag falls back to main; main channel stays on main", () => {
    const e = setup(["v1.0.0-rc1"]);
    let r = install(e, ["--yes", "--no-proxy", "--agents", "omp"]);
    assert.equal(r.code, 0, r.err + r.out);
    assert.match(r.out, /Noch kein Release-Tag – verwende main/);
    assert.equal(execFileSync("git", ["-C", kitDir(e), "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).trim(), "main");

    r = install(e, ["--yes", "--no-proxy", "--agents", "omp", "--channel", "main"]);
    assert.equal(r.code, 0, r.err + r.out);
    assert.match(r.out, /Kanal main: \w+ work in progress/);
    assert.equal(JSON.parse(readFileSync(setupJson(e), "utf8")).channels.kit, "main");
  });

  test("an unreadable setup.json is kept, copied aside and not overwritten", () => {
    const e = setup(["v0.1.0"]);
    mkdirSync(dirname(setupJson(e)), { recursive: true });
    writeFileSync(setupJson(e), "{ broken");
    const r = install(e, ["--yes", "--no-proxy", "--agents", "omp"]);
    assert.equal(r.code, 0, r.err + r.out);
    assert.equal(readFileSync(setupJson(e), "utf8"), "{ broken");
    const copies = readdirSync(dirname(setupJson(e))).filter((f) => f.startsWith("setup.json.corrupt-"));
    assert.equal(copies.length, 1);
    assert.equal(readFileSync(join(dirname(setupJson(e)), copies[0]!), "utf8"), "{ broken");
    assert.match(r.err, /setup\.json ist unlesbar/);
  });

  test("help and errors follow MOONPOOL_LANG / LANG (default German)", () => {
    const e = setup([]);
    assert.match(install(e, ["--help"]).out, /^MoonPool-Installation:/);
    assert.match(install(e, ["--help"], { LANG: "en_US.UTF-8" }).out, /^MoonPool installation:/);
    const r = install(e, ["--bogus"], { MOONPOOL_LANG: "en" });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /Error: Unknown option: --bogus/);
  });

  test("--dry-run changes nothing", () => {
    const e = setup(["v0.1.0"]);
    const r = install(e, ["--dry-run", "--agents", "omp"]);
    assert.equal(r.code, 0, r.err + r.out);
    assert.match(r.out, /\[dry-run\] git clone/);
    assert.match(r.out, /\[dry-run\] .*setup-kit\.sh --agents omp --dry-run/);
    assert.equal(spawnSync("find", [e.home, "-mindepth", "1"], { encoding: "utf8" }).stdout, "");
  });

  test("a truncated download executes nothing (main runs on the last line)", () => {
    const e = setup([]);
    const text = readFileSync(SCRIPT, "utf8");
    for (const cut of [0.5, 0.9, 0.99]) {
      const r = spawnSync("bash", [], {
        input: text.slice(0, Math.floor(text.length * cut)),
        env: { HOME: e.home, PATH: `${e.bin}:/usr/bin:/bin`, MOONPOOL_KIT_REPO: e.origin },
        encoding: "utf8",
      });
      assert.doesNotMatch(r.stdout, /MoonPool-Installation/, `cut ${cut}`);
    }
    assert.equal(spawnSync("find", [e.home, "-mindepth", "1"], { encoding: "utf8" }).stdout, "");
  });

  test("installs the gateway app, keeping the previous version as .moonpool.bak; restores it when copying fails", { skip: !darwin && "macOS only (ditto)" }, () => {
    const e = setup(["v0.1.0"]);
    const appSrc = join(e.root, "build", "MoonPool Gateway.app");
    mkdirSync(join(appSrc, "Contents"), { recursive: true });
    writeFileSync(join(appSrc, "Contents", "marker"), "new");
    const zip = join(e.root, "gateway.zip");
    execFileSync("ditto", ["-c", "-k", "--keepParent", appSrc, zip]);
    const dest = join(e.home, "Applications", "MoonPool Gateway.app");
    mkdirSync(join(dest, "Contents"), { recursive: true });
    writeFileSync(join(dest, "Contents", "marker"), "old");

    let r = install(e, ["--yes", "--agents", "omp"], { MOONPOOL_PROXY_URL: `file://${zip}` });
    assert.equal(r.code, 0, r.err + r.out);
    assert.equal(readFileSync(join(dest, "Contents", "marker"), "utf8"), "new");
    assert.equal(readFileSync(join(`${dest}.moonpool.bak`, "Contents", "marker"), "utf8"), "old");
    const calls = readFileSync(e.log, "utf8");
    assert.match(calls, /osascript -e tell application "MoonPool Gateway" to quit/);
    assert.match(calls, /open .*MoonPool Gateway\.app/);

    // ditto fails for the copy (extracting still works) → the installed version comes back
    stub(e.bin, "ditto", `[ "$1" = -x ] && exec /usr/bin/ditto "$@"; exit 1`);
    r = install(e, ["--yes", "--agents", "omp"], { MOONPOOL_PROXY_URL: `file://${zip}` });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /Installation von MoonPool Gateway\.app fehlgeschlagen/);
    assert.equal(readFileSync(join(dest, "Contents", "marker"), "utf8"), "new");
    assert.equal(existsSync(`${dest}.moonpool.bak`), false);
  });
});
