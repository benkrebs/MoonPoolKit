#!/usr/bin/env bash
# Registers the kit's skills, agents and MCP servers with the chosen coding agents (and their herdr integration).
#
#   scripts/register-agents.sh [--agents omp,claude,codex,pi,gemini,opencode,hermes] [--uninstall]
#                              [--remote-mcp notion] [--dry-run]
#
# Without --agents: "agents" from ~/.config/moonpool/setup.json, otherwise every installed agent.
# Idempotent; entries with the same name are replaced (not those in ~/.config/moonpool/external-entries).
# --uninstall removes only what points into this kit
# (remote MCP servers only when named with --remote-mcp; herdr integrations stay).
# Failed registrations do not stop the others; they are listed at the end and the exit code is 1
# (also appended to $MOONPOOL_FAILURES_FILE when set).
#
#   Agent     Skills                  Agents               MCP servers
#   claude    ~/.claude/skills        ~/.claude/agents     claude mcp add --scope user
#   codex     ~/.agents/skills        –                    codex mcp add
#   omp       ~/.omp/agent/skills     ~/.omp/agent/agents  ~/.omp/agent/mcp.json
#   pi        ~/.agents/skills        –                    ~/.pi/agent/mcp.json
#   gemini    ~/.agents/skills        –                    gemini mcp add --scope user
#   opencode  ~/.agents/skills        –                    ~/.config/opencode/opencode.json(c) → mcp.servers
#   hermes    ~/.hermes/skills        –                    hermes config set mcp_servers.<name>
set -euo pipefail

KIT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=lib/common.sh
. "$KIT_ROOT/scripts/lib/common.sh"

usage() {
  sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
}

agents_arg=""
agents_given=0
uninstall=0
remote_mcp=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --agents) agents_arg="${2-}"; agents_given=1; shift 2 ;;
    --agents=*) agents_arg="${1#*=}"; agents_given=1; shift ;;
    --uninstall) uninstall=1; shift ;;
    --remote-mcp) remote_mcp="${2-}"; shift 2 ;;
    --remote-mcp=*) remote_mcp="${1#*=}"; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; die "$(t "Unbekannte Option: $1" "Unknown option: $1")" ;;
  esac
done

require_node
NODE="$(command -v node)"
if [[ "$agents_given" == 1 ]]; then
  agents="$(normalize_agents "$agents_arg")"
else
  agents="$(normalize_agents "$(default_agents)")"
fi
if [[ -z "$agents" ]]; then
  say "register: $(t "keine Agents gewählt oder installiert – nichts zu tun" "no agents selected or installed – nothing to do")"
  exit 0
fi

# kit.json entries ("name<TAB>path" lines), read once.
kit_skills="$(kit_query skills)"
kit_agents="$(kit_query agents)"
kit_mcp="$(kit_query mcp)"

# Remote MCP servers requested with --remote-mcp, validated against kit.json: "name<TAB>url" lines.
remote_rows=""
for name in $(split_list "$remote_mcp"); do
  url="$(kit_query remote | awk -F'\t' -v n="$name" '$1 == n { print $2 }')"
  [[ -n "$url" ]] || die "$(t "Unbekannter Remote-MCP-Server: $name (siehe kit.json → remote_mcp)" "Unknown remote MCP server: $name (see kit.json → remote_mcp)")"
  remote_rows="$remote_rows$name"$'\t'"$url"$'\n'
done

# ---- skills and agents (symlinks) ------------------------------------------------
skills_dir_for() {
  case "$1" in
    claude) printf '%s' "$HOME/.claude/skills" ;;
    omp) printf '%s' "$HOME/.omp/agent/skills" ;;
    hermes) printf '%s' "$HOME/.hermes/skills" ;;
    codex | pi | gemini | opencode) printf '%s' "$HOME/.agents/skills" ;;
  esac
}

agents_dir_for() {
  case "$1" in
    claude) printf '%s' "$HOME/.claude/agents" ;;
    omp) printf '%s' "$HOME/.omp/agent/agents" ;;
  esac
}

# link_set ROWS DIR: links (or unlinks) every "name<TAB>path" row into DIR.
link_set() {
  local rows="$1" dir="$2" name src
  while IFS=$'\t' read -r name src; do
    [[ -n "$name" ]] || continue
    if [[ "$uninstall" == 0 ]] && is_external "$name"; then
      say_external "$name"
      continue
    fi
    if [[ "$uninstall" == 1 ]]; then unlink_from "$src" "$dir/$name"; else link_into "$src" "$dir/$name"; fi
  done < <(printf '%s\n' "$rows")
}

