#!/usr/bin/env bash
# new-project.sh – creates a new project from the MoonPoolKit templates:
# local git repo, GitHub repo + labels + Projects-v2 board (gh), AGENTS.md/CLAUDE.md,
# iOS (XcodeGen) or web (Docker/Coolify) skeleton and optionally a Coolify application.
# shellcheck disable=SC1111 # German typographic quotes („…“) in user-facing messages
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
KIT_DIR=$(cd "$SCRIPT_DIR/.." && pwd)
TEMPLATES_DIR="$KIT_DIR/templates/project"
# shellcheck source=lib/project.sh
. "$SCRIPT_DIR/lib/project.sh"

usage() {
  cat <<'EOF'
Verwendung: new-project.sh --name NAME [Optionen]

  --name NAME          Repository-/Projektname (GitHub-Regeln: A-Z a-z 0-9 . _ -)
  --dir BASE           Basisordner (Standard: ~/dev) → Projekt in BASE/NAME
  --owner OWNER        GitHub-Benutzer oder -Organisation (Standard: angemeldeter gh-Benutzer)
  --private | --public Sichtbarkeit des GitHub-Repos (Standard: --private)
  --template T         base | ios | web (Standard: base)
  --bundle-id ID       Bundle-ID für --template ios (Standard: com.<owner>.<name>)
  --coolify            Coolify-Anwendung anlegen (nur web; braucht COOLIFY_URL + COOLIFY_TOKEN)
  --no-github          nur lokal (kein gh-Aufruf, kein Repo, kein Board)
  --json               letzte Zeile: MOONPOOL_RESULT {...}
  --dry-run            nur anzeigen, was passieren würde
  -h, --help           diese Hilfe

Werte aus ~/.config/moonpool/secrets.env (bzw. MOONPOOL_SECRETS_FILE), Umgebung hat Vorrang:
  TESTFLIGHT_TEAM_ID, GITHUB_TOKEN, COOLIFY_URL, COOLIFY_TOKEN,
  COOLIFY_SERVER_UUID, COOLIFY_PROJECT_UUID, COOLIFY_GITHUB_APP_UUID
EOF
}

NAME=""
BASE_DIR=""
OWNER=""
VISIBILITY="private"
TEMPLATE="base"
BUNDLE_ID=""
COOLIFY=0
GITHUB=1
DRY_RUN=0

need_value() {
  [ "$#" -ge 2 ] && [ -n "$2" ] || np_fail "Option $1 braucht einen Wert."
  case $2 in --*) np_fail "Option $1 braucht einen Wert." ;; esac
}

for arg in "$@"; do
  [ "$arg" = "--json" ] && NP_JSON=1
done

while [ "$#" -gt 0 ]; do
  opt=$1
  case $opt in
    --*=*)
      set -- "${opt%%=*}" "${opt#*=}" "${@:2}"
      continue
      ;;
  esac
  case $opt in
    --name) need_value "$@"; NAME=$2; shift ;;
    --dir) need_value "$@"; BASE_DIR=$2; shift ;;
    --owner) need_value "$@"; OWNER=$2; shift ;;
    --private) VISIBILITY="private" ;;
    --public) VISIBILITY="public" ;;
    --template) need_value "$@"; TEMPLATE=$2; shift ;;
    --bundle-id) need_value "$@"; BUNDLE_ID=$2; shift ;;
    --coolify) COOLIFY=1 ;;
    --no-github) GITHUB=0 ;;
    --json) NP_JSON=1 ;;
    --dry-run) DRY_RUN=1 ;;
    -h | --help) usage; exit 0 ;;
    *) np_fail "Unbekannte Option: $opt (siehe --help)" ;;
  esac
  shift
done

DEST=""
DEST_STATE=0
CLEANUP=0
REPO=""
REPO_URL=""
PROJECT_URL=""
PROJECT_NUMBER=""
COOLIFY_APP_URL=""

on_exit() {
  local code=$?
  if [ "$code" -ne 0 ]; then
    if [ "$CLEANUP" = 1 ] && [ -n "$DEST" ]; then
      rm -rf "$DEST"
      [ "$DEST_STATE" = 1 ] && mkdir -p "$DEST"
      printf 'Lokaler Ordner zurückgesetzt: %s\n' "$DEST" >&2
    fi
    [ "$NP_RESULT_PRINTED" = 0 ] && np_emit_failure "${NP_LAST_ERROR:-Abbruch (Exit $code)}"
  fi
  [ -n "${NP_COOLIFY_HEADER:-}" ] && rm -f "$NP_COOLIFY_HEADER"
  return "$code"
}
trap on_exit EXIT

