#!/usr/bin/env bash
# Installs the MoonPoolKit tools from this checkout: npm dependencies, CLI links and agent registration.
#
#   scripts/setup-kit.sh [--agents omp,claude,codex,pi,gemini,opencode,hermes] [--bin-dir DIR] [--no-register]
#                        [--remote-mcp notion] [--profile omp] [--dry-run]
#
# Idempotent. Every step prints one line; the last line is `MOONPOOL_RESULT {json}` (also on failure, exit ≠ 0).
set -euo pipefail

KIT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=lib/common.sh
. "$KIT_ROOT/scripts/lib/common.sh"

usage() {
  sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'
}

warnings=()
linked_bins=()
profile_files=()
agents=""
phase="args"

failed=()
finish() {
  local code=$?
  if [[ $code -ne 0 ]]; then
    printf 'MOONPOOL_RESULT {"ok":false,"phase":%s,"error":%s,"failed":%s,"warnings":%s}\n' "$(json_string "$phase")" \
      "$(json_string "${LAST_ERROR:-$(t "setup-kit.sh fehlgeschlagen (Schritt: $phase, Exit $code)" "setup-kit.sh failed (step: $phase, exit $code)")}")" \
      "$(json_array ${failed[@]+"${failed[@]}"})" "$(json_array ${warnings[@]+"${warnings[@]}"})"
  fi
}
trap finish EXIT

agents_arg=""
agents_given=0
bin_dir="$HOME/.local/bin"
register=1
remote_mcp=""
profile=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --agents) agents_arg="${2-}"; agents_given=1; shift 2 ;;
    --agents=*) agents_arg="${1#*=}"; agents_given=1; shift ;;
    --bin-dir) bin_dir="${2-}"; shift 2 ;;
    --bin-dir=*) bin_dir="${1#*=}"; shift ;;
    --no-register) register=0; shift ;;
    --remote-mcp) remote_mcp="${2-}"; shift 2 ;;
    --remote-mcp=*) remote_mcp="${1#*=}"; shift ;;
    --profile) profile="${2-}"; shift 2 ;;
    --profile=*) profile="${1#*=}"; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; die "$(t "Unbekannte Option: $1" "Unknown option: $1")" ;;
  esac
done
[[ -n "$bin_dir" ]] || die "$(t "--bin-dir braucht ein Verzeichnis" "--bin-dir needs a directory")"

phase="node"
require_node
have npm || die "$(t "npm fehlt (gehört zu Node.js)." "npm is missing (part of Node.js).")"
version="$(kit_query version)"
say "MoonPoolKit $version in $(tilde "$KIT_ROOT")"

if [[ "$agents_given" == 1 ]]; then
  agents="$(normalize_agents "$agents_arg")"
else
  agents="$(default_agents)"
  agents="$(normalize_agents "$agents")"
fi

# ---- npm dependencies (production only, all workspaces) ---------------------
phase="npm"
[[ -f "$KIT_ROOT/package-lock.json" ]] || die "$(t "package-lock.json fehlt in" "package-lock.json missing in") $KIT_ROOT"
stamp="$KIT_ROOT/node_modules/.moonpool-install.sha"
want="$( (cat "$KIT_ROOT/package-lock.json"; node --version) | cksum | cut -d' ' -f1)"
if [[ -f "$stamp" && "$(cat "$stamp")" == "$want" ]]; then
  say "npm: $(t "Abhängigkeiten aktuell" "dependencies up to date")"
else
  say "npm: npm ci --omit=dev"
  if [[ "$DRY_RUN" == 1 ]]; then
    say "[dry-run] (cd $(tilde "$KIT_ROOT") && npm ci --omit=dev --no-audit --no-fund)"
  else
    (cd "$KIT_ROOT" && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
    mkdir -p "$(dirname "$stamp")"
    printf '%s\n' "$want" >"$stamp"
  fi
fi

# ---- CLI links ----------------------------------------------------------------
phase="bins"
say "bins → $(tilde "$bin_dir")"
while IFS=$'\t' read -r name target; do
  [[ -n "$name" ]] || continue
  if is_external "$name"; then
    say_external "$name"
    continue
  fi
  [[ -f "$target" ]] || die "$(t "Bin-Ziel fehlt" "bin target missing"): $target"
  [[ -x "$target" ]] || run chmod +x "$target"
  link_into "$target" "$bin_dir/$name"
  linked_bins+=("$name")
done < <(kit_query bins)
case ":$PATH:" in
  *":$bin_dir:"*) ;;
  *)
    w="$(tilde "$bin_dir") $(t "ist nicht im PATH – z. B. in ~/.zshrc:" "is not in PATH – e.g. in ~/.zshrc:") export PATH=\"$bin_dir:\$PATH\""
    warn "$w"
    warnings+=("$w")
    ;;
esac

# ---- optional profile -----------------------------------------------------------
phase="profile"
if [[ -n "$profile" ]]; then
  case "$profile" in
    omp)
      dir="$(kit_query profile omp)"
      say "profile omp → ~/.omp/agent"
      for f in SYSTEM.md WATCHDOG.yml; do
        install_file "$dir/$f" "$HOME/.omp/agent/$f"
        profile_files+=("$HOME/.omp/agent/$f")
      done
      ;;
    *) die "$(t "Unbekanntes Profil: $profile (verfügbar: omp)" "Unknown profile: $profile (available: omp)")" ;;
  esac
fi

# ---- agent registration ------------------------------------------------------------
phase="register"
if [[ "$register" == 1 ]]; then
  args=(--agents "${agents// /,}")
  [[ -z "$remote_mcp" ]] || args+=(--remote-mcp "$remote_mcp")
  [[ "$DRY_RUN" == 0 ]] || args+=(--dry-run)
  failures_file="$(mktemp)"
  rc=0
  MOONPOOL_FAILURES_FILE="$failures_file" "$KIT_ROOT/scripts/register-agents.sh" "${args[@]}" || rc=$?
  while IFS= read -r line; do
    [[ -z "$line" ]] || failed+=("$line")
  done <"$failures_file"
  rm -f "$failures_file"
  if [[ $rc -ne 0 ]]; then
    if [[ ${#failed[@]} -gt 0 ]]; then
      LAST_ERROR="$(t "Registrierung fehlgeschlagen" "Registration failed"): $(printf '%s; ' "${failed[@]}" | sed 's/; $//')"
    else
      LAST_ERROR="register-agents.sh fehlgeschlagen (Exit $rc)"
    fi
    exit 1
  fi
else
  say "register: $(t übersprungen skipped) (--no-register)"
fi

phase="done"
dry=false
[[ "$DRY_RUN" == 0 ]] || dry=true
# shellcheck disable=SC2046,SC2086 # $agents / remote list: space separated validated ids
printf 'MOONPOOL_RESULT {"ok":true,"version":%s,"kit_dir":%s,"bin_dir":%s,"bins":%s,"agents":%s,"registered":%s,"remote_mcp":%s,"profile":%s,"profile_files":%s,"dry_run":%s,"warnings":%s}\n' \
  "$(json_string "$version")" "$(json_string "$KIT_ROOT")" "$(json_string "$bin_dir")" \
  "$(json_array ${linked_bins[@]+"${linked_bins[@]}"})" "$(json_array $agents)" \
  "$([[ "$register" == 1 ]] && echo true || echo false)" "$(json_array $(split_list "$remote_mcp"))" \
  "$([[ -n "$profile" ]] && json_string "$profile" || echo null)" \
  "$(json_array ${profile_files[@]+"${profile_files[@]}"})" "$dry" \
  "$(json_array ${warnings[@]+"${warnings[@]}"})"