# ---- MCP servers -------------------------------------------------------------------
# Failed registrations ("label" lines): reported at the end, exit 1 (setup-kit.sh turns them into ok:false).
failures=""
fail() {
  failures="$failures$1"$'\n'
  warn "$1 $(t fehlgeschlagen failed)"
}

# quiet CMD…: best effort (removing an entry that does not exist is fine).
quiet() {
  if [[ "$DRY_RUN" == 1 ]]; then
    say "[dry-run] $*"
  else
    "$@" >/dev/null 2>&1 || true
  fi
}

# checked LABEL CMD…: runs a command; a failure is collected and the other agents still run.
checked() {
  local label="$1"
  shift
  if [[ "$DRY_RUN" == 1 ]]; then
    say "[dry-run] $*"
  elif "$@" >/dev/null; then
    say "  ok      $label"
  else
    fail "$label ($*)"
  fi
}

opencode_config() {
  local dir="$HOME/.config/opencode"
  if [[ -f "$dir/opencode.jsonc" && ! -f "$dir/opencode.json" ]]; then
    printf '%s' "$dir/opencode.jsonc"
  else
    printf '%s' "$dir/opencode.json"
  fi
}

# json_mcp AGENT FILE KEYPREFIX NAME JSON|MATCH: sets the entry or (--uninstall) deletes it when it contains MATCH.
json_mcp() {
  local agent="$1" file="$2" prefix="$3" name="$4" arg="$5" rc=0
  if [[ "$uninstall" == 0 ]]; then
    json_config "$file" set "$prefix.$name" "$arg" || rc=$?
    if [[ $rc == 0 ]]; then say "  mcp     $agent: $name → $(tilde "$file")"; else fail "$(t "$agent: $name in $(tilde "$file") eintragen" "$agent: add $name to $(tilde "$file")")"; fi
  else
    json_config "$file" delete "$prefix.$name" "$arg" || rc=$?
    case $rc in
      0) say "  mcp     $agent: $name $(t "entfernt aus" "removed from") $(tilde "$file")" ;;
      3) say "  mcp     $agent: $name $(t "bleibt (zeigt nicht auf das Kit)" "kept (does not point to the kit)")" ;;
      *) fail "$agent: $name aus $(tilde "$file") entfernen" ;;
    esac
  fi
}

# cli_points_to_kit AGENT NAME MATCH: the agent's CLI shows server NAME with MATCH (entry path or URL).
cli_points_to_kit() {
  local agent="$1" name="$2" match="$3" out
  case "$agent" in
    claude) out="$(claude mcp get "$name" 2>/dev/null)" || return 1 ;;
    codex) out="$(codex mcp get "$name" 2>/dev/null)" || return 1 ;;
    hermes) out="$(hermes config get "mcp_servers.$name" 2>/dev/null </dev/null)" || return 1 ;;
    gemini) out="$(gemini mcp list 2>/dev/null | grep -F -- "$name")" || return 1 ;;
  esac
  case "$out" in *"$match"*) return 0 ;; *) return 1 ;; esac
}