# ---- inputs ----------------------------------------------------------------

command -v node >/dev/null 2>&1 || np_fail "node wird benötigt (Node.js ≥ 22)."
command -v git >/dev/null 2>&1 || np_fail "git wird benötigt."

np_load_secrets
export GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1

[ -n "$NAME" ] || np_fail "--name fehlt (siehe --help)."
np_valid_repo_name "$NAME" ||
  np_fail "Ungültiger Name „${NAME}“: erlaubt sind A-Z a-z 0-9 . _ - (max. 100 Zeichen, nicht mit . oder - beginnend, nicht auf .git endend)."
case $TEMPLATE in base | ios | web) ;; *) np_fail "Unbekannte Vorlage „${TEMPLATE}“ (base, ios, web)." ;; esac
[ -d "$TEMPLATES_DIR/base" ] || np_fail "Vorlagen fehlen: $TEMPLATES_DIR"
if [ -n "$BUNDLE_ID" ] && [ "$TEMPLATE" != ios ]; then
  np_warn "--bundle-id gilt nur für --template ios und wird ignoriert."
fi

BASE_DIR=$(np_expand_path "${BASE_DIR:-$HOME/dev}")
DEST="${BASE_DIR%/}/$NAME"
DEST_STATE=$(np_dir_state "$DEST")
[ "$DEST_STATE" = 2 ] && np_fail "Zielordner existiert bereits und ist nicht leer: $DEST"

GH_USER_JSON=""
if [ "$GITHUB" = 1 ]; then
  command -v gh >/dev/null 2>&1 || np_fail "GitHub CLI (gh) fehlt – installieren und „gh auth login“ ausführen oder --no-github verwenden."
  if [ -z "$OWNER" ] || [ "$DRY_RUN" = 0 ]; then
    run_or_fail "GitHub-Anmeldung prüfen (gh auth login)" gh api user
    GH_USER_JSON=$RUN_OUT
  fi
  [ -n "$OWNER" ] || OWNER=$(np_js 'd.login' "$GH_USER_JSON")
  [ -n "$OWNER" ] || np_fail "GitHub-Benutzer konnte nicht ermittelt werden – --owner angeben."
fi
if [ -n "$OWNER" ]; then
  np_valid_owner "$OWNER" || np_fail "Ungültiger GitHub-Owner „${OWNER}“."
fi
OWNER_LABEL=${OWNER:-$(id -un 2>/dev/null || echo owner)}

TEAM_ID=""
MODULE=$(np_module_name "$NAME")
if [ "$TEMPLATE" = ios ]; then
  if [ -z "$BUNDLE_ID" ]; then
    BUNDLE_ID=$(np_default_bundle_id "$OWNER_LABEL" "$NAME")
    np_warn "Keine --bundle-id angegeben – verwende $BUNDLE_ID."
  fi
  np_valid_bundle_id "$BUNDLE_ID" || np_fail "Ungültige Bundle-ID „${BUNDLE_ID}“ (z. B. com.firma.app)."
  TEAM_ID=${TESTFLIGHT_TEAM_ID:-}
  if [ -n "$TEAM_ID" ] && ! np_valid_team_id "$TEAM_ID"; then
    np_warn "TESTFLIGHT_TEAM_ID „${TEAM_ID}“ ist keine gültige Team-ID (10 Zeichen A-Z/0-9) – DEVELOPMENT_TEAM bleibt leer."
    TEAM_ID=""
  elif [ -z "$TEAM_ID" ]; then
    np_warn "TESTFLIGHT_TEAM_ID nicht gesetzt – DEVELOPMENT_TEAM in project.yml bleibt leer."
  fi
fi

if [ "$GITHUB" = 1 ]; then
  REPO="$OWNER/$NAME"
  REPO_URL="https://github.com/$REPO"
fi

