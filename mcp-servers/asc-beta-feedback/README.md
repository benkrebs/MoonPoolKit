# asc-beta-feedback

**Deutsch** · [English](README.en.md)

Übernimmt TestFlight-Beta-Feedback in die Entwicklung: Screenshots mit Kommentaren und Crash-Reports aus App Store Connect werden analysiert und als GitHub-Issues (**fix** / **feature** / **improvement**) angelegt. Hat das Repo ein GitHub-Project, landen sie dort in der **Backlog**-Spalte.

Läuft als **MCP-Server** (Claude Code & Co. triagieren interaktiv) und als **CLI** (`asc-feedback sync`, z. B. per Cron/GitHub Action). Funktioniert mit jedem iOS-Projekt: pro Projekt eine kleine `.asc-feedback.json`, die Zugangsdaten liegen global.

```
App Store Connect API                 Analyse                         GitHub
─────────────────────                 ───────                         ──────
betaFeedbackScreenshotSubmissions ─┐  Claude (Vision, Tool-Use)       Issue + Labels (+ Issue-Type)
betaFeedbackCrashSubmissions ──────┼─ oder Keyword-Heuristik ───────► Screenshots/Crash-Log → Asset-Branch
  └─ crashLog (Parser + Signatur) ─┘  Duplikat-Erkennung              Project v2 → Status „Backlog“
```

## Einrichtung (einmalig)

Mit MoonPool installiert `scripts/setup-kit.sh` das Tool: CLI `asc-feedback` in `~/.local/bin`, MCP-Server, Skill und Agent für die gewählten Coding-Agents.

1. **App Store Connect API-Key** anlegen: App Store Connect → Benutzer und Zugriff → Integrationen → App Store Connect API → Team-Schlüssel (Rolle *App Manager* oder *Developer*).
2. **Zugangsdaten** im MoonPool-Proxy unter *Secrets* eintragen (`ASC_KEY_ID`, `ASC_ISSUER_ID`, `.p8` hochladen → `ASC_PRIVATE_KEY_PATH`). Sie landen in `~/.config/moonpool/secrets.env`.
   Ohne MoonPool: `~/.config/asc-feedback/.env` (Vorlage: [`examples/env.example`](examples/env.example)):
   ```bash
   mkdir -p ~/.config/asc-feedback && cp examples/env.example ~/.config/asc-feedback/.env && $EDITOR ~/.config/asc-feedback/.env
   ```
   Reihenfolge (erster Treffer gewinnt): Umgebungsvariablen → `ASC_FEEDBACK_ENV_FILE` → `~/.config/moonpool/secrets.env` (bzw. `MOONPOOL_SECRETS_FILE`) → `~/.config/asc-feedback/.env`. Den privaten Schlüssel (`ASC_PRIVATE_KEY_PATH`, Alias `ASC_KEY_PATH`, oder `ASC_PRIVATE_KEY`) liefert immer nur die erste Quelle, die einen davon setzt. Ohne Pfad wird `AuthKey_<ID>.p8` in `~/.config/moonpool/keys/`, `~/.appstoreconnect/private_keys/` und `~/.private_keys/` gesucht.
3. **GitHub**: `gh auth login` reicht (Scopes `repo`, `project`; ggf. `gh auth refresh -s project`). Alternativ `GITHUB_TOKEN`.
4. Optional **`ANTHROPIC_API_KEY`** für die KI-Analyse im CLI/Sync-Modus. Ohne Key wird eine Keyword-Heuristik genutzt; im MCP-Modus analysiert ohnehin der aufrufende Agent.
5. Ohne MoonPool CLI global verfügbar machen: `scripts/setup-kit.sh` im Kit oder `cd mcp-servers/asc-beta-feedback && npm link`

## Pro iOS-Projekt

```bash
cd ~/dev/MyiOSApp
asc-feedback init      # erkennt Bundle-ID (Xcode/XcodeGen/Tuist) und GitHub-Repo → .asc-feedback.json
asc-feedback doctor    # prüft ASC-Zugang, App, Repo, Project + Backlog-Spalte, Analyse
asc-feedback list      # Feedback mit Status (NEW / #Issue / skipped)
asc-feedback sync -n   # Vorschau
asc-feedback sync      # Issues anlegen
asc-feedback delete --imported   # übernommenes Feedback in App Store Connect löschen (nur mit Issue; --id <id>, -n)
```

Ohne Bin-Link: `node ~/.local/share/moonpool/kit/mcp-servers/asc-beta-feedback/src/cli.ts <command>`.

Die CLI-Ausgabe ist standardmäßig deutsch, englisch mit `MOONPOOL_LANG=en` bzw. englischem `LANG`/`LC_ALL`; MCP-Ergebnisse bleiben englisch.

### MCP-Server für Coding-Agents

