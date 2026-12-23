# shellcheck shell=bash disable=SC2016 # node -e programs are single-quoted on purpose
# Shared helpers for the MoonPoolKit scripts (sourced, Bash ≥ 3.2: no associative arrays, no mapfile).
# Output is line based: the MoonPool gateway streams every line into the job log.

KIT_ROOT="${KIT_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
# shellcheck source=i18n.sh
. "$KIT_ROOT/scripts/lib/i18n.sh"
DRY_RUN="${DRY_RUN:-0}"
MOONPOOL_CONFIG_DIR="${MOONPOOL_CONFIG_DIR:-$HOME/.config/moonpool}"
# Coding agents the kit can register its skills, agents and MCP servers with.
KNOWN_AGENTS="omp claude codex pi gemini opencode hermes"

say() { printf '%s\n' "$*"; }
warn() { printf '%s: %s\n' "$(t Warnung Warning)" "$*" >&2; }
# die MESSAGE: prints the error and exits 1; LAST_ERROR keeps the message for result lines (same shell only).
# shellcheck disable=SC2034 # read by the sourcing script's EXIT trap
LAST_ERROR=""
die() {
  # shellcheck disable=SC2034
  LAST_ERROR="$*"
  printf '%s: %s\n' "$(t Fehler Error)" "$*" >&2
  exit 1
}

# run CMD ARGS…: executes, or only prints the command with --dry-run.
run() {
  if [[ "$DRY_RUN" == 1 ]]; then
    say "[dry-run] $*"
  else
    "$@"
  fi
}

have() { command -v "$1" >/dev/null 2>&1; }

