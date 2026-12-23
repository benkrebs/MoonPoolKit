#!/usr/bin/env bash
# MoonPool bootstrap: base tools, MoonPoolKit checkout, kit setup and (macOS) the MoonPool Gateway menu bar app.
#
#   curl -fsSL https://moonpool.appriff.de/install.sh | bash
#   curl -fsSL https://moonpool.appriff.de/install.sh | bash -s -- --yes --agents omp,claude
#
# Options:
#   --channel release|main   release = newest tag vX.Y.Z (default), main = development snapshots
#   --agents LIST            agents to register the kit with (omp,claude,codex,pi,gemini,opencode,hermes)
#   --kit-dir DIR            kit checkout (default ~/.local/share/moonpool/kit, env MOONPOOL_KIT_DIR)
#   --no-proxy               do not install the MoonPool Gateway app
#   --yes                    answer every question with yes (non-interactive)
#   --dry-run                only print what would happen
#
# Environment: MOONPOOL_KIT_REPO (kit git URL), MOONPOOL_PROXY_URL (zip with "MoonPool Gateway.app"),
# MOONPOOL_SOURCE (MoonPool source checkout to build the app from), MOONPOOL_SOURCE_REPO (owner/name for `gh`).
# Self-contained on purpose (runs before the kit exists). Bash ≥ 3.2. Everything runs inside main(), called on the
# last line, so a download cut off by `curl | bash` never executes a partial script.
set -euo pipefail

KIT_REPO="${MOONPOOL_KIT_REPO:-https://github.com/benkrebs/MoonPoolKit.git}"
DEFAULT_KIT_DIR="$HOME/.local/share/moonpool/kit"
KIT_DIR="${MOONPOOL_KIT_DIR:-$DEFAULT_KIT_DIR}"
PROXY_ASSET_URL="https://github.com/benkrebs/MoonPoolKit/releases/latest/download/MoonPool-Gateway.zip"
# Private MoonPool source repository (owner/name) for building the app with `gh`; default: same owner as the kit.
SOURCE_REPO="${MOONPOOL_SOURCE_REPO:-$(printf '%s' "$KIT_REPO" | sed -E 's#^.*github\.com[:/]([^/]+)/.*$#\1#')/MoonPool}"
CONFIG_DIR="$HOME/.config/moonpool"
NODE_MIN_MAJOR=23
NODE_MIN_MINOR=6

channel="release"
agents=""
proxy=1
yes=0
dry=0
platform=""

usage() {
  if [[ "$MP_LANG" == en ]]; then
    cat <<'USAGE'
MoonPool installation: base tools, MoonPoolKit, kit setup and (macOS) MoonPool Gateway.

  curl -fsSL https://moonpool.appriff.de/install.sh | bash -s -- [options]

  --channel release|main   release = newest tag vX.Y.Z (default), main = development snapshots
  --agents LIST            agents for skills/MCP (omp,claude,codex,pi,gemini,opencode,hermes)
  --kit-dir DIR            kit checkout (default ~/.local/share/moonpool/kit, env MOONPOOL_KIT_DIR)
  --no-proxy               do not install the MoonPool Gateway
  --yes                    answer every question with yes
  --dry-run                only print what would happen

Env: MOONPOOL_KIT_REPO, MOONPOOL_PROXY_URL (zip with "MoonPool Gateway.app"), MOONPOOL_SOURCE (MoonPool checkout),
     MOONPOOL_SOURCE_REPO (owner/name of the MoonPool source for gh), MOONPOOL_LANG (de|en).
USAGE
    return
  fi
  cat <<'USAGE'
MoonPool-Installation: Grundlagen, MoonPoolKit, Kit-Einrichtung und (macOS) MoonPool Gateway.

  curl -fsSL https://moonpool.appriff.de/install.sh | bash -s -- [Optionen]

  --channel release|main   release = neuestes Tag vX.Y.Z (Standard), main = Zwischenstände
  --agents LISTE           Agents für Skills/MCP (omp,claude,codex,pi,gemini,opencode,hermes)
  --kit-dir DIR            Kit-Checkout (Standard ~/.local/share/moonpool/kit, Env MOONPOOL_KIT_DIR)
  --no-proxy               MoonPool Gateway nicht installieren
  --yes                    alle Fragen mit Ja beantworten
  --dry-run                nur anzeigen

Env: MOONPOOL_KIT_REPO, MOONPOOL_PROXY_URL (zip mit „MoonPool Gateway.app“), MOONPOOL_SOURCE (MoonPool-Checkout),
     MOONPOOL_SOURCE_REPO (owner/name des MoonPool-Quellcodes für gh), MOONPOOL_LANG (de|en).
USAGE
}
# Message language (inline copy of scripts/lib/i18n.sh): German by default; English with MOONPOOL_LANG=en
# or, when MOONPOOL_LANG is unset, LC_ALL/LANG starting with "en".
case "${MOONPOOL_LANG:-}" in
  en* | EN*) MP_LANG=en ;;
  ?*) MP_LANG=de ;;
  *) case "${LC_ALL:-${LANG:-}}" in en*) MP_LANG=en ;; *) MP_LANG=de ;; esac ;;
