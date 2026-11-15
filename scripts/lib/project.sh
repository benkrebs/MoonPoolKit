# shellcheck shell=bash
# shellcheck disable=SC2016 # single-quoted `node -e` programs are intentional
# Helpers for scripts/new-project.sh (sourced; Bash 3.2 compatible – macOS ships /bin/bash 3.2).

# shellcheck source=i18n.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/i18n.sh"
# Requires: git, node; optional: gh (GitHub), curl (Coolify).

NP_JSON=0
NP_RESULT_PRINTED=0
NP_FAILURE_EMITTED=0
NP_LAST_ERROR=""
RUN_OUT=""
RUN_ERR=""
NP_WARNINGS=()

np_log() { printf '==> %s\n' "$*"; }
np_info() { printf '    %s\n' "$*"; }

np_warn() {
  NP_WARNINGS+=("$*")
  printf '%s: %s\n' "$(t WARNUNG WARNING)" "$*" >&2
}

# Build a JSON object from typed key/value pairs (values via argv, never interpolated into code).
# Types: s:<string>  n:<string or null when empty>  b:<true|false>  a:<newline-separated strings>
np_json_object() {
  node -e '
    const args = process.argv.slice(1);
    const out = {};
    for (let i = 0; i + 1 < args.length; i += 2) {
      const key = args[i];
      const raw = args[i + 1];
      const type = raw.slice(0, 1);
      const value = raw.slice(2);
      if (type === "b") out[key] = value === "true";
      else if (type === "n") out[key] = value === "" ? null : value;
      else if (type === "a") out[key] = value === "" ? [] : value.split("\n");
      else out[key] = value;
    }
    process.stdout.write(JSON.stringify(out));
  ' "$@"
}

# Evaluate a constant JS expression over parsed JSON `d`; prints scalars as text, objects as JSON, nothing for null.
np_js() {
  local expr=$1
  NP_JSON_IN=$2 node -e "
    let d;
    try { d = JSON.parse(process.env.NP_JSON_IN || 'null'); } catch { process.exit(0); }
    const v = (${expr});
    if (v !== undefined && v !== null) process.stdout.write(typeof v === 'object' ? JSON.stringify(v) : String(v));
  "
}

np_warnings_lines() {
  local IFS=$'\n'
  [ "${#NP_WARNINGS[@]}" -gt 0 ] && printf '%s' "${NP_WARNINGS[*]}"
  return 0
}

np_emit_failure() {
  local msg=$1
  [ "$NP_FAILURE_EMITTED" = 0 ] || return 0
  NP_FAILURE_EMITTED=1
  printf '%s: %s\n' "$(t FEHLER ERROR)" "$msg" >&2
  if [ "$NP_JSON" = 1 ] && [ "$NP_RESULT_PRINTED" = 0 ]; then
    NP_RESULT_PRINTED=1
    local json
    if command -v node >/dev/null 2>&1; then
      json=$(np_json_object ok b:false error "s:$msg" warnings "a:$(np_warnings_lines)")
    else
      json="{\"ok\":false,\"error\":\"$(t "node fehlt" "node missing")\"}"
    fi
    printf 'MOONPOOL_RESULT %s\n' "$json"
  fi
}

np_fail() {
  # shellcheck disable=SC2034 # read by the EXIT trap in new-project.sh
  NP_LAST_ERROR=$1
  np_emit_failure "$1"
  exit 1
}

# Runs a command: stdout → RUN_OUT, last stderr lines (or stdout) → RUN_ERR on failure. Never prints.
try_run() {
  local errf status=0
  errf=$(mktemp)
  RUN_OUT=$("$@" 2>"$errf") || status=$?
  RUN_ERR=""
  if [ "$status" -ne 0 ]; then
    RUN_ERR=$(tail -n 3 "$errf" | tr '\n' ' ')
    [ -n "$RUN_ERR" ] || RUN_ERR=$(printf '%s' "$RUN_OUT" | tail -n 3 | tr '\n' ' ')
    [ -n "$RUN_ERR" ] || RUN_ERR="Exit $status"
  fi
  rm -f "$errf"
  return "$status"
}