if [ "$COOLIFY" = 1 ]; then
  COOLIFY_SKIP=""
  if [ "$TEMPLATE" != web ]; then
    COOLIFY_SKIP="Coolify nur mit --template web – übersprungen."
  elif [ "$GITHUB" = 0 ]; then
    COOLIFY_SKIP="Coolify braucht ein GitHub-Repo (ohne --no-github) – übersprungen."
  elif [ -z "${COOLIFY_URL:-}" ] || [ -z "${COOLIFY_TOKEN:-}" ]; then
    missing=""
    [ -n "${COOLIFY_URL:-}" ] || missing="COOLIFY_URL"
    [ -n "${COOLIFY_TOKEN:-}" ] || missing="${missing:+$missing, }COOLIFY_TOKEN"
    COOLIFY_SKIP="Coolify übersprungen: $missing fehlt (in ~/.config/moonpool/secrets.env bzw. im Gateway unter Secrets eintragen)."
  elif [ "$VISIBILITY" = private ] && [ -z "${COOLIFY_GITHUB_APP_UUID:-}" ]; then
    COOLIFY_SKIP="Coolify übersprungen: privates Repo braucht COOLIFY_GITHUB_APP_UUID (GitHub-App in Coolify unter Sources anlegen) – oder --public verwenden."
  elif ! command -v curl >/dev/null 2>&1; then
    COOLIFY_SKIP="Coolify übersprungen: curl fehlt."
  fi
  if [ -n "$COOLIFY_SKIP" ]; then
    np_warn "$COOLIFY_SKIP"
    COOLIFY=0
  fi
fi

# ---- dry run ---------------------------------------------------------------

if [ "$DRY_RUN" = 1 ]; then
  np_log "Probelauf – es wird nichts angelegt."
  np_info "Ordner:   $DEST"
  np_info "Vorlage:  $TEMPLATE"
  [ "$TEMPLATE" = ios ] && np_info "Bundle-ID: $BUNDLE_ID · Team: ${TEAM_ID:-–}"
  if [ "$GITHUB" = 1 ]; then
    np_info "GitHub:   $REPO ($VISIBILITY), Labels fix/feature/improvement/beta-feedback,"
    np_info "          Project-Board „${NAME}“ (Backlog, Ready, In progress, In review, Done)"
  else
    np_info "GitHub:   – (--no-github)"
  fi
  [ "$COOLIFY" = 1 ] && np_info "Coolify:  Anwendung (Docker Compose) in ${COOLIFY_URL%/}"
  if [ "$NP_JSON" = 1 ]; then
    NP_RESULT_PRINTED=1
    printf 'MOONPOOL_RESULT %s\n' "$(np_json_object ok b:true dry_run b:true dir "s:$DEST" repo "n:$REPO" url "n:$REPO_URL" \
      project_url n: coolify_url n: warnings "a:$(np_warnings_lines)")"
  fi
  exit 0
fi

# ---- GitHub pre-check --------------------------------------------------------

if [ "$GITHUB" = 1 ] && gh repo view "$REPO" --json name >/dev/null 2>&1; then
  np_fail "GitHub-Repo $REPO existiert bereits."
fi

# ---- local repository --------------------------------------------------------

np_log "Lege $DEST an (Vorlage $TEMPLATE)"
mkdir -p "$DEST"
CLEANUP=1

LAYERS="$TEMPLATES_DIR/base"
[ "$TEMPLATE" = base ] || LAYERS="$LAYERS"$'\n'"$TEMPLATES_DIR/$TEMPLATE"
NP_LAYERS=$LAYERS NP_DEST=$DEST \
  NP_VAR_NAME=$NAME NP_VAR_OWNER=$OWNER_LABEL NP_VAR_YEAR=$(date +%Y) NP_VAR_TEMPLATE=$TEMPLATE \
  NP_VAR_BUNDLE_ID=$BUNDLE_ID NP_VAR_TEAM_ID=$TEAM_ID NP_VAR_MODULE=$MODULE NP_VAR_PACKAGE=$(np_package_name "$NAME") \
  np_render_templates || np_fail "Vorlagen konnten nicht kopiert werden."
ln -s AGENTS.md "$DEST/CLAUDE.md"
if [ "$TEMPLATE" = ios ] && [ "$GITHUB" = 0 ]; then
  np_asc_edit "$DEST/.asc-feedback.json" strip-repo
fi

np_log "git init (main) und Initial-Commit"
run_or_fail "git init" git -C "$DEST" init -q -b main
if [ -z "$(git -C "$DEST" config user.email || true)" ] && [ -z "${GIT_AUTHOR_EMAIL:-}${EMAIL:-}" ]; then
  if [ -n "$GH_USER_JSON" ]; then
    GIT_NAME=$(np_js 'd.name || d.login' "$GH_USER_JSON")
    GIT_MAIL="$(np_js 'd.id' "$GH_USER_JSON")+$(np_js 'd.login' "$GH_USER_JSON")@users.noreply.github.com"
    git -C "$DEST" config user.name "$GIT_NAME"
    git -C "$DEST" config user.email "$GIT_MAIL"
    np_info "Keine git-Identität konfiguriert – für dieses Repo: $GIT_NAME <$GIT_MAIL>"
  else
    np_fail "Keine git-Identität: git config --global user.name \"…\" und user.email \"…\" setzen."
  fi