esac
export MP_LANG
# t GERMAN ENGLISH: prints the text for the active language (no newline).
t() { if [[ "$MP_LANG" == en ]]; then printf '%s' "$2"; else printf '%s' "$1"; fi; }

say() { printf '%s\n' "$*"; }
step() { printf '\n==> %s\n' "$*"; }
warn() { printf '%s: %s\n' "$(t Warnung Warning)" "$*" >&2; }
die() {
  printf '%s: %s\n' "$(t Fehler Error)" "$*" >&2
  exit 1
}
have() { command -v "$1" >/dev/null 2>&1; }
run() {
  if [[ "$dry" == 1 ]]; then say "[dry-run] $*"; else "$@"; fi
}

# confirm QUESTION: yes with --yes; otherwise asks on the terminal (works under `curl | bash`).
confirm() {
  [[ "$yes" == 1 ]] && return 0
  [[ "$dry" == 1 ]] && { say "[dry-run] $(t Frage Question): $1 → $(t ja yes)"; return 0; }
  local answer=""
  if [[ -r /dev/tty ]] && { printf '%s %s ' "$1" "$(t '[j/N]' '[y/N]')" >/dev/tty; } 2>/dev/null; then
    read -r answer </dev/tty || answer=""
  else
    die "$(t "Keine interaktive Eingabe möglich – mit --yes erneut starten." "No interactive input possible – run again with --yes.")"
  fi
  case "$answer" in j | J | ja | Ja | y | Y | yes) return 0 ;; *) return 1 ;; esac
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --channel) channel="${2-}"; shift 2 ;;
      --channel=*) channel="${1#*=}"; shift ;;
      --agents) agents="${2-}"; shift 2 ;;
      --agents=*) agents="${1#*=}"; shift ;;
      --kit-dir) KIT_DIR="${2-}"; shift 2 ;;
      --kit-dir=*) KIT_DIR="${1#*=}"; shift ;;
      --no-proxy) proxy=0; shift ;;
      --yes | -y) yes=1; shift ;;
      --dry-run) dry=1; shift ;;
      -h | --help) usage; exit 0 ;;
      *) die "$(t "Unbekannte Option: $1 (siehe --help)" "Unknown option: $1 (see --help)")" ;;
    esac
  done
  case "$channel" in release | main) ;; *) die "$(t "--channel muss release oder main sein" "--channel must be release or main")" ;; esac
  case "$(uname -s)" in
    Darwin) platform=darwin ;;
    Linux) platform=linux ;;
    *) die "$(t "Nicht unterstütztes System: $(uname -s) (macOS oder Linux)" "Unsupported system: $(uname -s) (macOS or Linux)")" ;;
  esac
}

