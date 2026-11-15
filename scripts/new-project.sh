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
  if [ "$MP_LANG" = en ]; then
    cat <<'EOF'
Usage: new-project.sh --name NAME [options]

  --name NAME          repository/project name (GitHub rules: A-Z a-z 0-9 . _ -)
  --dir BASE           base folder (default: ~/dev) → project in BASE/NAME
  --owner OWNER        GitHub user or organization (default: signed-in gh user)
  --private | --public visibility of the GitHub repo (default: --private)
  --template T         base | ios | web (default: base)
  --bundle-id ID       bundle ID for --template ios (default: com.<owner>.<name>)
  --coolify            create a Coolify application (web only; needs COOLIFY_URL + COOLIFY_TOKEN)
  --no-github          local only (no gh call, no repo, no board)
  --json               last line: MOONPOOL_RESULT {...}
  --dry-run            only show what would happen
  -h, --help           this help

Values from ~/.config/moonpool/secrets.env (or MOONPOOL_SECRETS_FILE); the environment wins:
  TESTFLIGHT_TEAM_ID, GITHUB_TOKEN, COOLIFY_URL, COOLIFY_TOKEN,
  COOLIFY_SERVER_UUID, COOLIFY_PROJECT_UUID, COOLIFY_GITHUB_APP_UUID
EOF
    return
  fi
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
  [ "$#" -ge 2 ] && [ -n "$2" ] || np_fail "$(t "Option $1 braucht einen Wert." "Option $1 needs a value.")"
  case $2 in --*) np_fail "$(t "Option $1 braucht einen Wert." "Option $1 needs a value.")" ;; esac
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
    *) np_fail "$(t "Unbekannte Option: $opt (siehe --help)" "Unknown option: $opt (see --help)")" ;;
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
      printf '%s: %s\n' "$(t "Lokaler Ordner zurückgesetzt" "Local folder reset")" "$DEST" >&2
    fi
    [ "$NP_RESULT_PRINTED" = 0 ] && np_emit_failure "${NP_LAST_ERROR:-Abbruch (Exit $code)}"
  fi
  [ -n "${NP_COOLIFY_HEADER:-}" ] && rm -f "$NP_COOLIFY_HEADER"
  return "$code"
}
trap on_exit EXIT

# ---- inputs ----------------------------------------------------------------

command -v node >/dev/null 2>&1 || np_fail "$(t "node wird benötigt (Node.js ≥ 22)." "node is required (Node.js ≥ 22).")"
command -v git >/dev/null 2>&1 || np_fail "$(t "git wird benötigt." "git is required.")"

np_load_secrets
export GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1

[ -n "$NAME" ] || np_fail "$(t "--name fehlt (siehe --help)." "--name is missing (see --help).")"
np_valid_repo_name "$NAME" ||
  np_fail "$(t "Ungültiger Name „${NAME}“: erlaubt sind A-Z a-z 0-9 . _ - (max. 100 Zeichen, nicht mit . oder - beginnend, nicht auf .git endend)." "Invalid name \"${NAME}\": allowed are A-Z a-z 0-9 . _ - (max. 100 characters, not starting with . or -, not ending in .git).")"
case $TEMPLATE in base | ios | web) ;; *) np_fail "$(t "Unbekannte Vorlage „${TEMPLATE}“ (base, ios, web)." "Unknown template \"${TEMPLATE}\" (base, ios, web).")" ;; esac
[ -d "$TEMPLATES_DIR/base" ] || np_fail "$(t "Vorlagen fehlen: $TEMPLATES_DIR" "Templates missing: $TEMPLATES_DIR")"
if [ -n "$BUNDLE_ID" ] && [ "$TEMPLATE" != ios ]; then
  np_warn "$(t "--bundle-id gilt nur für --template ios und wird ignoriert." "--bundle-id only applies to --template ios and is ignored.")"
fi

BASE_DIR=$(np_expand_path "${BASE_DIR:-$HOME/dev}")
DEST="${BASE_DIR%/}/$NAME"
DEST_STATE=$(np_dir_state "$DEST")
[ "$DEST_STATE" = 2 ] && np_fail "$(t "Zielordner existiert bereits und ist nicht leer: $DEST" "Target folder already exists and is not empty: $DEST")"

