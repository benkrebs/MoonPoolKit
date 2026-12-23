// Tests for scripts/setup-kit.sh and scripts/register-agents.sh – no network: copy of the kit, temporary HOME,
// stub CLIs (npm, claude, codex, gemini, herdr) that record their calls. `mcp get`/`mcp list` print <bin>/<cli>.mcp
// (missing file → exit 1); STUB_FAIL lists ";"-separated shell patterns of calls that fail.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const SOURCE = join(dirname(fileURLToPath(import.meta.url)), "..");
const STUBS = ["npm", "claude", "codex", "gemini", "hermes", "herdr"];
const ALL = "claude,codex,omp,pi,gemini,opencode,hermes";

interface Env {
  kit: string;
  home: string;
  bin: string;
  log: string;
}

/** Copy of the kit (without node_modules/.git), an empty HOME and a PATH with only the stubs, node and the system. */
function setup(stubs: string[] = STUBS): Env {
  const root = mkdtempSync(join(tmpdir(), "moonpoolkit-scripts-"));
  const kit = join(root, "kit");
  const skip = new Set(["node_modules", ".git", "website", "relay", "web", "templates"]);
  cpSync(SOURCE, kit, { recursive: true, filter: (src) => !skip.has(basename(src)) });
  const home = join(root, "home");
  mkdirSync(home);
  const bin = join(root, "stubs");
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "node"));
  const log = join(root, "calls.log");
  writeFileSync(log, "");
  for (const name of stubs) {
    writeFileSync(
      join(bin, name),
      [
        "#!/bin/sh",
        `printf '%s\\n' "${name} $*" >> "${log}"`,
        `case "$*" in "mcp get"* | "mcp list"*) cat "${join(bin, `${name}.mcp`)}" 2>/dev/null || exit 1 ;; esac`,
        `call="${name} $*"; set -f; IFS=';'`,
        `for p in $STUB_FAIL; do case "$call" in $p) exit 1 ;; esac; done`,
        "exit 0",
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, name), 0o755);
  }
  return { kit, home, bin, log };
}

function run(e: Env, script: string, args: string[], extra: Record<string, string> = {}) {
  const r = spawnSync("bash", [join(e.kit, "scripts", script), ...args], {
    env: { HOME: e.home, PATH: `${e.bin}:/usr/bin:/bin`, ...extra },
    encoding: "utf8",
  });
  const lines = r.stdout.trimEnd().split("\n");
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, lines, last: lines.at(-1) ?? "" };
}