```bash
# Skills, Agents und MCP-Server für die gewählten Agents registrieren (Claude Code, Codex, omp, Gemini CLI, OpenCode, pi)
~/.local/share/moonpool/kit/scripts/register-agents.sh --agents claude,omp
# oder nur Claude Code, manuell (der Server nutzt das jeweilige Arbeitsverzeichnis als iOS-Projekt)
claude mcp add --scope user asc-beta-feedback -- node ~/.local/share/moonpool/kit/mcp-servers/asc-beta-feedback/src/server.ts
```

Danach im iOS-Projekt z. B. „Übernimm das neue TestFlight-Feedback ins Backlog“ (Skill `testflight-feedback-triage`) oder den Subagent `beta-feedback-triager` beauftragen.

| Tool | Zweck |
|---|---|
| `project_status` | aufgelöste App, Repo, Project/Backlog-Spalte, Analyse |
| `list_feedback` | neues Feedback (oder alles mit `onlyNew: false`) |
| `get_feedback` | ein Item inkl. Screenshots (als Bilder), Crash-Analyse, offenen Issues, Triage-Richtlinien |
| `create_issue_from_feedback` | Issue aus der Triage des Agents anlegen / als Vorkommen anhängen / als nicht umsetzbar markieren |
| `sync_feedback` | vollautomatischer Lauf (wie CLI `sync`) |
| `list_apps` | Apps des ASC-Teams |

Alle Tools akzeptieren `projectDir` sowie `bundleId`/`repo` als Override (dann ist keine Config-Datei nötig).

### Automatisch per GitHub Action

[`examples/github-workflow.yml`](examples/github-workflow.yml) ins iOS-Repo kopieren und Secrets `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_PRIVATE_KEY` (Inhalt der .p8), `ANTHROPIC_API_KEY`, `PROJECTS_TOKEN` setzen.

## Verhalten

- **Klassifikation**: Prompt [`prompts/beta-feedback/classify-feedback.md`](../../prompts/beta-feedback/classify-feedback.md) (pro Projekt per `analysis.promptFile` überschreibbar). Claude bekommt Kommentar, Metadaten, Screenshots und Crash-Auszug und antwortet strukturiert (Typ, Titel, Summary, Repro-Schritte, Erwartet/Tatsächlich, Schweregrad, Bereich, Duplikat).
- **Crashes** werden über eine Signatur (Exception-Typ + oberste App-Frames, ohne Adressen/Zeilennummern) gruppiert: gleiche Crashes landen als weiteres Vorkommen im bestehenden Issue statt als neues Issue. Bei geschlossenen Issues gibt es einen Regressions-Kommentar.
- **Duplikate** bei Screenshot-Feedback erkennt das Modell anhand der offenen Beta-Feedback-Issues → Vorkommen + Kommentar mit dem neuen Tester-Kommentar/Screenshot.
- **Idempotenz** ohne Datenbank: jedes Issue trägt unsichtbare Marker (`<!-- asc-feedback:… -->`). Bereits importiertes Feedback wird übersprungen; als „nicht umsetzbar“ bewertetes Feedback wird lokal in `~/.cache/asc-feedback/` vermerkt.
- **Screenshots** laufen bei Apple ab, deshalb werden sie (und vollständige Crash-Logs) auf den verwaisten Branch `beta-feedback-assets` des Repos committet und im Issue eingebettet (`github.screenshots`: `upload` | `link` | `none`).
- **Project**: explizit über `github.project.owner/number`, sonst automatisch das mit dem Repo verknüpfte Project (bzw. ein Project mit dem Repo-Namen). Status-Feld/-Wert konfigurierbar (Standard `Status` = `Backlog`, auch „📋 Backlog“ wird gefunden). `"project": false` deaktiviert das.
- **Datenschutz**: Tester-E-Mails kommen nur mit `feedback.includeTesterEmail: true` ins Issue.

Vollständige Konfiguration: [`examples/asc-feedback.json`](examples/asc-feedback.json) · Schema: [`src/config.ts`](src/config.ts).

## Entwicklung

```bash
npm test          # Unit- + E2E-Tests gegen gemockte ASC-/GitHub-/Anthropic-APIs
npm run typecheck
```

| Datei | Inhalt |
|---|---|
| `src/asc.ts` | App Store Connect Client (ES256-JWT, Paging, Feedback, Crash-Logs, Builds) |
| `src/crash.ts` | Crash-Log-Parser (.crash-Text und .ips-JSON), Signatur |
| `src/analyze.ts` | Analyzer-Interface, Anthropic (Tool-Use + Vision), Heuristik |
| `src/github.ts` / `src/project.ts` | Issues, Labels, Asset-Branch / Projects v2 Backlog |
| `src/render.ts` | Issue-Body, Marker, Vorkommen |
| `src/pipeline.ts` | Orchestrierung (`sync`, `importFeedback`) |
| `src/cli.ts` / `src/server.ts` | CLI / MCP-Server |