run_or_fail() {
  local what=$1
  shift
  try_run "$@" || np_fail "$what $(t fehlgeschlagen failed): $RUN_ERR"
}

# ---- secrets.env (dotenv, parsed – never sourced) ---------------------------

NP_SECRET_KEYS=" TESTFLIGHT_TEAM_ID GITHUB_TOKEN COOLIFY_URL COOLIFY_TOKEN COOLIFY_SERVER_UUID COOLIFY_PROJECT_UUID COOLIFY_GITHUB_APP_UUID "

np_trim() {
  local s=$1
  s="${s#"${s%%[![:space:]]*}"}"
  s="${s%"${s##*[![:space:]]}"}"
  printf '%s' "$s"
}

# Value part of a dotenv line → plain value ('…' literal, "…" with \" \\ \n escapes, unquoted up to " #").
np_dotenv_value() {
  local v=$1 out="" i c n
  case $v in
    \'*)
      v=${v#\'}
      printf '%s' "${v%%\'*}"
      ;;
    \"*)
      i=1
      n=${#v}
      while [ "$i" -lt "$n" ]; do
        c=${v:i:1}
        # shellcheck disable=SC1003
        if [ "$c" = '\' ] && [ $((i + 1)) -lt "$n" ]; then
          i=$((i + 1))
          c=${v:i:1}
          case $c in
            n) out="$out"$'\n' ;;
            *) out="$out$c" ;;
          esac
        elif [ "$c" = '"' ]; then
          break
        else
          out="$out$c"
        fi
        i=$((i + 1))
      done
      printf '%s' "$out"
      ;;
    *)
      v=${v%%[[:space:]]#*}
      np_trim "$v"
      ;;
  esac
}

# Loads the known slots from secrets.env; existing environment variables win.
np_load_secrets() {
  local file=${MOONPOOL_SECRETS_FILE:-$HOME/.config/moonpool/secrets.env}
  [ -f "$file" ] || return 0
  [ -r "$file" ] || { np_warn "$(t "Secrets-Datei nicht lesbar" "Secrets file not readable"): $file"; return 0; }
  local line key val
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    line=$(np_trim "$line")
    case $line in '' | '#'*) continue ;; esac
    case $line in 'export '*) line=$(np_trim "${line#export }") ;; esac
    case $line in *=*) ;; *) continue ;; esac
    key=$(np_trim "${line%%=*}")
    case $NP_SECRET_KEYS in *" $key "*) ;; *) continue ;; esac
    [ -n "${!key+x}" ] && continue
    val=$(np_dotenv_value "$(np_trim "${line#*=}")")
    export "$key=$val"
  done <"$file"
}

# ---- validation ------------------------------------------------------------

np_valid_repo_name() {
  local n=$1
  [ "${#n}" -ge 1 ] && [ "${#n}" -le 100 ] || return 1
  printf '%s' "$n" | grep -Eq '^[A-Za-z0-9_][A-Za-z0-9._-]*$' || return 1
  case $(printf '%s' "$n" | tr '[:upper:]' '[:lower:]') in *.git) return 1 ;; esac
  return 0
}

np_valid_owner() { printf '%s' "$1" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9-]{0,38})$'; }
np_valid_bundle_id() { printf '%s' "$1" | grep -Eq '^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$'; }
np_valid_team_id() { printf '%s' "$1" | grep -Eq '^[A-Z0-9]{10}$'; }

# Swift reserved words (keywords usable neither as identifiers nor in `import`) and system modules the
# template imports or that would shadow SDK modules.
NP_SWIFT_RESERVED=" _ Any Self as associatedtype await borrowing break case catch class consuming continue default defer
 deinit do else enum extension fallthrough false fileprivate for func guard if import in init inout internal is let nil
 nonisolated open operator precedencegroup private protocol public repeat rethrows return self static struct subscript super
 switch throw throws true try typealias var where while Swift SwiftUI Foundation Testing XCTest UIKit Combine Observation "

