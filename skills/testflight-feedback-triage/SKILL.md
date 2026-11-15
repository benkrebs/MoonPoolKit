---
name: testflight-feedback-triage
description: Übernimmt TestFlight-Beta-Feedback (Screenshots mit Kommentaren und Crash-Reports aus App Store Connect) als GitHub-Issues (fix / feature / improvement) in den Backlog des Projekts. Verwenden, wenn der Nutzer Beta-Feedback, TestFlight-Feedback, Tester-Kommentare oder TestFlight-Crashes sichten, analysieren, triagieren oder ins Backlog übernehmen will.
---

# TestFlight-Feedback triagieren

Arbeitet mit dem MCP-Server `asc-beta-feedback` (Tools `project_status`, `list_feedback`, `get_feedback`, `create_issue_from_feedback`, `sync_feedback`, `list_apps`).
Ohne MCP (z. B. in pi) per CLI `asc-feedback` (vom MoonPoolKit nach `~/.local/bin` verlinkt): `asc-feedback doctor`, `asc-feedback list`, `asc-feedback sync -n` / `asc-feedback sync`.

## Voraussetzungen prüfen

1. `project_status` aufrufen (mit `projectDir` = Root des iOS-Projekts, falls nicht das aktuelle Verzeichnis).
   - Fehler „no .asc-feedback.json“ / „app.id or app.bundleId is required“ → im iOS-Projekt `asc-feedback init` ausführen (oder `bundleId` + `repo` als Tool-Parameter übergeben).
   - Fehler zu `ASC_KEY_ID` / Private Key → Nutzer bitten, die Zugangsdaten im MoonPool-Proxy unter *Secrets* einzutragen (`~/.config/moonpool/secrets.env`; ohne MoonPool `~/.config/asc-feedback/.env`, siehe README des Servers). Keine Schlüssel erfinden.
2. Ausgabe kurz bestätigen: App, Repo, Projekt + Backlog-Spalte. Warnungen (kein Projekt, keine Backlog-Option) dem Nutzer nennen.

## Modus wählen

- **Interaktiv (Standard, beste Qualität):** du triagierst selbst, Item für Item.
- **Automatisch:** Nutzer will „alles einfach importieren“ → `sync_feedback` erst mit `dryRun: true`, Ergebnis zeigen, nach Bestätigung mit `dryRun: false`.

## Interaktive Triage

1. `list_feedback` (`onlyNew: true`). Leere Liste → fertig.
2. Für jedes Item `get_feedback(kind, id)`. Die Antwort enthält Metadaten, Kommentar, Screenshots als Bilder, ggf. den geparsten Crash-Report, die offenen Beta-Feedback-Issues und die verbindlichen **Triage-Richtlinien** — diese befolgen.
3. Entscheiden:
   - `type`: `fix` (kaputt, inkl. jedem Crash) · `feature` (neue Fähigkeit) · `improvement` (funktioniert, aber besser machbar) · `null` (nicht umsetzbar: Lob, Test, leer)
   - Titel/Texte in der konfigurierten Sprache, konkret, ohne Tester-Daten
   - Screenshot genau ansehen: welcher Screen, welches Element, was ist falsch
   - Gleiches Problem wie ein offenes Issue bzw. Hinweis „Same crash signature as existing issue“ → `duplicateOf` setzen
4. `create_issue_from_feedback` mit `triage` aufrufen. Bei Unsicherheit über Typ oder Duplikat: Nutzer kurz fragen statt raten.
5. Abschluss: Tabelle `Feedback → Aktion → Issue (Link)` und Hinweis auf Warnungen.

## Regeln

- Nie Feedback in App Store Connect löschen.
- Keine E-Mail-Adressen oder Namen von Testern in Issues schreiben.
- Pro Feedback höchstens ein neues Issue; mehrere Probleme in einem Kommentar → das wichtigste als Issue, die übrigen im Summary erwähnen und den Nutzer fragen, ob sie getrennt werden sollen.
