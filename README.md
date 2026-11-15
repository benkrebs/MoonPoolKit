# MoonPoolKit

Werkzeugkasten für **MoonPool** – Coding-Agents in herdr-Sitzungen, gesteuert von iPhone und Apple Watch über einen
Gateway auf deinem Rechner. Das Kit enthält die eigenen Werkzeuge, Skills, Agents und Skripte, die der MoonPool-Proxy
(„MoonPool Gateway“, Menüleisten-App) per git installiert und aktuell hält, sowie den Katalog der fremden Werkzeuge,
die MoonPool aus deren Originalquellen installiert.

Webseite: **https://moonpool.appriff.de** · Lizenz: [MIT](LICENSE) · Fremdkomponenten: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

## Bestandteile

| Pfad | Inhalt |
|---|---|
| [`mcp-servers/asc-beta-feedback`](mcp-servers/asc-beta-feedback/README.md) | CLI `asc-feedback` + MCP-Server: TestFlight-Feedback und Crashes → GitHub-Issues im Projekt-Backlog |
| [`mcp-servers/testflight-upload`](mcp-servers/testflight-upload/README.md) | CLI `testflight-upload` + MCP-Server: Xcode-App archivieren, hochladen, an interne TestFlight-Tester verteilen |
| [`skills/`](skills/README.md) | Skills `testflight-upload`, `testflight-feedback-triage` (Agent-Skills-Format) |
| [`agents/`](agents/README.md) | Subagents `testflight-uploader`, `beta-feedback-triager` |
| [`prompts/`](prompts/README.md) | Prompt-Vorlagen (z. B. Feedback-Klassifikation, zur Laufzeit geladen) |
| [`profiles/omp`](profiles/omp/README.md) | Optionales omp-Profil (System-Anweisungen, Hintergrund-Reviewer) |
| [`catalog/tools.json`](catalog/tools.json) | Katalog fremder Werkzeuge (Installation, Updates, Homepage, Lizenz), Schema: [`catalog/schema.json`](catalog/schema.json) |
| [`kit.json`](kit.json) | Manifest der eigenen Bausteine (Pakete, Bins, MCP-Server, Skills, Agents, Skripte) |
| `scripts/` | `install.sh` (Bootstrap), `setup-kit.sh`, `register-agents.sh`, `new-project.sh` |
| `templates/project/` | Vorlagen für neue Projekte (base, ios, web) |
| `relay/` | Push-Relay mit Ende-zu-Ende-Verschlüsselung (Docker/Coolify) |

Fremde Werkzeuge (herdr, Node.js, Coding-Agents, Ghostty, Container-Laufzeiten …) werden **nicht mitgeliefert**,
sondern aus der jeweiligen Originalquelle installiert; ihre Bedingungen gelten (Hinweise im Katalog und im Proxy).

## Installation

**Empfohlen: über den MoonPool-Proxy.** Die Menüleisten-App führt durch die Einrichtung (Agents, Werkzeuge, Kit,
Schlüssel, iPhone koppeln) und installiert das Kit nach `~/.local/share/moonpool/kit`.

> **Stand:** Das Repo ist bis zur Namensprüfung privat; die `install.sh`-URL und Release-Downloads funktionieren
> erst danach. Ein Proxy-Release-Asset (`MoonPool-Gateway.zip`) gibt es noch nicht.

**Per Terminal** (macOS oder Linux):

```bash
curl -fsSL https://moonpool.appriff.de/install.sh | bash
# ohne Rückfragen, mit Agents:
curl -fsSL https://moonpool.appriff.de/install.sh | bash -s -- --yes --agents omp,claude
```

`install.sh` prüft Xcode Command Line Tools, Homebrew, Node.js ≥ 23.6 und git und installiert Fehlendes nach
Rückfrage (macOS; unter Linux müssen Node.js und git vorhanden sein, außer Homebrew ist installiert), klont das Kit
und ruft `setup-kit.sh` auf. Den MoonPool Gateway installiert es unter macOS nur, wenn ein Release-Asset
`MoonPool-Gateway.zip`, `MOONPOOL_PROXY_URL` oder ein berechtigter MoonPool-Checkout verfügbar ist – sonst gibt es
einen Hinweis. Unter Linux richtet das Skript den Gateway nicht ein, sondern zeigt die manuellen Schritte
(systemd-Dienst aus dem MoonPool-Quellcode). Optionen: `--channel release|main`, `--agents`, `--kit-dir`,
`--no-proxy`, `--yes`, `--dry-run`.

**Aus einem Checkout:**

```bash
git clone https://github.com/benkrebs/MoonPoolKit.git ~/.local/share/moonpool/kit
~/.local/share/moonpool/kit/scripts/setup-kit.sh --agents omp,claude [--remote-mcp notion] [--profile omp] [--dry-run]
```

`setup-kit.sh` installiert die npm-Abhängigkeiten (`npm ci --omit=dev`), verlinkt `asc-feedback` und
`testflight-upload` nach `~/.local/bin` (`--bin-dir`) und registriert alles bei den gewählten Agents. Die letzte
Ausgabezeile ist `MOONPOOL_RESULT {json}`. Alle Skripte sind idempotent.