GH_USER_JSON=""
if [ "$GITHUB" = 1 ]; then
  command -v gh >/dev/null 2>&1 || np_fail "$(t "GitHub CLI (gh) fehlt – installieren und „gh auth login“ ausführen oder --no-github verwenden." "GitHub CLI (gh) is missing – install it and run \"gh auth login\", or use --no-github.")"
  if [ -z "$OWNER" ] || [ "$DRY_RUN" = 0 ]; then
    run_or_fail "$(t "GitHub-Anmeldung prüfen (gh auth login)" "Check GitHub sign-in (gh auth login)")" gh api user
    GH_USER_JSON=$RUN_OUT
  fi
  [ -n "$OWNER" ] || OWNER=$(np_js 'd.login' "$GH_USER_JSON")
  [ -n "$OWNER" ] || np_fail "$(t "GitHub-Benutzer konnte nicht ermittelt werden – --owner angeben." "Could not determine the GitHub user – pass --owner.")"
fi
if [ -n "$OWNER" ]; then
  np_valid_owner "$OWNER" || np_fail "$(t "Ungültiger GitHub-Owner „${OWNER}“." "Invalid GitHub owner \"${OWNER}\".")"
fi
OWNER_LABEL=${OWNER:-$(id -un 2>/dev/null || echo owner)}

TEAM_ID=""
MODULE=$(np_module_name "$NAME")
if [ "$TEMPLATE" = ios ]; then
  if [ -z "$BUNDLE_ID" ]; then
    BUNDLE_ID=$(np_default_bundle_id "$OWNER_LABEL" "$NAME")
    np_warn "$(t "Keine --bundle-id angegeben – verwende $BUNDLE_ID." "No --bundle-id given – using $BUNDLE_ID.")"
  fi
  np_valid_bundle_id "$BUNDLE_ID" || np_fail "$(t "Ungültige Bundle-ID „${BUNDLE_ID}“ (z. B. com.firma.app)." "Invalid bundle ID \"${BUNDLE_ID}\" (e.g. com.company.app).")"
  TEAM_ID=${TESTFLIGHT_TEAM_ID:-}
  if [ -n "$TEAM_ID" ] && ! np_valid_team_id "$TEAM_ID"; then
    np_warn "$(t "TESTFLIGHT_TEAM_ID „${TEAM_ID}“ ist keine gültige Team-ID (10 Zeichen A-Z/0-9) – DEVELOPMENT_TEAM bleibt leer." "TESTFLIGHT_TEAM_ID \"${TEAM_ID}\" is not a valid team ID (10 characters A-Z/0-9) – DEVELOPMENT_TEAM stays empty.")"
    TEAM_ID=""
  elif [ -z "$TEAM_ID" ]; then
    np_warn "$(t "TESTFLIGHT_TEAM_ID nicht gesetzt – DEVELOPMENT_TEAM in project.yml bleibt leer." "TESTFLIGHT_TEAM_ID not set – DEVELOPMENT_TEAM in project.yml stays empty.")"
  fi
fi

if [ "$GITHUB" = 1 ]; then
  REPO="$OWNER/$NAME"
  REPO_URL="https://github.com/$REPO"
fi

if [ "$COOLIFY" = 1 ]; then
  COOLIFY_SKIP=""
  if [ "$TEMPLATE" != web ]; then
    COOLIFY_SKIP="$(t "Coolify nur mit --template web – übersprungen." "Coolify only with --template web – skipped.")"
  elif [ "$GITHUB" = 0 ]; then
    COOLIFY_SKIP="$(t "Coolify braucht ein GitHub-Repo (ohne --no-github) – übersprungen." "Coolify needs a GitHub repo (without --no-github) – skipped.")"
  elif [ -z "${COOLIFY_URL:-}" ] || [ -z "${COOLIFY_TOKEN:-}" ]; then
    missing=""
    [ -n "${COOLIFY_URL:-}" ] || missing="COOLIFY_URL"
    [ -n "${COOLIFY_TOKEN:-}" ] || missing="${missing:+$missing, }COOLIFY_TOKEN"
    COOLIFY_SKIP="$(t "Coolify übersprungen: $missing fehlt (in ~/.config/moonpool/secrets.env bzw. im Gateway unter Secrets eintragen)." "Coolify skipped: $missing missing (add it to ~/.config/moonpool/secrets.env or in the gateway under Secrets).")"
  elif [ "$VISIBILITY" = private ] && [ -z "${COOLIFY_GITHUB_APP_UUID:-}" ]; then
    COOLIFY_SKIP="$(t "Coolify übersprungen: privates Repo braucht COOLIFY_GITHUB_APP_UUID (GitHub-App in Coolify unter Sources anlegen) – oder --public verwenden." "Coolify skipped: a private repo needs COOLIFY_GITHUB_APP_UUID (create a GitHub app in Coolify under Sources) – or use --public.")"
  elif ! command -v curl >/dev/null 2>&1; then
    COOLIFY_SKIP="$(t "Coolify übersprungen: curl fehlt." "Coolify skipped: curl missing.")"
  fi
  if [ -n "$COOLIFY_SKIP" ]; then
    np_warn "$COOLIFY_SKIP"
    COOLIFY=0
  fi