# Prints a path with $HOME shortened to ~ (log output only).
tilde() {
  case "$1" in
    "$HOME" | "$HOME"/*) printf '~%s' "${1#"$HOME"}" ;;
    *) printf '%s' "$1" ;;
  esac
}

# json_string VALUE → JSON string literal.
json_string() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/\\n}"
  s="${s//$'\r'/\\r}"
  s="${s//$'\t'/\\t}"
  printf '"%s"' "$s"
}

# json_array VALUE… → JSON array of strings.
json_array() {
  local out="" v
  for v in "$@"; do out="${out:+$out,}$(json_string "$v")"; done
  printf '[%s]' "$out"
}

# Comma/space separated list → one item per line (empty items dropped).
split_list() { printf '%s\n' "$1" | tr ',' ' ' | tr ' ' '\n' | sed '/^$/d'; }

# contains WORD LIST: LIST is space separated.
contains() {
  case " $2 " in *" $1 "*) return 0 ;; *) return 1 ;; esac
}

require_node() {
  have node || die "$(t "Node.js fehlt (benötigt ≥ 23.6) – über den MoonPool-Proxy oder https://nodejs.org installieren." "Node.js is missing (requires ≥ 23.6) – install it via the MoonPool proxy or https://nodejs.org.")"
  node -e '
    const [maj, min] = process.versions.node.split(".").map(Number);
    process.exit(maj > 23 || (maj === 23 && min >= 6) ? 0 : 1);
  ' || die "$(t "Node.js $(node --version) ist zu alt (benötigt ≥ 23.6)." "Node.js $(node --version) is too old (requires ≥ 23.6).")"
}

# kit_query WHAT: reads kit.json and prints tab separated lines.
#   bins     → name<TAB>absolute target
#   mcp      → name<TAB>absolute entry
#   skills   → name<TAB>absolute dir
#   agents   → name<TAB>absolute file
#   remote   → name<TAB>url
#   profile ID → absolute dir
#   version  → kit version
kit_query() {
  node -e '
    const path = require("node:path");
    const [root, what, arg] = process.argv.slice(1);
    const kit = JSON.parse(require("node:fs").readFileSync(path.join(root, "kit.json"), "utf8"));
    const abs = (...p) => path.join(root, ...p);
    const out = [];
    if (what === "bins") for (const p of kit.packages) for (const [n, t] of Object.entries(p.bins ?? {})) out.push([n, abs(p.path, t)]);
    else if (what === "mcp") for (const p of kit.packages) { if (p.mcp) out.push([p.mcp.name, abs(p.path, p.mcp.entry)]); }
    else if (what === "skills") for (const s of kit.skills) out.push([path.basename(s), abs(s)]);
    else if (what === "agents") for (const a of kit.agents) out.push([path.basename(a), abs(a)]);
    else if (what === "remote") for (const r of kit.remote_mcp ?? []) out.push([r.name, r.url]);
    else if (what === "profile") { const p = (kit.profiles ?? []).find((x) => x.id === arg); if (!p) process.exit(3); out.push([abs(p.path)]); }
    else if (what === "version") out.push([kit.version]);
    else process.exit(2);
    for (const row of out) console.log(row.join("\t"));
  ' "$KIT_ROOT" "$@"
}

# catalog_herdr_integrations AGENT…: "agent<TAB>id" for `herdr integration install` (id empty if herdr has none).
catalog_herdr_integrations() {
  node -e '
    const [file, ...ids] = process.argv.slice(1);
    const tools = JSON.parse(require("node:fs").readFileSync(file, "utf8")).tools;
    for (const id of ids) console.log(`${id}\t${tools.find((x) => x.id === id)?.herdr_integration ?? ""}`);
  ' "$KIT_ROOT/catalog/tools.json" "$@"
}

# Agents to use when --agents is not given: setup.json → "agents", otherwise the installed ones.
default_agents() {
  local setup="$MOONPOOL_CONFIG_DIR/setup.json" list="" a
  if [[ -f "$setup" ]]; then
    list="$(node -e '
      try {
        const s = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
        if (Array.isArray(s.agents)) console.log(s.agents.join(" "));
      } catch {}
    ' "$setup")"
  fi
  if [[ -z "$list" ]]; then
    for a in $KNOWN_AGENTS; do
      if have "$a"; then list="${list:+$list }$a"; fi
    done
  fi
  printf '%s' "$list"
}

# normalize_agents LIST → validated, space separated list (dies on unknown ids).
normalize_agents() {
  local out="" a
  for a in $(split_list "$1"); do
    contains "$a" "$KNOWN_AGENTS" || die "$(t "Unbekannter Agent: $a (bekannt: $KNOWN_AGENTS)" "Unknown agent: $a (known: $KNOWN_AGENTS)")"
    contains "$a" "$out" || out="${out:+$out }$a"
  done
  printf '%s' "$out"
}

# Names (one per line, "#" comments) that something else manages, e.g. your own tools repository: skills, agents
# (with or without .md), MCP servers and bins listed here are never linked, replaced or registered by the kit.
EXTERNAL_FILE="$MOONPOOL_CONFIG_DIR/external-entries"
is_external() {
  [[ -f "$EXTERNAL_FILE" ]] || return 1
  sed -e 's/#.*//' -e 's/[[:space:]]//g' -e 's/\.md$//' "$EXTERNAL_FILE" | grep -Fxq -- "${1%.md}"
}

# say_external NAME
say_external() { say "  extern  $1 ($(t "extern verwaltet – übersprungen" "managed externally – skipped"))"; }

# backup_path PATH: moves PATH (file, dir or symlink) aside to PATH.moonpool.bak (older backups get a timestamp).
backup_path() {
  local path="$1" bak="$1.moonpool.bak"
  if [[ -e "$bak" || -L "$bak" ]]; then bak="$bak.$(date +%Y%m%d%H%M%S)"; fi
  run mv "$path" "$bak"
  say "  backup  $(tilde "$bak")"
}

# link_into SRC DEST: idempotent symlink; anything else at DEST (file, dir, other symlink) is backed up first.
link_into() {
  local src="$1" dest="$2"
  if [[ -L "$dest" && "$(readlink "$dest")" == "$src" ]]; then
    say "  ok      $(tilde "$dest")"
    return 0
  fi
  if [[ -e "$dest" || -L "$dest" ]]; then backup_path "$dest"; fi
  run mkdir -p "$(dirname "$dest")"
  run ln -s "$src" "$dest"
  say "  link    $(tilde "$dest") → $(tilde "$src")"
}

# unlink_from SRC DEST: removes DEST only if it is our symlink to SRC.
unlink_from() {
  local src="$1" dest="$2"
  if [[ -L "$dest" && "$(readlink "$dest")" == "$src" ]]; then
    run rm "$dest"
    say "  removed $(tilde "$dest")"
  fi
}