## Kanäle und Updates

| Kanal | Stand | Für wen |
|---|---|---|
| `release` (Standard) | höchstes Tag `vX.Y.Z` | alle |
| `main` | Zwischenstände seit dem letzten Release | wer neue Funktionen früh testen will |

Der Proxy zeigt an, ob ein neues Release oder nur Zwischenstände auf `main` vorliegen, und aktualisiert per git
(`git fetch` → Tag bzw. `main` → `setup-kit.sh`). Lokale Änderungen im Checkout blockieren Updates.

## Schlüssel (Secrets)

Zugangsdaten trägst du im Proxy (*Einstellungen… → Schlüssel*) oder in der iOS-App (*Mac verwalten → Schlüssel*) ein. Sie liegen in
`~/.config/moonpool/secrets.env` (0600, `KEY=VALUE`, Override `MOONPOOL_SECRETS_FILE`), Schlüsseldateien in
`~/.config/moonpool/keys/`. Die Kit-Werkzeuge lesen in dieser Reihenfolge: Umgebungsvariablen →
`secrets.env` → tool-eigene `.env` (`~/.config/asc-feedback/.env`, `~/.config/testflight-upload/.env`).
Wichtige Schlüssel: `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_PRIVATE_KEY_PATH`, `TESTFLIGHT_*`, optional
`ANTHROPIC_API_KEY`, `GITHUB_TOKEN` (sonst `gh auth token`). Fremde Dienste nutzt du immer mit deinem eigenen Konto.

## Agents

`register-agents.sh --agents <liste>` (von `setup-kit.sh` aufgerufen) registriert Skills, Agents und MCP-Server nach
der Doku des jeweiligen Agents und richtet die herdr-Integration ein (`herdr integration install <agent>`).
Einträge gleichen Namens werden ersetzt; `--uninstall` entfernt nur, was ins Kit zeigt.

| Agent | Skills | Agents | MCP-Server | herdr |
|---|---|---|---|---|
| Claude Code (`claude`) | `~/.claude/skills` | `~/.claude/agents` | `claude mcp add --scope user` | ✓ |
| Codex (`codex`) | `~/.agents/skills` | – | `codex mcp add` | ✓ |
| omp (`omp`) | `~/.omp/agent/skills` | `~/.omp/agent/agents` | `~/.omp/agent/mcp.json` | ✓ |
| pi (`pi`) | `~/.agents/skills` | – (pi hat keine Subagents) | `~/.pi/agent/mcp.json` | ✓ |
| Gemini CLI (`gemini`) | `~/.agents/skills` | – | `gemini mcp add --scope user` | – |
| OpenCode (`opencode`) | `~/.agents/skills` | – | `~/.config/opencode/opencode.json(c)` → `mcp.servers` | ✓ |

Optionale Remote-MCP-Server (z. B. Notion) nur mit `--remote-mcp notion`; die Anmeldung erfolgt im jeweiligen Agent.
Für omp, pi und OpenCode empfiehlt das Kit keine Anmeldung mit Abos anderer Anbieter – verwende die Konten bzw.
API-Schlüssel, die der jeweilige Anbieter für Drittprogramme vorsieht.

## Entwicklung

```bash
npm install
npm test && npm run typecheck && npm run lint:sh
```

Node.js ≥ 23.6 führt TypeScript direkt aus (kein Build). Mehr in [CONTRIBUTING.md](CONTRIBUTING.md),
Sicherheit und Lieferkette in [SECURITY.md](SECURITY.md), Änderungen in [CHANGELOG.md](CHANGELOG.md).

---

## English

MoonPoolKit is the public toolkit behind **MoonPool** (coding agents in herdr sessions, driven from iPhone and Apple
Watch through a gateway on your computer). It contains MoonPool's own tools – `asc-feedback` (TestFlight feedback →
GitHub issues) and `testflight-upload` (archive, upload and distribute iOS builds), both as CLI and MCP server –
plus skills, subagents, an optional omp profile, the setup scripts, the push relay and a catalog of
third-party tools that MoonPool installs from their original sources (never bundled).

- **Install:** via the MoonPool Gateway menu bar app (recommended) or
  `curl -fsSL https://moonpool.appriff.de/install.sh | bash`. The kit lives in `~/.local/share/moonpool/kit`.
- **Channels:** `release` follows the highest `vX.Y.Z` tag, `main` gets development snapshots.
- **Secrets:** entered in the gateway, stored in `~/.config/moonpool/secrets.env` (precedence: environment →
  `secrets.env` → tool-specific `.env`).
- **Agents:** `scripts/register-agents.sh` registers skills, agents and MCP servers with Claude Code, Codex, omp, pi,
  Gemini CLI and OpenCode and installs the herdr integrations.
- Licensed under [MIT](LICENSE); third-party components: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md);
  website: https://moonpool.appriff.de