# mcp_server AGENT NAME local ENTRY | AGENT NAME remote URL: registers (or removes) one MCP server.
mcp_server() {
  local agent="$1" name="$2" kind="$3" target="$4" json
  if [[ "$uninstall" == 0 ]] && is_external "$name"; then
    say_external "$agent: $name"
    return 0
  fi
  case "$agent" in
    claude | codex | gemini | hermes)
      if ! have "$agent"; then
        warn "$(t "$agent nicht im PATH – MCP-Server $name übersprungen" "$agent not in PATH – MCP server $name skipped")"
        return 0
      fi
      if [[ "$uninstall" == 1 ]]; then
        if [[ "$DRY_RUN" == 1 ]] || cli_points_to_kit "$agent" "$name" "$target"; then
          case "$agent" in
            claude) checked "claude: $name $(t entfernt removed)" claude mcp remove --scope user "$name" ;;
            codex) checked "codex: $name $(t entfernt removed)" codex mcp remove "$name" ;;
            gemini) checked "gemini: $name $(t entfernt removed)" gemini mcp remove --scope user "$name" ;;
            hermes) checked "hermes: $name $(t entfernt removed)" hermes config unset "mcp_servers.$name" ;;
          esac
        else
          say "  mcp     $agent: $name $(t "bleibt (fehlt oder zeigt nicht auf das Kit)" "kept (missing or not pointing to the kit)")"
        fi
        return 0
      fi
      ;;
  esac
  case "$agent:$kind" in
    claude:local) quiet claude mcp remove --scope user "$name"; checked "claude: $name" claude mcp add --scope user "$name" -- "$NODE" "$target" ;;
    claude:remote) quiet claude mcp remove --scope user "$name"; checked "claude: $name" claude mcp add --transport http --scope user "$name" "$target" ;;
    codex:local) quiet codex mcp remove "$name"; checked "codex: $name" codex mcp add "$name" -- "$NODE" "$target" ;;
    codex:remote) quiet codex mcp remove "$name"; checked "codex: $name" codex mcp add "$name" --url "$target" ;;
    gemini:local) quiet gemini mcp remove --scope user "$name"; checked "gemini: $name" gemini mcp add --scope user "$name" "$NODE" "$target" ;;
    gemini:remote) quiet gemini mcp remove --scope user "$name"; checked "gemini: $name" gemini mcp add --scope user --transport http "$name" "$target" ;;
    # Not `hermes mcp add`: it asks questions and exits 0 even when it saved nothing.
    hermes:local) checked "hermes: $name" hermes config set "mcp_servers.$name" "{\"command\":$(json_string "$NODE"),\"args\":[$(json_string "$target")]}" ;;
    hermes:remote) checked "hermes: $name" hermes config set "mcp_servers.$name" "{\"url\":$(json_string "$target")}" ;;
    *)
      if [[ "$uninstall" == 1 ]]; then
        json="$target"
      else
        case "$agent:$kind" in
          omp:local) json="{\"type\":\"stdio\",\"command\":$(json_string "$NODE"),\"args\":[$(json_string "$target")]}" ;;
          omp:remote) json="{\"type\":\"http\",\"url\":$(json_string "$target")}" ;;
          pi:local) json="{\"command\":$(json_string "$NODE"),\"args\":[$(json_string "$target")]}" ;;
          pi:remote) json="{\"url\":$(json_string "$target")}" ;;
          opencode:local) json="{\"type\":\"local\",\"command\":$(json_array "$NODE" "$target")}" ;;
          opencode:remote) json="{\"type\":\"remote\",\"url\":$(json_string "$target")}" ;;
        esac
      fi
      case "$agent" in
        omp) json_mcp omp "$HOME/.omp/agent/mcp.json" mcpServers "$name" "$json" ;;
        pi) json_mcp pi "$HOME/.pi/agent/mcp.json" mcpServers "$name" "$json" ;;
        opencode) json_mcp opencode "$(opencode_config)" mcp.servers "$name" "$json" ;;
      esac
      ;;
  esac
}

# ---- run ---------------------------------------------------------------------------
action="register"
[[ "$uninstall" == 0 ]] || action="uninstall"
say "$action: ${agents// /, }"

linked_skill_dirs=""
for agent in $agents; do
  say "$agent:"
  dir="$(skills_dir_for "$agent")"
  # Several agents share ~/.agents/skills: handle each directory once.
  if ! contains "$dir" "$linked_skill_dirs"; then
    link_set "$kit_skills" "$dir"
    linked_skill_dirs="$linked_skill_dirs $dir"
  else
    say "  skills  $(tilde "$dir") ($(t "bereits erledigt" "already done"))"
  fi
  dir="$(agents_dir_for "$agent")"
  [[ -z "$dir" ]] || link_set "$kit_agents" "$dir"

  while IFS=$'\t' read -r name entry; do
    [[ -n "$name" ]] || continue
    mcp_server "$agent" "$name" local "$entry"
  done < <(printf '%s\n' "$kit_mcp")
  while IFS=$'\t' read -r name url; do
    [[ -n "$name" ]] || continue
    mcp_server "$agent" "$name" remote "$url"
  done < <(printf '%s' "$remote_rows")
done

# ---- herdr integrations --------------------------------------------------------------
if [[ "$uninstall" == 0 ]]; then
  if have herdr; then
    # shellcheck disable=SC2086 # space separated list of validated ids
    while IFS=$'\t' read -r agent id; do
      if [[ -z "$id" ]]; then
        say "herdr: $(t "keine Integration für" "no integration for") $agent"
      else
        checked "herdr integration $id" herdr integration install "$id"
      fi
    done < <(catalog_herdr_integrations $agents)
  else
    say "herdr: $(t "nicht installiert – Integrationen übersprungen" "not installed – integrations skipped")"
  fi
fi
if [[ -n "$failures" ]]; then
  say "$action: $(t "mit Fehlern beendet" "finished with errors")"
  while IFS= read -r line; do
    [[ -z "$line" ]] || say "  $(t fehlgeschlagen failed): $line"
  done < <(printf '%s' "$failures")
  [[ -z "${MOONPOOL_FAILURES_FILE:-}" ]] || printf '%s' "$failures" >>"$MOONPOOL_FAILURES_FILE"
  exit 1
fi
say "$action: $(t fertig "done")"