function result(last: string): Record<string, unknown> {
  assert.match(last, /^MOONPOOL_RESULT \{/);
  return JSON.parse(last.slice("MOONPOOL_RESULT ".length));
}

const calls = (e: Env) => readFileSync(e.log, "utf8").split("\n").filter(Boolean);
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const link = (p: string) => (lstatSync(p).isSymbolicLink() ? readlinkSync(p) : null);

describe("setup-kit.sh", () => {
  test("installs dependencies, links bins and registers skills, agents and MCP servers for every agent", () => {
    const e = setup();
    const r = run(e, "setup-kit.sh", ["--agents", ALL, "--remote-mcp", "notion", "--profile", "omp"]);
    assert.equal(r.code, 0, r.stderr + r.stdout);
    const res = result(r.last);
    assert.equal(res.ok, true);
    assert.equal(res.version, JSON.parse(readFileSync(join(SOURCE, "kit.json"), "utf8")).version);
    assert.equal(res.bin_dir, join(e.home, ".local/bin"));
    assert.deepEqual(res.bins, ["asc-feedback", "testflight-upload"]);
    assert.deepEqual(res.agents, ALL.split(","));
    assert.deepEqual(res.remote_mcp, ["notion"]);
    assert.equal(res.profile, "omp");
    assert.equal(res.dry_run, false);
    assert.equal((res.warnings as string[]).length, 1, "bin dir is not on PATH");

    const k = (p: string) => join(e.kit, p);
    const h = (p: string) => join(e.home, p);
    assert.equal(link(h(".local/bin/asc-feedback")), k("mcp-servers/asc-beta-feedback/src/cli.ts"));
    assert.equal(link(h(".local/bin/testflight-upload")), k("mcp-servers/testflight-upload/src/cli.ts"));
    for (const dir of [".claude/skills", ".agents/skills", ".omp/agent/skills", ".hermes/skills"]) {
      assert.equal(link(h(`${dir}/testflight-upload`)), k("skills/testflight-upload"));
      assert.equal(link(h(`${dir}/testflight-feedback-triage`)), k("skills/testflight-feedback-triage"));
    }
    for (const dir of [".claude/agents", ".omp/agent/agents"]) {
      assert.equal(link(h(`${dir}/testflight-uploader.md`)), k("agents/testflight-uploader.md"));
      assert.equal(link(h(`${dir}/beta-feedback-triager.md`)), k("agents/beta-feedback-triager.md"));
    }
    assert.equal(existsSync(h(".gemini/agents")), false, "Claude-format agents are not copied to Gemini");

    const node = join(e.bin, "node");
    const tfEntry = k("mcp-servers/testflight-upload/src/server.ts");
    const ascEntry = k("mcp-servers/asc-beta-feedback/src/server.ts");
    assert.deepEqual(json(h(".omp/agent/mcp.json")).mcpServers, {
      "asc-beta-feedback": { type: "stdio", command: node, args: [ascEntry] },
      "testflight-upload": { type: "stdio", command: node, args: [tfEntry] },
      notion: { type: "http", url: "https://mcp.notion.com/mcp" },
    });
    assert.deepEqual(json(h(".pi/agent/mcp.json")).mcpServers["testflight-upload"], { command: node, args: [tfEntry] });
    assert.deepEqual(json(h(".pi/agent/mcp.json")).mcpServers.notion, { url: "https://mcp.notion.com/mcp" });
    const oc = json(h(".config/opencode/opencode.json")).mcp.servers;
    assert.deepEqual(oc["asc-beta-feedback"], { type: "local", command: [node, ascEntry] });
    assert.deepEqual(oc.notion, { type: "remote", url: "https://mcp.notion.com/mcp" });

    const c = calls(e);
    assert.ok(c.includes("npm ci --omit=dev --no-audit --no-fund --loglevel=error"), c.join("\n"));
    assert.ok(c.includes("claude mcp remove --scope user testflight-upload"));
    assert.ok(c.includes(`claude mcp add --scope user testflight-upload -- ${node} ${tfEntry}`));
    assert.ok(c.includes("claude mcp add --transport http --scope user notion https://mcp.notion.com/mcp"));
    assert.ok(c.includes(`codex mcp add asc-beta-feedback -- ${node} ${ascEntry}`));
    assert.ok(c.includes("codex mcp add notion --url https://mcp.notion.com/mcp"));
    assert.ok(c.includes(`gemini mcp add --scope user testflight-upload ${node} ${tfEntry}`));
    assert.ok(c.includes("gemini mcp add --scope user --transport http notion https://mcp.notion.com/mcp"));
    assert.ok(c.includes(`hermes config set mcp_servers.testflight-upload {"command":"${node}","args":["${tfEntry}"]}`));
    assert.ok(c.includes('hermes config set mcp_servers.notion {"url":"https://mcp.notion.com/mcp"}'));
    const herdr = c.filter((l) => l.startsWith("herdr "));
    assert.deepEqual(herdr, ["claude", "codex", "omp", "pi", "opencode", "hermes"].map((id) => `herdr integration install ${id}`));

    for (const f of ["SYSTEM.md", "WATCHDOG.yml"]) {
      assert.equal(readFileSync(h(`.omp/agent/${f}`), "utf8"), readFileSync(k(`profiles/omp/${f}`), "utf8"));
    }
  });

  test("is idempotent: second run reinstalls nothing and keeps every file", () => {
    const e = setup();
    const args = ["--agents", "omp,opencode,pi", "--remote-mcp", "notion", "--profile", "omp"];
    assert.equal(run(e, "setup-kit.sh", args).code, 0);
    const files = [".omp/agent/mcp.json", ".pi/agent/mcp.json", ".config/opencode/opencode.json", ".omp/agent/SYSTEM.md"];
    const before = files.map((f) => readFileSync(join(e.home, f), "utf8"));
    writeFileSync(e.log, "");
    const r = run(e, "setup-kit.sh", args);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(result(r.last).ok, true);
    assert.match(r.stdout, /npm: Abhängigkeiten aktuell/);
    assert.deepEqual(calls(e).filter((l) => l.startsWith("npm")), []);
    assert.deepEqual(files.map((f) => readFileSync(join(e.home, f), "utf8")), before);
    assert.equal(existsSync(join(e.home, ".omp/agent/SYSTEM.md.moonpool.bak")), false);
    assert.doesNotMatch(r.stdout, /\blink\b|backup|copy /);
  });

  test("keeps foreign config entries, replaces same-name entries and backs up a differing profile file", () => {
    const e = setup();
    mkdirSync(join(e.home, ".omp/agent"), { recursive: true });
    writeFileSync(
      join(e.home, ".omp/agent/mcp.json"),
      JSON.stringify({ $schema: "x", mcpServers: { other: { command: "x" }, "testflight-upload": { command: "/old/node", args: ["/old/server.ts"] } } }),
    );
    writeFileSync(join(e.home, ".omp/agent/SYSTEM.md"), "my own rules\n");
    mkdirSync(join(e.home, ".claude/skills/testflight-upload"), { recursive: true });
    const r = run(e, "setup-kit.sh", ["--agents", "omp,claude", "--profile", "omp"]);
    assert.equal(r.code, 0, r.stderr);
    const cfg = json(join(e.home, ".omp/agent/mcp.json"));
    assert.equal(cfg.$schema, "x");
    assert.deepEqual(cfg.mcpServers.other, { command: "x" });
    assert.equal(cfg.mcpServers["testflight-upload"].args[0], join(e.kit, "mcp-servers/testflight-upload/src/server.ts"));
    assert.equal(cfg.mcpServers.notion, undefined, "remote MCP only with --remote-mcp");
    assert.equal(readFileSync(join(e.home, ".omp/agent/SYSTEM.md.moonpool.bak"), "utf8"), "my own rules\n");
    assert.ok(lstatSync(join(e.home, ".claude/skills/testflight-upload.moonpool.bak")).isDirectory());
    assert.equal(link(join(e.home, ".claude/skills/testflight-upload")), join(e.kit, "skills/testflight-upload"));
  });

  test("--dry-run changes nothing and runs no commands", () => {
    const e = setup();
    const r = run(e, "setup-kit.sh", ["--agents", ALL, "--remote-mcp", "notion", "--profile", "omp", "--dry-run"]);
    assert.equal(r.code, 0, r.stderr);
    const res = result(r.last);
    assert.equal(res.ok, true);
    assert.equal(res.dry_run, true);
    assert.match(r.stdout, /\[dry-run\] .*npm ci --omit=dev/);
    assert.match(r.stdout, /\[dry-run\] claude mcp add --scope user asc-beta-feedback/);
    assert.match(r.stdout, /\[dry-run\] set mcpServers\.notion in ~\/\.omp\/agent\/mcp\.json/);
    assert.match(r.stdout, /\[dry-run\] herdr integration install omp/);
    assert.deepEqual(calls(e), []);
    assert.equal(spawnSync("find", [e.home, "-mindepth", "1"], { encoding: "utf8" }).stdout, "");
    assert.equal(existsSync(join(e.kit, "node_modules")), false);
  });

  test("without --agents uses setup.json, then the installed agents; --no-register skips registration", () => {
    const e = setup();
    mkdirSync(join(e.home, ".config/moonpool"), { recursive: true });
    writeFileSync(join(e.home, ".config/moonpool/setup.json"), JSON.stringify({ agents: ["pi"] }));
    let r = run(e, "setup-kit.sh", []);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(result(r.last).agents, ["pi"]);
    assert.ok(existsSync(join(e.home, ".agents/skills/testflight-upload")));
    assert.equal(existsSync(join(e.home, ".claude")), false);

    const f = setup();
    r = run(f, "setup-kit.sh", ["--no-register"]);
    assert.equal(r.code, 0, r.stderr);
    const res = result(r.last);
    assert.deepEqual(res.agents, ["claude", "codex", "gemini", "hermes"], "stubs on PATH count as installed agents");
    assert.equal(res.registered, false);
    assert.equal(existsSync(join(f.home, ".claude")), false);
  });

  test("fails with a MOONPOOL_RESULT error line", () => {
    const e = setup();
    let r = run(e, "setup-kit.sh", ["--agents", "claude,vim"]);
    assert.notEqual(r.code, 0);
    assert.equal(result(r.last).ok, false);
    assert.match(r.stderr, /Unbekannter Agent: vim/);

    r = run(e, "setup-kit.sh", ["--profile", "zsh", "--no-register"]);
    assert.notEqual(r.code, 0);
    const res = result(r.last);
    assert.equal(res.phase, "profile");
    assert.match(String(res.error), /Unbekanntes Profil: zsh/);

    r = run(e, "setup-kit.sh", ["--frobnicate"]);
    assert.notEqual(r.code, 0);
    assert.match(String(result(r.last).error), /Unbekannte Option: --frobnicate/);
  });

  test("messages switch to English with MOONPOOL_LANG=en or an English LANG", () => {
    const e = setup();
    let r = run(e, "setup-kit.sh", ["--agents", "claude,vim"], { MOONPOOL_LANG: "en" });
    assert.match(r.stderr, /^Error: Unknown agent: vim/m);
    r = run(e, "setup-kit.sh", ["--frobnicate"], { LANG: "en_US.UTF-8" });
    assert.match(String(result(r.last).error), /^Unknown option: --frobnicate$/);
    r = run(e, "setup-kit.sh", ["--frobnicate"], { LANG: "en_US.UTF-8", MOONPOOL_LANG: "de" });
    assert.match(String(result(r.last).error), /^Unbekannte Option: --frobnicate$/, "MOONPOOL_LANG wins over LANG");
    r = run(e, "setup-kit.sh", ["--frobnicate"], { LANG: "fr_FR.UTF-8" });
    assert.match(String(result(r.last).error), /^Unbekannte Option/, "other languages fall back to German");
  });
});

describe("i18n.sh", () => {
  test("mp_detect_lang: MOONPOOL_LANG, then LC_ALL/LANG, default de", () => {
    // --norc: with a socket as stdin (Node's pipes) bash 3.2 reads ~/.bashrc, which may set LC_ALL.
    const detect = (env: Record<string, string>) =>
      spawnSync("bash", ["--norc", "-c", `. "${join(SOURCE, "scripts/lib/i18n.sh")}"; printf '%s|%s' "$MP_LANG" "$(t ja yes)"`], { env, encoding: "utf8" }).stdout;
    assert.equal(detect({}), "de|ja");
    assert.equal(detect({ MOONPOOL_LANG: "en" }), "en|yes");
    assert.equal(detect({ LANG: "en_GB.UTF-8" }), "en|yes");
    assert.equal(detect({ LANG: "de_DE.UTF-8", LC_ALL: "en_US.UTF-8" }), "en|yes");
    assert.equal(detect({ LANG: "en_US.UTF-8", MOONPOOL_LANG: "de" }), "de|ja");
    assert.equal(detect({ LANG: "C.UTF-8" }), "de|ja");
  });
});

describe("register-agents.sh", () => {
  test("--uninstall removes only the kit's entries", () => {
    const e = setup();
    assert.equal(run(e, "register-agents.sh", ["--agents", ALL, "--remote-mcp", "notion"]).code, 0);
    const omp = join(e.home, ".omp/agent/mcp.json");
    const cfg = json(omp);
    cfg.mcpServers.mine = { command: "x" };
    writeFileSync(omp, JSON.stringify(cfg));
    symlinkSync("/elsewhere", join(e.home, ".claude/skills/foreign"));
    const tf = join(e.kit, "mcp-servers/testflight-upload/src/server.ts");
    const asc = join(e.kit, "mcp-servers/asc-beta-feedback/src/server.ts");
    writeFileSync(join(e.bin, "claude.mcp"), `asc-beta-feedback:\n  Command: node\n  Args: ${asc} ${tf}\n`);
    writeFileSync(join(e.bin, "codex.mcp"), "testflight-upload\n  command: /usr/local/bin/other-server\n");
    writeFileSync(join(e.bin, "gemini.mcp"), `✓ testflight-upload: node ${tf} (stdio) - Connected\n`);
    writeFileSync(e.log, "");

    const r = run(e, "register-agents.sh", ["--agents", ALL, "--uninstall"]);
    assert.equal(r.code, 0, r.stderr);
    for (const p of [".claude/skills/testflight-upload", ".agents/skills/testflight-upload", ".omp/agent/agents/testflight-uploader.md"]) {
      assert.equal(existsSync(join(e.home, p)), false, p);
    }
    assert.equal(link(join(e.home, ".claude/skills/foreign")), "/elsewhere");
    assert.deepEqual(Object.keys(json(omp).mcpServers).sort(), ["mine", "notion"], "remote servers stay unless named");
    assert.deepEqual(Object.keys(json(join(e.home, ".config/opencode/opencode.json")).mcp.servers), ["notion"]);
    const c = calls(e);
    assert.ok(c.includes("claude mcp remove --scope user asc-beta-feedback"));
    assert.ok(c.includes("claude mcp remove --scope user testflight-upload"));
    assert.equal(c.some((l) => l.startsWith("codex mcp remove")), false, "codex entries point elsewhere");
    assert.match(r.stdout, /codex: testflight-upload bleibt/);
    assert.ok(c.includes("gemini mcp remove --scope user testflight-upload"));
    assert.equal(c.includes("gemini mcp remove --scope user asc-beta-feedback"), false);
    assert.equal(c.some((l) => / mcp add /.test(l)), false);
    assert.equal(c.some((l) => l.startsWith("herdr")), false, "herdr integrations stay installed");

    assert.equal(run(e, "register-agents.sh", ["--agents", "omp", "--uninstall", "--remote-mcp", "notion"]).code, 0);
    assert.deepEqual(Object.keys(json(omp).mcpServers), ["mine"]);
  });

  test("skips CLI-based MCP registration when the agent's CLI is missing and without herdr", () => {
    const e = setup(["npm"]);
    const r = run(e, "register-agents.sh", ["--agents", "claude,codex,gemini"]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /claude nicht im PATH – MCP-Server asc-beta-feedback übersprungen/);
    assert.match(r.stdout, /herdr: nicht installiert/);
    assert.ok(existsSync(join(e.home, ".claude/skills/testflight-upload")));
  });

  test("OpenCode JSONC: rewrites a file without comments, never one with comments (prints the snippet instead)", () => {
    const e = setup();
    const dir = join(e.home, ".config/opencode");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "opencode.jsonc");
    writeFileSync(file, '{\n  "model": "x // y",\n  "mcp": { "servers": {}, },\n}\n');
    let r = run(e, "register-agents.sh", ["--agents", "opencode"]);
    assert.equal(r.code, 0, r.stderr);
    const cfg = json(file);
    assert.equal(cfg.model, "x // y");
    assert.deepEqual(Object.keys(cfg.mcp.servers).sort(), ["asc-beta-feedback", "testflight-upload"]);
    assert.equal(existsSync(join(dir, "opencode.json")), false);

    const commented = '{\n  // my model\n  "model": "x",\n}\n';
    writeFileSync(file, commented);
    r = run(e, "register-agents.sh", ["--agents", "opencode"]);
    assert.equal(r.code, 1);
    assert.equal(readFileSync(file, "utf8"), commented);
    assert.equal(existsSync(join(dir, "opencode.json")), false);
    assert.match(r.stderr, /enthält Kommentare .*Bitte diesen Eintrag einfügen:\n\{\n  "mcp": \{\n    "servers": \{\n      "asc-beta-feedback"/);
    assert.match(r.stdout, /fehlgeschlagen: opencode: asc-beta-feedback in ~\/\.config\/opencode\/opencode\.jsonc eintragen/);
  });

  test("external-entries: listed names are neither linked, replaced nor registered; the rest is", () => {
    const e = setup();
    const h = (p: string) => join(e.home, p);
    const own = h("own-tools");
    mkdirSync(own);
    for (const dir of [".config/moonpool", ".local/bin", ".agents/skills", ".omp/agent/agents"]) mkdirSync(h(dir), { recursive: true });
    writeFileSync(h(".config/moonpool/external-entries"), "# mine\ntestflight-upload\ntestflight-uploader  # agent\n");
    const mine = [".local/bin/testflight-upload", ".agents/skills/testflight-upload", ".omp/agent/agents/testflight-uploader.md"];
    for (const p of mine) symlinkSync(own, h(p));
    const servers = { "testflight-upload": { command: "mine" } };
    writeFileSync(h(".omp/agent/mcp.json"), JSON.stringify({ mcpServers: servers }));

    const r = run(e, "setup-kit.sh", ["--agents", ALL]);
    assert.equal(r.code, 0, r.stderr + r.stdout);
    assert.deepEqual(result(r.last).bins, ["asc-feedback"]);
    for (const p of mine) assert.equal(link(h(p)), own, p);
    assert.equal(existsSync(h(".omp/agent/skills/testflight-upload")), false);
    assert.deepEqual(json(h(".omp/agent/mcp.json")).mcpServers["testflight-upload"], servers["testflight-upload"]);
    assert.equal(calls(e).some((c) => / mcp .*testflight-upload/.test(c)), false, calls(e).join("\n"));
    assert.ok(json(h(".omp/agent/mcp.json")).mcpServers["asc-beta-feedback"]);
    assert.equal(link(h(".agents/skills/testflight-feedback-triage")), join(e.kit, "skills/testflight-feedback-triage"));
  });

  test("backs up foreign symlinks before replacing them", () => {
    const e = setup();
    mkdirSync(join(e.home, ".claude/skills"), { recursive: true });
    symlinkSync("/old/kit/skills/testflight-upload", join(e.home, ".claude/skills/testflight-upload"));
    const r = run(e, "register-agents.sh", ["--agents", "claude"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(link(join(e.home, ".claude/skills/testflight-upload.moonpool.bak")), "/old/kit/skills/testflight-upload");
    assert.equal(link(join(e.home, ".claude/skills/testflight-upload")), join(e.kit, "skills/testflight-upload"));
  });

  test("failed registrations do not stop the others; setup-kit reports ok:false with the list", () => {
    const e = setup();
    const fail = { STUB_FAIL: "claude mcp add*testflight-upload*;herdr integration install codex" };
    let r = run(e, "register-agents.sh", ["--agents", "claude,codex"], fail);
    assert.equal(r.code, 1);
    assert.ok(calls(e).some((l) => l.startsWith("codex mcp add testflight-upload")), "later agents still run");
    assert.match(r.stdout, /fehlgeschlagen: claude: testflight-upload/);
    assert.match(r.stdout, /fehlgeschlagen: herdr integration codex/);

    r = run(e, "setup-kit.sh", ["--agents", "claude,codex"], fail);
    assert.equal(r.code, 1);
    const res = result(r.last);
    assert.equal(res.ok, false);
    assert.equal(res.phase, "register");
    assert.equal((res.failed as string[]).length, 2);
    assert.match(String(res.error), /^Registrierung fehlgeschlagen: claude: testflight-upload .*; herdr integration codex/);
  });
});
