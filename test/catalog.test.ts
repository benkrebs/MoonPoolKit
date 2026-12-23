// Validates catalog/tools.json against catalog/schema.json (small JSON Schema 2020-12 subset, no dependencies),
// the catalog's cross-field rules, and kit.json against the files in the repository.
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// Repository files; their shape is checked by the tests below (schema validation, explicit assertions).
const readJson = <T>(rel: string): T => JSON.parse(readFileSync(join(ROOT, rel), "utf8")) as T;

interface Schema {
  $schema?: string;
  $ref?: string;
  anyOf?: Schema[];
  const?: unknown;
  enum?: unknown[];
  type?: string | string[];
  minLength?: number;
  pattern?: string;
  minItems?: number;
  uniqueItems?: boolean;
  items?: Schema;
  required?: string[];
  properties?: Record<string, Schema>;
  additionalProperties?: boolean | Schema;
  propertyNames?: Schema;
}

interface Text {
  de: string;
  en: string;
}
interface InstallStep {
  method: string;
  command: string;
  requires?: string[];
  platforms?: string[];
  terminal?: boolean;
}
interface Tool {
  id: string;
  category: string;
  required: boolean;
  default: boolean;
  group: string | null;
  platforms: string[];
  bins: string[];
  apps: string[];
  github: string | null;
  license: { spdx: string; url: string };
  version: { args: string[]; regex: string } | null;
  latest: { source: string; package?: string; cask?: string } | null;
  install: InstallStep[];
  update: Record<string, string>;
  update_terminal?: string[];
  herdr_integration: string | null;
  restart: string | null;
  note: Text | null;
}
interface Catalog {
  groups: { id: string; select: string }[];
  tools: Tool[];
}
interface KitPackage {
  id: string;
  path: string;
  bins: Record<string, string>;
  mcp: { name: string; entry: string };
}
interface Kit {
  schema: number;
  name: string;
  version: string;
  packages: KitPackage[];
  skills: string[];
  agents: string[];
  remote_mcp: { name: string; url: string }[];
  profiles: { id: string; path: string }[];
  scripts: Record<string, string>;
}

