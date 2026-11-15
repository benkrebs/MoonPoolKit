---
name: testflight-upload
description: Baut eine iOS-App (Xcode/XcodeGen), lädt sie zu App Store Connect hoch und gibt sie für interne TestFlight-Tester frei. Verwenden, wenn der Nutzer einen Build/eine neue Version auf TestFlight bringen, hochladen, an Tester verteilen, „deployen“ oder den Status eines TestFlight-Uploads prüfen will.
---

# App auf TestFlight hochladen

Werkzeug: MCP-Server `testflight-upload` (Tools `testflight_status`, `testflight_upload`, `testflight_distribute`, `testflight_job`, `testflight_jobs`, `testflight_builds`, `testflight_apps`).
Ohne MCP (z. B. in pi) dieselben Schritte per CLI: `testflight-upload <command>` (vom MoonPoolKit nach `~/.local/bin` verlinkt; sonst `node ~/.local/share/moonpool/kit/mcp-servers/testflight-upload/src/cli.ts <command>`).

Ablauf: `xcodegen generate` (falls `project.yml`) → `xcodebuild archive` (Build-Nummer = Zeitstempel `YYYYMMDDHHMM`, Cloud-Signing per API-Key) → `xcodebuild -exportArchive` mit Ziel *upload* → warten, bis App Store Connect den Build verarbeitet hat → Exportkonformität, „Was testen“, interne Gruppe (Standard „Intern“) samt Testern, Build-Freigabe.

## 1. Prüfen

`testflight_status` mit `projectDir` = Root des iOS-Projekts (Repo-Root reicht, `ios/` wird erkannt).
CLI: `testflight-upload status -p <dir>`.

- Endet mit `✓ ready to upload` → weiter.
- `No App Store Connect API key configured` → Zugangsdaten fehlen. Nutzer bitten, sie im MoonPool-Proxy unter *Secrets* einzutragen (`ASC_KEY_ID`, `ASC_ISSUER_ID`, `.p8` → `ASC_PRIVATE_KEY_PATH`; landet in `~/.config/moonpool/secrets.env`), ohne MoonPool in `~/.config/testflight-upload/.env`. Keine Schlüssel erfinden.
- `No App Store Connect app with bundle id …` → App muss zuerst in App Store Connect angelegt werden (Nutzer bitten).
- Mehrere Projekte/Schemes → `scheme`/`projectDir` übergeben oder `testflight-upload init` im Projekt ausführen (schreibt `.testflight.json`).

## 2. Vor dem Upload

- Uncommittete Änderungen? Dem Nutzer sagen, dass der Build den Arbeitsstand enthält. Nicht ungefragt committen.
- „Was testen“-Text (`whatToTest`) aus den Änderungen seit dem letzten Build formulieren: kurz, auf Deutsch, für Tester verständlich (z. B. aus `git log` seit dem letzten Upload-Zeitpunkt aus `testflight_builds`).
- Optional vorher bauen/testen, wenn das Projekt das vorsieht.

## 3. Hochladen

`testflight_upload` mit `projectDir`, `whatToTest` (optional `build`, `scheme`, `group`, `testers`). Antwort: `jobId`.
Der Job läuft im Hintergrund (Archiv + Upload ≈ 3–10 min, Verarbeitung bei Apple 5–30 min).
`testflight_job(jobId)` alle 1–2 Minuten abfragen, bis `state` = `succeeded` oder `failed`. Zwischendurch nichts doppelt starten (`testflight_jobs` zeigt laufende Jobs).

CLI (blockiert bis zum Ende): `testflight-upload upload -p <dir> -m "Was testen"`.

Nur hochladen, ohne auf die Verarbeitung zu warten: `distribute: false` (CLI `--no-distribute`), später `testflight_distribute` mit der Build-Nummer.

## 4. Fehler

`testflight_job` liefert `error` mit den relevanten `error:`-Zeilen und den Pfad zum vollständigen xcodebuild-Log.

| Meldung | Ursache / Lösung |
|---|---|
| `error: … cannot find …`, `Compiling … failed` | Compile-Fehler im Projekt → beheben, erneut hochladen |
| `App icon has an alpha channel` | Icon ohne Transparenz exportieren (`sips -s format jpeg … && sips -s format png …`) oder Nutzer fragen |
| `No signing certificate "iOS Distribution"` bei `exportOnly` | Export ohne Upload braucht ein lokales Distribution-Zertifikat; für TestFlight einfach normal hochladen |
| `bundle version must be higher` / `already been used` | andere (höhere) Build-Nummer übergeben |
| `Build … is INVALID` | Apple-E-Mail/App Store Connect prüfen (fehlende Info.plist-Keys, Privacy-Manifest …) |
| `still PROCESSING after …` | später `testflight_distribute` mit derselben Build-Nummer |

## 5. Abschluss

Kurz melden: App, Version (Build), Gruppe, hinzugefügte/entfernte Tester, Warnungen.

## Regeln

- Nur interne Gruppen; keine externe Beta-Review einreichen.
- Testerliste nicht eigenmächtig ändern; Standard kommt aus den MoonPool-Secrets bzw. der Tool-Config (`TESTFLIGHT_TESTERS`, Modus `exact` entfernt alle anderen aus der Gruppe).
- Schlüssel und `.env` niemals ausgeben, committen oder in andere Repos kopieren.