# Swift module identifier derived from the repo name (my-app → my_app, 1app → _1app, class → App_class).
np_module_name() {
  local m
  m=$(printf '%s' "$1" | LC_ALL=C sed 's/[^A-Za-z0-9_]/_/g')
  case $m in [0-9]*) m="_$m" ;; esac
  case $NP_SWIFT_RESERVED in *[[:space:]]"$m"[[:space:]]*) m="App_$m" ;; esac
  printf '%s' "$m"
}

# npm package name (lowercase, no leading . or _).
np_package_name() {
  local p
  p=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | LC_ALL=C sed 's/^[._]*//')
  printf '%s' "${p:-app}"
}

np_default_bundle_id() {
  local owner name
  owner=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | LC_ALL=C sed 's/[^a-z0-9]//g')
  name=$(printf '%s' "$2" | tr '[:upper:]' '[:lower:]' | LC_ALL=C sed 's/[^a-z0-9]//g')
  printf 'com.%s.%s' "${owner:-example}" "${name:-app}"
}

np_expand_path() {
  # shellcheck disable=SC2088 # literal "~/" pattern, expanded manually
  case $1 in
    '~') printf '%s' "$HOME" ;;
    '~/'*) printf '%s/%s' "$HOME" "${1#\~/}" ;;
    /*) printf '%s' "$1" ;;
    *) printf '%s/%s' "$(pwd)" "$1" ;;
  esac
}

# 0 = missing, 1 = empty directory, 2 = exists (not usable)
np_dir_state() {
  if [ ! -e "$1" ] && [ ! -L "$1" ]; then
    echo 0
  elif [ -d "$1" ] && [ -z "$(ls -A "$1" 2>/dev/null)" ]; then
    echo 1
  else
    echo 2
  fi
}

# ---- templates -------------------------------------------------------------

# Copies template layers into a directory and replaces {{KEY}} placeholders in text files.
# Env: NP_LAYERS (newline-separated template dirs, applied in order), NP_DEST, NP_VAR_<KEY>=value.
# Naming rules: `_gitignore` → `.gitignore`; `<file>.append` is appended to `<file>` from an earlier layer;
# file `<name>@en` replaces `<name>` when MP_LANG=en (German is the plain file; `@<other lang>` entries are skipped).
NP_RENDER_JS='
const fs = require("node:fs");
const path = require("node:path");
const vars = {};
for (const [k, v] of Object.entries(process.env)) if (k.startsWith("NP_VAR_")) vars[k.slice(7)] = v;
const BINARY = new Set([".png", ".jpg", ".jpeg", ".gif", ".ico", ".webp", ".pdf", ".zip"]);
const render = (buf, file) => {
  if (BINARY.has(path.extname(file).toLowerCase()) || buf.includes(0)) return buf;
  const text = buf.toString("utf8").replace(/\{\{([A-Z_]+)\}\}/g, (m, key) => (key in vars ? vars[key] : m));
  return Buffer.from(text, "utf8");
};
const dest = process.env.NP_DEST;
const lang = process.env.MP_LANG === "en" ? "en" : "de";
const walk = (dir, rel = "") => {
  for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const src = path.join(dir, rel, entry.name);
    let name = entry.name;
    const variant = /@([a-z]{2})$/.exec(name);
    if (variant) {
      if (variant[1] !== lang) continue;
      name = name.slice(0, -variant[0].length);
    } else if (lang !== "de" && fs.existsSync(`${src}@${lang}`)) continue;
    name = name.replace(/^_gitignore/, ".gitignore");
    const append = name.endsWith(".append");
    if (append) name = name.slice(0, -".append".length);
    const target = path.join(dest, rel, name);
    if (entry.isDirectory()) {
      fs.mkdirSync(path.join(dest, rel, entry.name), { recursive: true });
      walk(dir, path.join(rel, entry.name));
      continue;
    }
    if (!entry.isFile()) continue;
    const content = render(fs.readFileSync(src), src);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (append) fs.appendFileSync(target, content);
    else fs.writeFileSync(target, content, { mode: fs.statSync(src).mode & 0o777 });
  }
};
for (const layer of process.env.NP_LAYERS.split("\n").filter(Boolean)) walk(layer);
'

np_render_templates() {
  node -e "$NP_RENDER_JS"
}

# Edits .asc-feedback.json in place. Args: file, mode (strip-repo | project <owner> <number>).
np_asc_edit() {
  NP_ASC_FILE=$1 NP_ASC_MODE=$2 NP_ASC_OWNER=${3-} NP_ASC_NUMBER=${4-} node -e '
    const fs = require("node:fs");
    const file = process.env.NP_ASC_FILE;
    const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
    cfg.github ??= {};
    cfg.github.project ??= {};
    if (process.env.NP_ASC_MODE === "strip-repo") {
      delete cfg.github.repo;
      delete cfg.github.project.owner;
    } else {
      cfg.github.project.owner = process.env.NP_ASC_OWNER;
      cfg.github.project.number = Number(process.env.NP_ASC_NUMBER);
    }
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");
  '
}

# ---- GitHub Projects v2 ----------------------------------------------------

# Status options of the board (name|color|description). Existing options with the same name keep their id.
if [ "$MP_LANG" = en ]; then
  NP_STATUS_OPTIONS='Backlog|GRAY|Not planned yet
Ready|BLUE|Ready to implement
In progress|YELLOW|Being worked on
In review|PURPLE|Waiting for review
Done|GREEN|Done'
else
  NP_STATUS_OPTIONS='Backlog|GRAY|Noch nicht eingeplant
Ready|BLUE|Bereit zur Umsetzung
In progress|YELLOW|In Arbeit
In review|PURPLE|Wartet auf Review
Done|GREEN|Erledigt'
fi

# stdin: `gh project field-list --format json` output → stdout: GraphQL request body for updateProjectV2Field.
np_status_mutation_body() {
  NP_STATUS_OPTIONS=$NP_STATUS_OPTIONS node -e '
    const input = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const field = (input.fields || []).find((f) => f.name === "Status" && Array.isArray(f.options));
    if (!field) { console.error(process.env.MP_LANG === "en" ? "Status field not found" : "Status-Feld nicht gefunden"); process.exit(3); }
    const existing = new Map(field.options.map((o) => [o.name.toLowerCase(), o.id]));
    const options = process.env.NP_STATUS_OPTIONS.split("\n").map((line) => {
      const [name, color, description] = line.split("|");
      const id = existing.get(name.toLowerCase());
      return { ...(id ? { id } : {}), name, color, description };
    });
    const query = `mutation($fieldId: ID!, $options: [ProjectV2SingleSelectFieldOptionInput!]) {
  updateProjectV2Field(input: {fieldId: $fieldId, singleSelectOptions: $options}) {
    projectV2Field { ... on ProjectV2SingleSelectField { id options { id name } } }
  }
}`;
    process.stdout.write(JSON.stringify({ query, variables: { fieldId: field.id, options } }));
  '
}

# ---- Coolify API v1 --------------------------------------------------------

NP_HTTP_CODE=""
NP_HTTP_BODY=""

# np_coolify METHOD PATH [JSON-BODY] → NP_HTTP_CODE / NP_HTTP_BODY. Token is passed via a header file (not argv).
np_coolify() {
  local method=$1 api_path=$2 body=${3-} out
  local -a extra=()
  [ -n "$body" ] && extra=(-H 'Content-Type: application/json' --data-binary @-)
  out=$(printf '%s' "$body" | curl -sS --max-time 30 -X "$method" -H "@$NP_COOLIFY_HEADER" \
    -H 'Accept: application/json' ${extra[@]+"${extra[@]}"} -w '\n%{http_code}' "$NP_COOLIFY_API$api_path") || return 1
  NP_HTTP_CODE=${out##*$'\n'}
  NP_HTTP_BODY=${out%$'\n'*}
}

np_coolify_ok() { case $NP_HTTP_CODE in 2??) return 0 ;; *) return 1 ;; esac; }

np_coolify_error() {
  local msg
  msg=$(np_js 'd && (d.message || d.error)' "$NP_HTTP_BODY" 2>/dev/null || true)
  printf 'HTTP %s%s' "$NP_HTTP_CODE" "${msg:+: $msg}"
}