fi

# ---- dry run ---------------------------------------------------------------

if [ "$DRY_RUN" = 1 ]; then
  np_log "$(t "Probelauf – es wird nichts angelegt." "Dry run – nothing is created.")"
  np_info "$(t "Ordner:   $DEST" "Folder:   $DEST")"
  np_info "$(t "Vorlage:  $TEMPLATE" "Template: $TEMPLATE")"
  [ "$TEMPLATE" = ios ] && np_info "Bundle-ID: $BUNDLE_ID · Team: ${TEAM_ID:-–}"
  if [ "$GITHUB" = 1 ]; then
    np_info "$(t "GitHub:   $REPO ($VISIBILITY), Labels fix/feature/improvement/beta-feedback," "GitHub:   $REPO ($VISIBILITY), labels fix/feature/improvement/beta-feedback,")"
    np_info "$(t "          Project-Board „${NAME}“ (Backlog, Ready, In progress, In review, Done)" "          project board \"${NAME}\" (Backlog, Ready, In progress, In review, Done)")"
  else
    np_info "GitHub:   – (--no-github)"
  fi
  [ "$COOLIFY" = 1 ] && np_info "$(t "Coolify:  Anwendung (Docker Compose) in ${COOLIFY_URL%/}" "Coolify:  application (Docker Compose) in ${COOLIFY_URL%/}")"
  if [ "$NP_JSON" = 1 ]; then
    NP_RESULT_PRINTED=1
    printf 'MOONPOOL_RESULT %s\n' "$(np_json_object ok b:true dry_run b:true dir "s:$DEST" repo "n:$REPO" url "n:$REPO_URL" \
      project_url n: coolify_url n: warnings "a:$(np_warnings_lines)")"
  fi
  exit 0
fi

# ---- GitHub pre-check --------------------------------------------------------

if [ "$GITHUB" = 1 ] && gh repo view "$REPO" --json name >/dev/null 2>&1; then
  np_fail "$(t "GitHub-Repo $REPO existiert bereits." "GitHub repo $REPO already exists.")"
fi

# ---- local repository --------------------------------------------------------

np_log "$(t "Lege $DEST an (Vorlage $TEMPLATE)" "Creating $DEST (template $TEMPLATE)")"
mkdir -p "$DEST"
CLEANUP=1

LAYERS="$TEMPLATES_DIR/base"
[ "$TEMPLATE" = base ] || LAYERS="$LAYERS"$'\n'"$TEMPLATES_DIR/$TEMPLATE"
NP_LAYERS=$LAYERS NP_DEST=$DEST \
  NP_VAR_NAME=$NAME NP_VAR_OWNER=$OWNER_LABEL NP_VAR_YEAR=$(date +%Y) NP_VAR_TEMPLATE=$TEMPLATE \
  NP_VAR_BUNDLE_ID=$BUNDLE_ID NP_VAR_TEAM_ID=$TEAM_ID NP_VAR_MODULE=$MODULE NP_VAR_PACKAGE=$(np_package_name "$NAME") \
  np_render_templates || np_fail "$(t "Vorlagen konnten nicht kopiert werden." "Templates could not be copied.")"
ln -s AGENTS.md "$DEST/CLAUDE.md"
if [ "$TEMPLATE" = ios ] && [ "$GITHUB" = 0 ]; then
  np_asc_edit "$DEST/.asc-feedback.json" strip-repo
fi