# install_file SRC DEST: copies unless identical; a differing DEST is kept as DEST.moonpool.bak.
install_file() {
  local src="$1" dest="$2"
  if [[ -f "$dest" ]] && cmp -s "$src" "$dest"; then
    say "  ok      $(tilde "$dest")"
    return 0
  fi
  if [[ -e "$dest" ]]; then
    run cp -p "$dest" "$dest.moonpool.bak"
    say "  backup  $(tilde "$dest").moonpool.bak"
  fi
  run mkdir -p "$(dirname "$dest")"
  run cp "$src" "$dest"
  say "  copy    $(tilde "$dest")"
}

# json_config FILE set KEYPATH JSON | FILE delete KEYPATH [MATCH]: edits a JSON/JSONC config file
# (KEYPATH dot separated, e.g. mcp.servers.foo). Keeps all other content, writes only on change (atomically).
# delete with MATCH removes the entry only if its JSON contains MATCH (e.g. a path inside the kit).
# Exit codes: 0 done/unchanged, 1 unreadable, 3 entry kept (MATCH not found), 4 file has comments → snippet printed,
# nothing written (rewriting would drop the comments).
json_config() {
  local file="$1" op="$2" key="$3" value="${4-}"
  if [[ "$DRY_RUN" == 1 ]]; then
    say "[dry-run] $op $key in $(tilde "$file")"
    return 0
  fi
  node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const [file, op, key, value] = process.argv.slice(1);
    const en = process.env.MP_LANG === "en";
    // JSONC → JSON: drops comments and trailing commas outside of strings.
    function stripJsonc(text) {
      let out = "", comments = false;
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === "\"") {
          let j = i + 1;
          while (j < text.length && text[j] !== "\"") j += text[j] === "\\" ? 2 : 1;
          out += text.slice(i, j + 1);
          i = j;
        } else if (c === "/" && text[i + 1] === "/") {
          comments = true;
          while (i < text.length && text[i] !== "\n") i++;
          out += "\n";
        } else if (c === "/" && text[i + 1] === "*") {
          comments = true;
          const end = text.indexOf("*/", i + 2);
          i = end < 0 ? text.length : end + 1;
        } else if (c === ",") {
          const rest = text.slice(i + 1).replace(/^(\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/, "");
          if (rest[0] !== "}" && rest[0] !== "]") out += c;
        } else out += c;
      }
      return { json: out, comments };
    }
    let text = "";
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      if (op === "delete") process.exit(0);
    }
    const { json, comments } = stripJsonc(text);
    let cfg;
    try {
      cfg = json.trim() ? JSON.parse(json) : {};
    } catch (e) {
      console.error(en ? `${file}: invalid JSON (${e.message}) – please check manually` : `${file}: kein gültiges JSON (${e.message}) – bitte manuell prüfen`);
      process.exit(1);
    }
    const keys = key.split(".");
    const last = keys.pop();
    let node = cfg;
    for (const k of keys) {
      if (typeof node[k] !== "object" || node[k] === null) {
        if (op === "delete") process.exit(0);
        node[k] = {};
      }
      node = node[k];
    }
    if (op === "set") node[last] = JSON.parse(value);
    else {
      if (!(last in node)) process.exit(0);
      if (value && !JSON.stringify(node[last]).includes(value)) process.exit(3);
      delete node[last];
    }
    const out = JSON.stringify(cfg, null, 2) + "\n";
    if (out === text) process.exit(0);
    if (comments) {
      const snippet = keys.reduceRight((inner, k) => ({ [k]: inner }), { [last]: op === "set" ? JSON.parse(value) : undefined });
      const head = en ? `${file} contains comments and is not changed automatically.` : `${file} enthält Kommentare und wird nicht automatisch geändert.`;
      console.error(op === "set"
        ? `${head} ${en ? "Please add this entry:" : "Bitte diesen Eintrag einfügen:"}\n${JSON.stringify(snippet, null, 2)}`
        : `${head} ${en ? `Please remove the entry ${key}.` : `Bitte den Eintrag ${key} entfernen.`}`);
      process.exit(4);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.moonpool.tmp`;
    fs.writeFileSync(tmp, out, { mode: fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : 0o644 });
    fs.renameSync(tmp, file);
  ' "$file" "$op" "$key" "$value"
}
