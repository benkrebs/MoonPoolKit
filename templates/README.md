# Vorlagen

**Deutsch** · [English](README.en.md)

`templates/project/` enthält die Projektvorlagen für [`scripts/new-project.sh`](../scripts/new-project.sh).

| Vorlage | Inhalt |
|---|---|
| `base` | `AGENTS.md` (Workflow: Issues im Project-Board, `.omp/PROGRESS.md`, Tests vor Abschluss, TestFlight-/Feedback-Skills), `README.md`, `.gitignore`. Wird immer angewendet; `CLAUDE.md` legt das Skript als Symlink auf `AGENTS.md` an. |
| `ios` | SwiftUI-App mit XcodeGen (`project.yml`, iOS 17+, App-Icon ohne Alphakanal, `ITSAppUsesNonExemptEncryption = NO`), Test-Target (Swift Testing), `.asc-feedback.json`, `.testflight.json`. |
| `web` | Node-Dienst ohne Abhängigkeiten mit `/health`, Tests, `Dockerfile`, `docker-compose.yml` für Coolify (Host-Port per `WEB_BIND_ADDRESS`/`WEB_PORT` für einen externen nginx, Healthcheck). |

Regeln beim Kopieren (erst `base`, dann die gewählte Vorlage):
- `_gitignore` wird zu `.gitignore`; `<datei>.append` wird an `<datei>` aus `base` angehängt, sonst überschreibt eine Datei gleichen Namens.
- `<datei>@en` ersetzt `<datei>`, wenn die Skripte auf Englisch laufen (`MOONPOOL_LANG=en` bzw. englisches `LANG`); ohne Variante bleibt die deutsche Datei.
- Platzhalter in Textdateien: `{{NAME}}`, `{{OWNER}}`, `{{YEAR}}`, `{{TEMPLATE}}`, `{{BUNDLE_ID}}`, `{{TEAM_ID}}`,
  `{{MODULE}}` (Swift-Modulname aus dem Namen), `{{PACKAGE}}` (npm-Paketname). Binärdateien bleiben unverändert.

Beispiel:
```sh
scripts/new-project.sh --name MeineApp --template ios --bundle-id de.example.meineapp --private
```