fi
run_or_fail "git add" git -C "$DEST" add -A
run_or_fail "git commit" git -C "$DEST" commit -q -m "Projekt aus MoonPoolKit-Vorlage $TEMPLATE anlegen"
[ "$GITHUB" = 1 ] || CLEANUP=0

# ---- GitHub ------------------------------------------------------------------

if [ "$GITHUB" = 1 ]; then
  np_log "GitHub-Repo $REPO anlegen ($VISIBILITY)"
  run_or_fail "gh repo create" gh repo create "$REPO" "--$VISIBILITY" --source "$DEST" --remote origin \
    --description "$NAME – angelegt mit MoonPoolKit"
  CLEANUP=0

  np_log "Labels anlegen"
  while IFS='|' read -r label color description; do
    try_run gh label create "$label" --repo "$REPO" --color "$color" --description "$description" --force </dev/null ||
      np_warn "Label $label: $RUN_ERR"
  done <<'EOF'
fix|d73a4a|Fehlerbehebung
feature|1d76db|Neue Funktion
improvement|0e8a16|Verbesserung
beta-feedback|fbca04|Aus TestFlight-Beta-Feedback
EOF

  np_log "Project-Board anlegen"
  if ! try_run gh project create --owner "$OWNER" --title "$NAME" --format json; then
    np_warn "Project-Board nicht angelegt ($RUN_ERR). Fehlt der Scope? gh auth refresh -s project"
  else
    PROJECT_NUMBER=$(np_js 'd.number' "$RUN_OUT")
    PROJECT_URL=$(np_js 'd.url' "$RUN_OUT")
    np_info "Board #$PROJECT_NUMBER: $PROJECT_URL"
    try_run gh project link "$PROJECT_NUMBER" --owner "$OWNER" --repo "$NAME" ||
      np_warn "Board nicht mit dem Repo verknüpft: $RUN_ERR"
    if ! try_run gh project field-list "$PROJECT_NUMBER" --owner "$OWNER" --format json; then
      np_warn "Status-Feld nicht lesbar: $RUN_ERR"
    elif ! body=$(printf '%s' "$RUN_OUT" | np_status_mutation_body 2>&1); then
      np_warn "Status-Spalten nicht gesetzt: $body"
    elif ! try_run gh api graphql --input - <<<"$body"; then
      np_warn "Status-Spalten nicht gesetzt: $RUN_ERR"
    else
      np_info "Spalten: Backlog, Ready, In progress, In review, Done"
    fi
    if [ "$TEMPLATE" = ios ] && [ -n "$PROJECT_NUMBER" ]; then
      np_asc_edit "$DEST/.asc-feedback.json" project "$OWNER" "$PROJECT_NUMBER"
      run_or_fail "git commit" git -C "$DEST" commit -q -am "Project-Board in .asc-feedback.json eintragen"
    fi
  fi

  np_log "Push nach $REPO_URL"
  try_run git -C "$DEST" push -q -u origin main ||
    np_warn "Push fehlgeschlagen ($RUN_ERR) – gh auth setup-git ausführen und im Projekt git push -u origin main wiederholen."
fi

# ---- Coolify -----------------------------------------------------------------