function resolveRef(root: Schema, ref: string): Schema {
  let node: unknown = root;
  for (const key of ref.replace(/^#\//, "").split("/")) {
    node = node && typeof node === "object" ? (node as Record<string, unknown>)[key] : undefined;
  }
  assert.ok(node && typeof node === "object", `unresolved $ref ${ref}`);
  return node as Schema;
}

/** Validates `value` against the keywords used by catalog/schema.json; returns error messages with JSON pointers. */
function validate(value: unknown, schema: Schema, root: Schema, path = ""): string[] {
  if (schema.$ref) return validate(value, resolveRef(root, schema.$ref), root, path);
  const at = path || "/";
  if (schema.anyOf) {
    const ok = schema.anyOf.some((s) => validate(value, s, root, path).length === 0);
    return ok ? [] : [`${at}: matches none of anyOf`];
  }
  const errors: string[] = [];
  if ("const" in schema && value !== schema.const) errors.push(`${at}: must be ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${at}: ${JSON.stringify(value)} not in ${JSON.stringify(schema.enum)}`);
  if (schema.type) {
    const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
    const types = [schema.type].flat();
    if (!types.includes(actual) && !(types.includes("integer") && Number.isInteger(value))) {
      return [...errors, `${at}: expected ${types.join("|")}, got ${actual}`];
    }
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${at}: shorter than ${schema.minLength}`);
    if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) errors.push(`${at}: ${JSON.stringify(value)} does not match ${schema.pattern}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${at}: fewer than ${schema.minItems} items`);
    if (schema.uniqueItems && new Set(value.map((v) => JSON.stringify(v))).size !== value.length) errors.push(`${at}: duplicate items`);
    const items = schema.items;
    if (items) value.forEach((v, i) => errors.push(...validate(v, items, root, `${path}/${i}`)));
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    for (const key of schema.required ?? []) if (!(key in obj)) errors.push(`${at}: missing ${key}`);
    for (const [key, v] of Object.entries(obj)) {
      if (schema.propertyNames) errors.push(...validate(key, schema.propertyNames, root, `${path}/${key}`).map((e) => `${e} (property name)`));
      const prop = schema.properties?.[key];
      if (prop) errors.push(...validate(v, prop, root, `${path}/${key}`));
      else if (schema.additionalProperties === false) errors.push(`${at}: unexpected property ${key}`);
      else if (typeof schema.additionalProperties === "object") errors.push(...validate(v, schema.additionalProperties, root, `${path}/${key}`));
    }
  }
  return errors;
}

const schema = readJson<Schema>("catalog/schema.json");
const catalog = readJson<Catalog>("catalog/tools.json");
const tools = catalog.tools;
function byId(id: string): Tool {
  const t = tools.find((x) => x.id === id);
  assert.ok(t, `missing tool ${id}`);
  return t;
}

test("schema.json is a JSON Schema 2020-12 document", () => {
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.properties?.schema?.const, 1);
});

test("the validator rejects broken catalogs", () => {
  const broken = structuredClone(catalog) as unknown as { tools: Record<string, unknown>[] };
  const [t0, t1, t2, t3] = broken.tools;
  assert.ok(t0 && t1 && t2 && t3);
  t0.category = 42;
  const bad = (t0.install as InstallStep[]).push({ method: "apt", command: "" }) - 1;
  delete t1.license;
  t2.latest = { source: "npm" };
  t3.update = { pip: "x" };
  const errors = validate(broken, schema, schema);
  for (const needle of ["/tools/0/category", `/tools/0/install/${bad}/method`, `/tools/0/install/${bad}/command`, "/tools/1: missing license", "/tools/2/latest", "/tools/3/update/pip"]) {
    assert.ok(errors.some((e) => e.includes(needle)), `${needle} not reported in:\n${errors.join("\n")}`);
  }
});

test("tools.json matches catalog/schema.json", () => {
  assert.deepEqual(validate(catalog, schema, schema), []);
});

test("cross-field rules: unique ids, groups, defaults, install/update consistency, regexes", () => {
  const ids = tools.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length, "duplicate tool ids");
  const groups = new Set(catalog.groups.map((g) => g.id));
  for (const t of tools) {
    if (t.group !== null) assert.ok(groups.has(t.group), `${t.id}: unknown group ${t.group}`);
    if (t.required) assert.equal(t.default, true, `${t.id}: required tools are selected by default`);
    if (t.required) assert.equal(t.group, null, `${t.id}: required tools are not part of a choice`);
    assert.ok(t.bins.length + t.apps.length > 0, `${t.id}: needs bins or apps for detection`);
    const version = t.version;
    if (version) {
      assert.ok(t.bins.length > 0, `${t.id}: version needs a binary`);
      assert.doesNotThrow(() => new RegExp(version.regex), `${t.id}: invalid regex`);
    }
    for (const step of t.install) {
      for (const p of step.platforms ?? []) assert.ok(t.platforms.includes(p), `${t.id}: install platform ${p} not supported by the tool`);
      if (step.method === "npm") assert.match(step.command, /^npm install -g /, `${t.id}: npm step`);
      if (step.method === "brew") assert.match(step.command, /^brew install (?!--cask)/, `${t.id}: brew step`);
      if (step.method === "cask") assert.match(step.command, /^brew install --cask /, `${t.id}: cask step`);
      if (["npm", "brew", "cask"].includes(step.method)) {
        assert.ok(step.requires?.includes(step.method === "npm" ? "npm" : "brew"), `${t.id}: ${step.method} step must declare requires`);
      }
    }
    for (const m of t.update_terminal ?? []) assert.ok(m in t.update, `${t.id}: update_terminal ${m} has no update command`);
    const pkg = t.latest?.source === "npm" ? t.latest.package : undefined;
    if (pkg) {
      assert.ok(t.install.some((s) => s.method === "npm" && s.command.includes(pkg)) || t.update.npm?.includes(pkg), `${t.id}: npm package differs`);
    }
    const cask = t.latest?.source === "brew-cask" ? t.latest.cask : undefined;
    if (cask && t.install.some((s) => s.method === "cask")) {
      assert.ok(t.install.some((s) => s.command.endsWith(` ${cask}`)), `${t.id}: cask name differs`);
    }
    if (t.license.spdx !== "proprietary" && t.github) {
      assert.ok(t.license.url.startsWith(`https://github.com/${t.github}/blob/`), `${t.id}: license URL should point into ${t.github}`);
    }
  }
  for (const g of catalog.groups) {
    const defaults = tools.filter((t) => t.group === g.id && t.default);
    if (g.select === "one") assert.ok(defaults.length <= 1, `${g.id}: at most one default`);
  }
});

