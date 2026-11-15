# {{NAME}} – Hinweise für Coding-Agents

Gilt für alle Agents (Claude Code, Codex, omp, pi, Gemini CLI, OpenCode). `CLAUDE.md` ist ein Symlink auf diese Datei.

Repository: `{{OWNER}}/{{NAME}}` · Vorlage: `{{TEMPLATE}}`

## Entwicklungs-Workflow
1. **Aufgaben sind GitHub-Issues** im Project-Board des Repos.
   Spalten: **Backlog → Ready → In progress → In review → Done**.
   - Neue Aufgaben als Issue anlegen (`gh issue create --label feature`) und dem Board zuordnen.
     Labels: `fix`, `feature`, `improvement`, `beta-feedback` (aus TestFlight-Feedback).
   - Beim Start auf **In progress** setzen, mit fertigem Stand/offenem PR auf **In review**,
     nach Merge bzw. Abschluss auf **Done**.
   - Commits und PRs referenzieren das Issue (`Fixes #12`).
2. **Fortschrittslog** `.omp/PROGRESS.md` (lokal, nicht versioniert) bei mehrschrittigen Aufgaben führen
   und nach jedem Teilschritt aktualisieren:
   ```markdown
   ### Current Progress State
   - **Goal:** …
   - **Active Task:** …
   - **Completed:**
     - [x] …
   - **Remaining Blockers / Next Steps:**
     - [ ] …
   ```
   Tritt ein Fehler auf: anhalten, Log aktualisieren, Fehler beheben, dann weiter.
3. **Tests vor Abschluss:** Eine Aufgabe ist erst fertig, wenn Build und Tests lokal grün sind
   (Befehle unten bzw. im README). Neue Funktionen bekommen Tests, Fehlerbehebungen nach Möglichkeit einen Regressionstest.
4. Kleine, fokussierte Commits. Keine Secrets committen (`.env`, `*.p8`, Tokens).

## Werkzeuge aus MoonPoolKit
- **TestFlight-Upload** (iOS): Skill `testflight-upload` bzw. MCP-Server `testflight-upload`;
  CLI `testflight-upload status -p .` und `testflight-upload upload -p . -m "Was testen"`. Projektdatei `.testflight.json`.
- **Beta-Feedback → Issues** (iOS): Skill `testflight-feedback-triage` bzw. MCP-Server `asc-beta-feedback`;
  CLI `asc-feedback list` und `asc-feedback sync --dry-run`. Feedback wird zum Issue mit Label `beta-feedback`
  in der Spalte Backlog. Projektdatei `.asc-feedback.json`.
- Zugangsdaten liegen zentral in `~/.config/moonpool/secrets.env` (im MoonPool Gateway pflegbar) – nie ins Repo kopieren.