coolify_step() {
  local base=${COOLIFY_URL%/}
  base=${base%/api/v1}
  NP_COOLIFY_API="$base/api/v1"
  NP_COOLIFY_HEADER=$(mktemp)
  chmod 600 "$NP_COOLIFY_HEADER"
  printf 'Authorization: Bearer %s\n' "$COOLIFY_TOKEN" >"$NP_COOLIFY_HEADER"

  local project_uuid=${COOLIFY_PROJECT_UUID:-} server_uuid=${COOLIFY_SERVER_UUID:-} env_name=production
  if [ -z "$project_uuid" ]; then
    np_coolify GET /projects || { np_warn "Coolify nicht erreichbar: $NP_COOLIFY_API"; return 0; }
    np_coolify_ok || { np_warn "Coolify-Projekte: $(np_coolify_error)"; return 0; }
    project_uuid=$(NP_FIND=$NAME np_js 'Array.isArray(d) ? (d.find((p) => p.name === process.env.NP_FIND) || {}).uuid : null' "$NP_HTTP_BODY")
    if [ -z "$project_uuid" ]; then
      np_coolify POST /projects "$(np_json_object name "s:$NAME" description "s:$REPO")" || { np_warn "Coolify nicht erreichbar."; return 0; }
      np_coolify_ok || { np_warn "Coolify-Projekt anlegen: $(np_coolify_error)"; return 0; }
      project_uuid=$(np_js 'd.uuid' "$NP_HTTP_BODY")
      [ -n "$project_uuid" ] || { np_warn "Coolify-Projekt anlegen: keine UUID in der Antwort."; return 0; }
      np_info "Coolify-Projekt „${NAME}“ angelegt"
    fi
  fi
  if [ -z "$server_uuid" ]; then
    np_coolify GET /servers || { np_warn "Coolify nicht erreichbar."; return 0; }
    np_coolify_ok || { np_warn "Coolify-Server: $(np_coolify_error)"; return 0; }
    server_uuid=$(np_js 'Array.isArray(d) && d[0] ? d[0].uuid : null' "$NP_HTTP_BODY")
    [ -n "$server_uuid" ] || { np_warn "Kein Coolify-Server gefunden – COOLIFY_SERVER_UUID setzen."; return 0; }
  fi

  local endpoint body
  if [ "$VISIBILITY" = public ]; then
    endpoint=/applications/public
    body=$(np_json_object project_uuid "s:$project_uuid" server_uuid "s:$server_uuid" environment_name "s:$env_name" \
      git_repository "s:$REPO_URL" git_branch s:main build_pack s:dockercompose docker_compose_location s:/docker-compose.yml \
      name "s:$NAME" description "s:$REPO" instant_deploy b:false)
  else
    endpoint=/applications/private-github-app
    body=$(np_json_object project_uuid "s:$project_uuid" server_uuid "s:$server_uuid" environment_name "s:$env_name" \
      github_app_uuid "s:$COOLIFY_GITHUB_APP_UUID" git_repository "s:$REPO" git_branch s:main build_pack s:dockercompose \
      docker_compose_location s:/docker-compose.yml name "s:$NAME" description "s:$REPO" instant_deploy b:false)
  fi
  # instant_deploy=false: the first deployment is started in Coolify (or by the next push with auto-deploy).
  np_coolify POST "$endpoint" "$body" || { np_warn "Coolify nicht erreichbar."; return 0; }
  np_coolify_ok || { np_warn "Coolify-Anwendung anlegen: $(np_coolify_error)"; return 0; }
  local app_uuid env_uuid=""
  app_uuid=$(np_js 'd.uuid' "$NP_HTTP_BODY")
  if np_coolify GET "/projects/$project_uuid/$env_name" && np_coolify_ok; then
    env_uuid=$(np_js 'd.uuid' "$NP_HTTP_BODY")
  fi
  if [ -n "$env_uuid" ] && [ -n "$app_uuid" ]; then
    COOLIFY_APP_URL="$base/project/$project_uuid/environment/$env_uuid/application/$app_uuid"
  else
    COOLIFY_APP_URL="$base/project/$project_uuid"
  fi
  np_info "Coolify-Anwendung angelegt (kein Deploy gestartet): $COOLIFY_APP_URL"
  [ "$VISIBILITY" = public ] || np_info "Die GitHub-App in Coolify braucht Zugriff auf $REPO (Installation auf GitHub prüfen)."
  return 0
}

if [ "$COOLIFY" = 1 ]; then
  np_log "Coolify-Anwendung anlegen"
  coolify_step
fi

# ---- result ------------------------------------------------------------------

np_log "Fertig: $DEST"
[ -n "$REPO_URL" ] && np_info "Repo:    $REPO_URL"
[ -n "$PROJECT_URL" ] && np_info "Board:   $PROJECT_URL"
[ -n "$COOLIFY_APP_URL" ] && np_info "Coolify: $COOLIFY_APP_URL"
[ "$TEMPLATE" = ios ] && np_info "Weiter:  cd \"$DEST\" && xcodegen generate"
if [ "$NP_JSON" = 1 ]; then
  NP_RESULT_PRINTED=1
  printf 'MOONPOOL_RESULT %s\n' "$(np_json_object ok b:true dir "s:$DEST" repo "n:$REPO" url "n:$REPO_URL" \
    project_url "n:$PROJECT_URL" coolify_url "n:$COOLIFY_APP_URL" warnings "a:$(np_warnings_lines)")"
fi