test("minimum tool set of the contract", () => {
  const expected: Record<string, string> = {
    herdr: "core", node: "core", git: "core", brew: "core", tailscale: "core", gh: "core", "xcode-clt": "core",
    omp: "agent", pi: "agent", claude: "agent", codex: "agent", gemini: "agent", opencode: "agent", hermes: "agent",
    ghostty: "terminal", "docker-desktop": "container", orbstack: "container", colima: "container",
    xcodegen: "dev", coolify: "dev",
  };
  for (const [id, category] of Object.entries(expected)) assert.equal(byId(id)?.category, category, id);
  for (const t of tools.filter((x) => x.category === "agent")) assert.equal(t.group, "agents", t.id);
  for (const t of tools.filter((x) => x.category === "container")) assert.equal(t.group, "container", t.id);
  assert.equal(byId("herdr").required, true);
  assert.equal(byId("herdr").restart, "herdr");
  assert.equal(byId("ghostty").required, false);
  assert.equal(byId("coolify").required, false);
});

test("commands needing sudo or a TTY are marked to run in a Terminal window", () => {
  // pkg installer (Tailscale), links into the root-owned /usr/local/bin (Docker Desktop), GUI installer (CLT).
  for (const id of ["tailscale", "docker-desktop"]) {
    assert.ok(byId(id).install.filter((s) => s.method === "cask").every((s) => s.terminal === true), `${id}: cask install`);
    assert.deepEqual(byId(id).update_terminal, ["cask"], `${id}: cask update`);
  }
  assert.equal(byId("xcode-clt").install[0]?.terminal, true);
  // Coolify's script installs to /usr/local/bin with sudo unless --user.
  assert.ok(byId("coolify").install.filter((s) => s.method === "script").every((s) => s.command.endsWith("| bash -s -- --user")));
});

test("herdr integrations match `herdr integration install` targets", () => {
  const herdrTargets = ["pi", "omp", "claude", "codex", "opencode", "hermes"];
  for (const t of tools) {
    if (t.category === "agent") assert.equal(t.herdr_integration, herdrTargets.includes(t.id) ? t.id : null, t.id);
    else assert.equal(t.herdr_integration, null, t.id);
  }
});

test("license review: proprietary tools are never preselected and carry terms notes", () => {
  for (const t of tools.filter((x) => x.license.spdx === "proprietary")) {
    assert.ok(t.note?.de && t.note?.en, `${t.id}: proprietary tools need a note`);
    if (t.category === "container") assert.equal(t.default, false, `${t.id}: must not be a default`);
  }
  assert.equal(byId("colima").default, true, "free container runtime is the group default");
  assert.match(byId("docker-desktop").note?.de ?? "", /250 Beschäftigten UND weniger als 10 Mio\. USD/);
  assert.match(byId("orbstack").note?.en ?? "", /after 30 days/);
  for (const id of ["claude", "codex", "gemini", "omp", "pi", "opencode", "hermes"]) {
    assert.match(byId(id).note?.de ?? "", /Bedingungen .*Anmeldung und Abrechnung/, id);
  }
  for (const id of ["omp", "pi", "opencode", "hermes"]) assert.match(byId(id).note?.de ?? "", /nicht mit einem Claude-Abo/, id);
  assert.deepEqual(byId("claude").install.map((s) => s.method), ["script", "cask"]);
  assert.deepEqual(byId("xcode-clt").install, [{ method: "script", command: "xcode-select --install", platforms: ["darwin"], terminal: true }]);
});