# ---- base tools ------------------------------------------------------------------
brew_shellenv() {
  local b
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew /home/linuxbrew/.linuxbrew/bin/brew; do
    if [[ -x "$b" ]]; then
      eval "$("$b" shellenv)"
      return 0
    fi
  done
  return 1
}

node_ok() {
  have node || return 1
  node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>$NODE_MIN_MAJOR||(a===$NODE_MIN_MAJOR&&b>=$NODE_MIN_MINOR)?0:1)"
}

install_clt() {
  if xcode-select -p >/dev/null 2>&1; then
    say "$(t "Xcode Command Line Tools: vorhanden" "Xcode Command Line Tools: present")"
    return 0
  fi
  say "$(t "Xcode Command Line Tools fehlen (Compiler, git; Voraussetzung für Homebrew)." "Xcode Command Line Tools missing (compilers, git; required by Homebrew).")"
  if [[ "$dry" == 1 ]]; then
    say "$(t "[dry-run] xcode-select --install (Apple-Dialog), danach dieses Skript erneut starten" "[dry-run] xcode-select --install (Apple dialog), then run this script again")"
    return 0
  fi
  confirm "$(t "Jetzt installieren (öffnet den Apple-Dialog)?" "Install now (opens the Apple dialog)?")" || die "$(t "Ohne Command Line Tools geht es nicht weiter." "Cannot continue without the Command Line Tools.")"
  xcode-select --install || true
  die "$(t "Bitte die Installation im Apple-Dialog abschließen und dieses Skript danach erneut starten." "Please finish the installation in the Apple dialog and run this script again afterwards.")"
}