np_log "$(t "git init (main) und Initial-Commit" "git init (main) and initial commit")"
run_or_fail "git init" git -C "$DEST" init -q -b main
if [ -z "$(git -C "$DEST" config user.email || true)" ] && [ -z "${GIT_AUTHOR_EMAIL:-}${EMAIL:-}" ]; then
  if [ -n "$GH_USER_JSON" ]; then
    GIT_NAME=$(np_js 'd.name || d.login' "$GH_USER_JSON")
    GIT_MAIL="$(np_js 'd.id' "$GH_USER_JSON")+$(np_js 'd.login' "$GH_USER_JSON")@users.noreply.github.com"
    git -C "$DEST" config user.name "$GIT_NAME"
    git -C "$DEST" config user.email "$GIT_MAIL"
    np_info "$(t "Keine git-Identität konfiguriert – für dieses Repo: $GIT_NAME <$GIT_MAIL>" "No git identity configured – for this repo: $GIT_NAME <$GIT_MAIL>")"
  else
    np_fail "$(t "Keine git-Identität: git config --global user.name \"…\" und user.email \"…\" setzen." "No git identity: set git config --global user.name \"…\" and user.email \"…\".")"
  fi
fi
run_or_fail "git add" git -C "$DEST" add -A
run_or_fail "git commit" git -C "$DEST" commit -q -m "$(t "Projekt aus MoonPoolKit-Vorlage $TEMPLATE anlegen" "Create project from MoonPoolKit template $TEMPLATE")"
[ "$GITHUB" = 1 ] || CLEANUP=0

# ---- GitHub ------------------------------------------------------------------

if [ "$GITHUB" = 1 ]; then
  np_log "$(t "GitHub-Repo $REPO anlegen ($VISIBILITY)" "Creating GitHub repo $REPO ($VISIBILITY)")"
  run_or_fail "gh repo create" gh repo create "$REPO" "--$VISIBILITY" --source "$DEST" --remote origin \
    --description "$NAME – angelegt mit MoonPoolKit"
  CLEANUP=0

  np_log "$(t "Labels anlegen" "Creating labels")"
  while IFS='|' read -r label color description; do
    try_run gh label create "$label" --repo "$REPO" --color "$color" --description "$description" --force </dev/null ||
      np_warn "Label $label: $RUN_ERR"
  done <<'EOF'