test("kit.json matches the repository", () => {
  const kit = readJson<Kit>("kit.json");
  assert.equal(kit.schema, 1);
  assert.equal(kit.name, "MoonPoolKit");
  assert.equal(kit.version, readJson<{ version: string }>("package.json").version);
  for (const p of kit.packages) {
    const pkg = readJson<{ name: string; license: string; bin: Record<string, string> }>(join(p.path, "package.json"));
    assert.equal(pkg.name, p.id);
    assert.equal(pkg.license, "MIT", `${p.id}: license`);
    for (const [bin, rel] of Object.entries(p.bins)) {
      const file = join(ROOT, p.path, rel);
      assert.ok(existsSync(file), `${bin}: ${file}`);
      assert.ok(statSync(file).mode & 0o111, `${bin}: executable bit`);
      assert.match(readFileSync(file, "utf8"), /^#!\/usr\/bin\/env node\n/, `${bin}: shebang`);
      assert.equal(pkg.bin[bin], rel, `${bin}: package.json bin`);
    }
    assert.ok(existsSync(join(ROOT, p.path, p.mcp.entry)), `${p.id}: MCP entry`);
  }
  for (const s of kit.skills) {
    const md = readFileSync(join(ROOT, s, "SKILL.md"), "utf8");
    assert.match(md, new RegExp(`^---\\nname: ${s.split("/").pop()}\\ndescription: .+`), `${s}: frontmatter`);
  }
  for (const a of kit.agents) {
    const md = readFileSync(join(ROOT, a), "utf8");
    assert.match(md, new RegExp(`^---\\nname: ${a.split("/").pop()!.replace(/\.md$/, "")}\\ndescription: .+`), `${a}: frontmatter`);
  }
  for (const r of kit.remote_mcp) assert.match(r.url, /^https:\/\//);
  for (const p of kit.profiles) assert.ok(statSync(join(ROOT, p.path)).isDirectory(), p.path);
  for (const f of ["SYSTEM.md", "WATCHDOG.yml"]) assert.ok(existsSync(join(ROOT, "profiles/omp", f)), f);
  assert.deepEqual(Object.keys(kit.scripts).sort(), ["install", "new_project", "register", "setup"]);
  for (const [name, rel] of Object.entries(kit.scripts)) {
    if (name === "new_project" && !existsSync(join(ROOT, rel))) continue; // provided by the project-template part of the kit
    assert.ok(statSync(join(ROOT, rel)).mode & 0o111, `${rel}: executable`);
  }
});

test("no personal data in the kit's own files", () => {
  const files = [
    "kit.json", "catalog/tools.json", "package.json", "README.md", "SECURITY.md", "CONTRIBUTING.md", "CHANGELOG.md",
    "profiles/omp/SYSTEM.md", "profiles/omp/WATCHDOG.yml", "skills/testflight-upload/SKILL.md",
    "skills/testflight-feedback-triage/SKILL.md", "agents/testflight-uploader.md", "agents/beta-feedback-triager.md",
    "mcp-servers/testflight-upload/examples/env.example", "mcp-servers/asc-beta-feedback/examples/env.example",
    "scripts/install.sh", "scripts/setup-kit.sh", "scripts/register-agents.sh", "scripts/lib/common.sh",
  ];
  for (const f of files) {
    const text = readFileSync(join(ROOT, f), "utf8")
      .replaceAll("github.com/benkrebs/MoonPoolKit", "")
      .replaceAll("raw.githubusercontent.com/benkrebs/MoonPoolKit", "")
      .replace(/[a-z.]*moonpool\.appriff\.de/g, "");
    assert.doesNotMatch(text, /benkrebs|appriff|\/Users\/|MWQN|2XSTG|[\w.+-]+@(?!example\.com)[\w-]+\.[a-z]{2,}/i, f);
  }
});

test("kit.json, package.json and MoonPool Web share one version", () => {
  const version = readJson<{ version: string }>("kit.json").version;
  for (const file of ["package.json", "web/package.json"]) assert.equal(readJson<{ version: string }>(file).version, version, file);
});