install_brew() {
  have brew || brew_shellenv || true
  if have brew; then
    say "Homebrew: $(brew --version | head -n 1)"
    return 0
  fi
  say "$(t "Homebrew fehlt (Paketmanager für Node.js und die meisten Werkzeuge; https://brew.sh)." "Homebrew is missing (package manager for Node.js and most tools; https://brew.sh).")"
  confirm "Homebrew jetzt mit dem offiziellen Installer installieren (fragt nach dem Admin-Passwort)?" ||
    die "$(t "Ohne Homebrew bitte Node.js ≥ $NODE_MIN_MAJOR.$NODE_MIN_MINOR und git selbst installieren und erneut starten." "Without Homebrew, please install Node.js ≥ $NODE_MIN_MAJOR.$NODE_MIN_MINOR and git yourself and run again.")"
  if [[ "$dry" == 1 ]]; then
    # shellcheck disable=SC2016 # printed literally
    say '[dry-run] /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'
    return 0
  fi
  if [[ "$yes" == 1 ]]; then export NONINTERACTIVE=1; fi
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  brew_shellenv || die "$(t "Homebrew wurde installiert, ist aber nicht auffindbar." "Homebrew was installed but cannot be found.")"
  say "$(t "Hinweis: Damit brew in neuen Terminals gefunden wird, die vom Installer angezeigten Zeilen in ~/.zprofile übernehmen." "Note: to find brew in new terminals, add the lines shown by the installer to ~/.zprofile.")"
}

install_node() {
  if node_ok; then
    say "Node.js: $(node --version)"
    return 0
  fi
  have brew || die "$(t "Node.js ≥ $NODE_MIN_MAJOR.$NODE_MIN_MINOR wird benötigt: https://nodejs.org/en/download (oder Homebrew installieren)." "Node.js ≥ $NODE_MIN_MAJOR.$NODE_MIN_MINOR is required: https://nodejs.org/en/download (or install Homebrew).")"
  if have node; then say "$(t "Node.js $(node --version) ist zu alt (benötigt ≥ $NODE_MIN_MAJOR.$NODE_MIN_MINOR)." "Node.js $(node --version) is too old (requires ≥ $NODE_MIN_MAJOR.$NODE_MIN_MINOR).")"; else say "$(t "Node.js fehlt." "Node.js is missing.")"; fi
  confirm "$(t "Node.js über Homebrew installieren bzw. aktualisieren (brew install node)?" "Install or update Node.js via Homebrew (brew install node)?")" || die "$(t "Node.js ≥ $NODE_MIN_MAJOR.$NODE_MIN_MINOR wird benötigt." "Node.js ≥ $NODE_MIN_MAJOR.$NODE_MIN_MINOR is required.")"
  if have node && brew list node >/dev/null 2>&1; then run brew upgrade node; else run brew install node; fi
  [[ "$dry" == 1 ]] || node_ok || die "$(t "Node.js ≥ $NODE_MIN_MAJOR.$NODE_MIN_MINOR nicht gefunden – PATH prüfen (node: $(command -v node || echo fehlt))." "Node.js ≥ $NODE_MIN_MAJOR.$NODE_MIN_MINOR not found – check PATH (node: $(command -v node || echo missing)).")"
}

install_git() {
  if have git; then
    say "git: $(git --version)"
  elif have brew; then
    confirm "$(t "git über Homebrew installieren (brew install git)?" "Install git via Homebrew (brew install git)?")" || die "$(t "git wird benötigt." "git is required.")"
    run brew install git
  else
    die "$(t "git fehlt – über den Paketmanager installieren (z. B. sudo apt install git) und erneut starten." "git is missing – install it with your package manager (e.g. sudo apt install git) and run again.")"
  fi
}

# ---- kit checkout ------------------------------------------------------------------
# Highest tag vX.Y.Z (no prerelease suffix) of the checkout, empty if none.
latest_release_tag() {
  local tags
  tags="$(git -C "$KIT_DIR" tag -l 'v*')"
  { printf '%s\n' "$tags" | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' || true; } |
    sed 's/^v//' | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1 | sed 's/^\(.\)/v\1/'
}

checkout_kit() {
  step "MoonPoolKit → $KIT_DIR"
  if [[ -d "$KIT_DIR/.git" ]]; then
    if [[ -n "$(git -C "$KIT_DIR" status --porcelain)" ]]; then
      die "$(t "$KIT_DIR enthält lokale Änderungen – bitte sichern/zurücksetzen und erneut starten." "$KIT_DIR has local changes – please back them up/reset and run again.")"
    fi
    run git -C "$KIT_DIR" fetch --tags --prune --quiet origin
  elif [[ -e "$KIT_DIR" ]]; then
    die "$(t "$KIT_DIR existiert, ist aber kein git-Checkout." "$KIT_DIR exists but is not a git checkout.")"
  else
    run mkdir -p "$(dirname "$KIT_DIR")"
    run git clone --quiet "$KIT_REPO" "$KIT_DIR"
  fi

  if [[ ! -d "$KIT_DIR/.git" ]]; then
    say "$(t "[dry-run] Kanal $channel auswählen" "[dry-run] select channel $channel")"
    return 0
  fi
  local tag=""
  [[ "$channel" != release ]] || tag="$(latest_release_tag)"
  if [[ -n "$tag" ]]; then
    run git -C "$KIT_DIR" -c advice.detachedHead=false checkout --quiet "$tag"
    say "$(t "Kanal release: $tag" "Channel release: $tag")"
  else
    [[ "$channel" == main ]] || say "$(t "Noch kein Release-Tag – verwende main." "No release tag yet – using main.")"
    run git -C "$KIT_DIR" checkout --quiet main
    run git -C "$KIT_DIR" merge --ff-only --quiet origin/main
    say "$(t "Kanal main: $(git -C "$KIT_DIR" log -1 --format='%h %s' 2>/dev/null || echo '?')" "Channel main: $(git -C "$KIT_DIR" log -1 --format='%h %s' 2>/dev/null || echo '?')")"
  fi
}

# Remembers the channel (and a non-default kit dir) in setup.json for the gateway; other content is kept.
# An unreadable setup.json is copied to setup.json.corrupt-<time> and left alone. Written atomically, 0600.
remember_channel() {
  local file="$CONFIG_DIR/setup.json"
  if [[ "$dry" == 1 ]]; then
    say "[dry-run] $file: channels.kit = $channel"
    return 0
  fi
  mkdir -p "$CONFIG_DIR"
  # shellcheck disable=SC2016 # JavaScript program, single-quoted on purpose
  node -e '
    const fs = require("node:fs");
    const [file, channel, kitDir, defaultDir] = process.argv.slice(1);
    let text = null;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    let s = {};
    if (text !== null) {
      try {
        s = JSON.parse(text);
        if (!s || typeof s !== "object" || Array.isArray(s)) throw new Error("kein JSON-Objekt");
      } catch (e) {
        const copy = `${file}.corrupt-${new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "")}`;
        fs.copyFileSync(file, copy);
        console.error(process.env.MP_LANG === "en"
          ? `Warning: ${file} is unreadable (${e.message}) – left unchanged, copy: ${copy}. Please choose the channel in the MoonPool Gateway.`
          : `Warnung: ${file} ist unlesbar (${e.message}) – unverändert gelassen, Kopie: ${copy}. Kanal bitte im MoonPool Gateway wählen.`);
        process.exit(0);
      }
    }
    s.channels = { ...(s.channels || {}), kit: channel };
    if (kitDir !== defaultDir) s.kit_dir = kitDir;
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
  ' "$file" "$channel" "$KIT_DIR" "$DEFAULT_KIT_DIR"
}

setup_kit() {
  step "$(t "Kit einrichten" "Set up kit")"
  local args=()
  [[ -z "$agents" ]] || args+=(--agents "$agents")
  [[ "$dry" == 0 ]] || args+=(--dry-run)
  if [[ -x "$KIT_DIR/scripts/setup-kit.sh" ]]; then
    "$KIT_DIR/scripts/setup-kit.sh" ${args[@]+"${args[@]}"}
  else
    say "[dry-run] $KIT_DIR/scripts/setup-kit.sh ${args[*]-}"
  fi
}

# ---- MoonPool Gateway (macOS) ------------------------------------------------------------
# install_app_zip URL: unpacks the .app from the zip into ~/Applications. An existing app is moved to
# <name>.app.moonpool.bak first and restored when copying fails.
install_app_zip() {
  local url="$1" tmp app dest bak name
  tmp="$(mktemp -d)"
  say "$(t "Lade $url" "Downloading $url")"
  curl -fsSL -o "$tmp/gateway.zip" "$url"
  ditto -x -k "$tmp/gateway.zip" "$tmp/app"
  app="$(find "$tmp/app" -maxdepth 2 -name '*.app' -type d | head -n 1)"
  [[ -n "$app" ]] || die "$(t "Im Archiv ist keine .app enthalten." "The archive contains no .app.")"
  name="$(basename "$app")"
  dest="$HOME/Applications/$name"
  bak="$dest.moonpool.bak"
  mkdir -p "$HOME/Applications"
  if [[ -e "$dest" ]]; then
    osascript -e "tell application \"${name%.app}\" to quit" >/dev/null 2>&1 || true
    rm -rf "$bak"
    mv "$dest" "$bak"
    say "$(t "Vorherige Version gesichert: $bak" "Previous version backed up: $bak")"
  fi
  if ! ditto "$app" "$dest"; then
    rm -rf "$dest"
    if [[ -e "$bak" ]]; then mv "$bak" "$dest" && say "$(t "Vorherige Version wiederhergestellt." "Previous version restored.")"; fi
    rm -rf "$tmp"
    die "$(t "Installation von $name fehlgeschlagen." "Installation of $name failed.")"
  fi
  rm -rf "$tmp"
  say "$(t "Installiert: $dest" "Installed: $dest")"
  open "$dest" || true
}

install_gateway() {
  if [[ "$platform" == linux ]]; then
    step "MoonPool Gateway"
    say "$(t "Unter Linux gibt es keine Menüleisten-App. Den Gateway als systemd-Dienst einrichten:" "There is no menu bar app on Linux. Set up the gateway as a systemd service:")"
    say "$(t "  scripts/systemd.sh im MoonPool-Quellcode (Zugang beim Betreiber erfragen)." "  scripts/systemd.sh in the MoonPool source (ask the operator for access).")"
    return 0
  fi
  if [[ "$proxy" == 0 ]]; then
    say "$(t "MoonPool Gateway: übersprungen (--no-proxy)" "MoonPool Gateway: skipped (--no-proxy)")"
    return 0
  fi
  step "$(t "MoonPool Gateway (Menüleisten-App)" "MoonPool Gateway (menu bar app)")"
  local url=""
  if [[ -n "${MOONPOOL_PROXY_URL:-}" ]]; then
    url="$MOONPOOL_PROXY_URL"
  elif curl -fsIL -o /dev/null "$PROXY_ASSET_URL" 2>/dev/null; then
    url="$PROXY_ASSET_URL"
  fi
  if [[ -n "$url" ]]; then
    if confirm "MoonPool Gateway aus $url nach ~/Applications installieren?"; then
      if [[ "$dry" == 1 ]]; then say "[dry-run] install $url"; else install_app_zip "$url"; fi
    fi
  elif [[ -n "${MOONPOOL_SOURCE:-}" && -x "$MOONPOOL_SOURCE/scripts/install-mac-app.sh" ]]; then
    if confirm "MoonPool Gateway aus $MOONPOOL_SOURCE bauen und installieren (braucht Xcode)?"; then
      run "$MOONPOOL_SOURCE/scripts/install-mac-app.sh"
    fi
  elif have gh && gh repo view "$SOURCE_REPO" >/dev/null 2>&1; then
    local src="$HOME/dev/MoonPool"
    if confirm "$(t "Kein Release gefunden. MoonPool-Quellcode nach $src klonen und die App bauen (braucht Xcode)?" "No release found. Clone the MoonPool source to $src and build the app (needs Xcode)?")"; then
      [[ -d "$src/.git" ]] || run gh repo clone "$SOURCE_REPO" "$src"
      run "$src/scripts/install-mac-app.sh"
    fi
  else
    say "$(t "Kein MoonPool-Gateway-Release verfügbar (Asset MoonPool-Gateway.zip unter" "No MoonPool Gateway release available (asset MoonPool-Gateway.zip at")"
    say "  https://github.com/benkrebs/MoonPoolKit/releases/latest)."
    say "$(t "Die App gibt es beim Betreiber; alternativ MOONPOOL_PROXY_URL=<zip-URL> oder MOONPOOL_SOURCE=<Checkout> setzen." "Get the app from the operator; alternatively set MOONPOOL_PROXY_URL=<zip URL> or MOONPOOL_SOURCE=<checkout>.")"
  fi
}

main() {
  parse_args "$@"
  say "$(t "MoonPool-Installation ($platform, Kanal $channel)" "MoonPool installation ($platform, channel $channel)")"
  step "$(t "Grundlagen" "Base tools")"
  if [[ "$platform" == darwin ]]; then
    install_clt
    install_brew
  else
    have brew || brew_shellenv || true
  fi
  install_node
  install_git
  checkout_kit
  remember_channel
  setup_kit
  install_gateway
  step "$(t "Fertig" "Done")"
  say "$(t "Weiter im MoonPool Gateway (Menüleiste): Assistent für Agents, Werkzeuge, Secrets und das Koppeln des iPhones." "Continue in the MoonPool Gateway (menu bar): assistant for agents, tools, secrets and pairing the iPhone.")"
  say "$(t "Webseite: https://moonpool.appriff.de" "Website: https://moonpool.appriff.de")"
}

main "$@"