fix|d73a4a|Fehlerbehebung
feature|1d76db|Neue Funktion
improvement|0e8a16|Verbesserung
beta-feedback|fbca04|Aus TestFlight-Beta-Feedback
EOF

  np_log "$(t "Project-Board anlegen" "Creating project board")"
  if ! try_run gh project create --owner "$OWNER" --title "$NAME" --format json; then
    np_warn "$(t "Project-Board nicht angelegt ($RUN_ERR). Fehlt der Scope? gh auth refresh -s project" "Project board not created ($RUN_ERR). Missing scope? gh auth refresh -s project")"
  else
    PROJECT_NUMBER=$(np_js 'd.number' "$RUN_OUT")
    PROJECT_URL=$(np_js 'd.url' "$RUN_OUT")
    np_info "Board #$PROJECT_NUMBER: $PROJECT_URL"
    try_run gh project link "$PROJECT_NUMBER" --owner "$OWNER" --repo "$NAME" ||
      np_warn "$(t "Board nicht mit dem Repo verknüpft: $RUN_ERR" "Board not linked to the repo: $RUN_ERR")"
    if ! try_run gh project field-list "$PROJECT_NUMBER" --owner "$OWNER" --format json; then
      np_warn "$(t "Status-Feld nicht lesbar: $RUN_ERR" "Status field not readable: $RUN_ERR")"
    elif ! body=$(printf '%s' "$RUN_OUT" | np_status_mutation_body 2>&1); then
      np_warn "$(t "Status-Spalten nicht gesetzt: $body" "Status columns not set: $body")"
    elif ! try_run gh api graphql --input - <<<"$body"; then
      np_warn "$(t "Status-Spalten nicht gesetzt: $RUN_ERR" "Status columns not set: $RUN_ERR")"
    else
      np_info "$(t "Spalten: Backlog, Ready, In progress, In review, Done" "Columns: Backlog, Ready, In progress, In review, Done")"
    fi
    if [ "$TEMPLATE" = ios ] && [ -n "$PROJECT_NUMBER" ]; then
      np_asc_edit "$DEST/.asc-feedback.json" project "$OWNER" "$PROJECT_NUMBER"
      run_or_fail "git commit" git -C "$DEST" commit -q -am "$(t "Project-Board in .asc-feedback.json eintragen" "Add project board to .asc-feedback.json")"
    fi
  fi

  np_log "$(t "Push nach $REPO_URL" "Pushing to $REPO_URL")"
  try_run git -C "$DEST" push -q -u origin main ||
    np_warn "$(t "Push fehlgeschlagen ($RUN_ERR) – gh auth setup-git ausführen und im Projekt git push -u origin main wiederholen." "Push failed ($RUN_ERR) – run gh auth setup-git and repeat git push -u origin main in the project.")"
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
    np_coolify GET /projects || { np_warn "$(t "Coolify nicht erreichbar: $NP_COOLIFY_API" "Coolify not reachable: $NP_COOLIFY_API")"; return 0; }
    np_coolify_ok || { np_warn "$(t "Coolify-Projekte: $(np_coolify_error)" "Coolify projects: $(np_coolify_error)")"; return 0; }
    project_uuid=$(NP_FIND=$NAME np_js 'Array.isArray(d) ? (d.find((p) => p.name === process.env.NP_FIND) || {}).uuid : null' "$NP_HTTP_BODY")
    if [ -z "$project_uuid" ]; then
      np_coolify POST /projects "$(np_json_object name "s:$NAME" description "s:$REPO")" || { np_warn "$(t "Coolify nicht erreichbar." "Coolify not reachable.")"; return 0; }
      np_coolify_ok || { np_warn "$(t "Coolify-Projekt anlegen: $(np_coolify_error)" "Create Coolify project: $(np_coolify_error)")"; return 0; }
      project_uuid=$(np_js 'd.uuid' "$NP_HTTP_BODY")
      [ -n "$project_uuid" ] || { np_warn "$(t "Coolify-Projekt anlegen: keine UUID in der Antwort." "Create Coolify project: no UUID in the response.")"; return 0; }
      np_info "$(t "Coolify-Projekt „${NAME}“ angelegt" "Coolify project \"${NAME}\" created")"
    fi
  fi
  if [ -z "$server_uuid" ]; then
    np_coolify GET /servers || { np_warn "$(t "Coolify nicht erreichbar." "Coolify not reachable.")"; return 0; }
    np_coolify_ok || { np_warn "$(t "Coolify-Server: $(np_coolify_error)" "Coolify servers: $(np_coolify_error)")"; return 0; }
    server_uuid=$(np_js 'Array.isArray(d) && d[0] ? d[0].uuid : null' "$NP_HTTP_BODY")
    [ -n "$server_uuid" ] || { np_warn "$(t "Kein Coolify-Server gefunden – COOLIFY_SERVER_UUID setzen." "No Coolify server found – set COOLIFY_SERVER_UUID.")"; return 0; }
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
  np_coolify POST "$endpoint" "$body" || { np_warn "$(t "Coolify nicht erreichbar." "Coolify not reachable.")"; return 0; }
  np_coolify_ok || { np_warn "$(t "Coolify-Anwendung anlegen: $(np_coolify_error)" "Create Coolify application: $(np_coolify_error)")"; return 0; }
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
  np_info "$(t "Coolify-Anwendung angelegt (kein Deploy gestartet): $COOLIFY_APP_URL" "Coolify application created (no deploy started): $COOLIFY_APP_URL")"
  [ "$VISIBILITY" = public ] || np_info "$(t "Die GitHub-App in Coolify braucht Zugriff auf $REPO (Installation auf GitHub prüfen)." "The GitHub app in Coolify needs access to $REPO (check the installation on GitHub).")"
  return 0
}

if [ "$COOLIFY" = 1 ]; then
  np_log "$(t "Coolify-Anwendung anlegen" "Creating Coolify application")"
  coolify_step
fi

# ---- result ------------------------------------------------------------------

np_log "$(t "Fertig: $DEST" "Done: $DEST")"
[ -n "$REPO_URL" ] && np_info "Repo:    $REPO_URL"
[ -n "$PROJECT_URL" ] && np_info "Board:   $PROJECT_URL"
[ -n "$COOLIFY_APP_URL" ] && np_info "Coolify: $COOLIFY_APP_URL"
[ "$TEMPLATE" = ios ] && np_info "$(t "Weiter:  cd \"$DEST\" && xcodegen generate" "Next:    cd \"$DEST\" && xcodegen generate")"
if [ "$NP_JSON" = 1 ]; then
  NP_RESULT_PRINTED=1
  printf 'MOONPOOL_RESULT %s\n' "$(np_json_object ok b:true dir "s:$DEST" repo "n:$REPO" url "n:$REPO_URL" \
    project_url "n:$PROJECT_URL" coolify_url "n:$COOLIFY_APP_URL" warnings "a:$(np_warnings_lines)")"
fi
