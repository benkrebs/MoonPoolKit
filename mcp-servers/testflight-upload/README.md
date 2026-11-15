# testflight-upload

**Deutsch** · [English](README.en.md)

Bringt iOS-Apps vollautomatisch auf TestFlight: archivieren, zu App Store Connect hochladen, Verarbeitung abwarten und für die interne Testergruppe freigeben. Verallgemeinert den Ablauf aus MoonPool (`ios/TestFlight/upload.sh` + `testflight.mjs`) für jedes Xcode-/XcodeGen-Projekt.

Läuft als **MCP-Server** (Agents starten Uploads als Hintergrund-Job und fragen den Status ab) und als **CLI**.

```
xcodegen generate (bei project.yml) ─► xcodebuild archive ─► xcodebuild -exportArchive ─► App Store Connect API
  Icon-Check (kein Alpha)               CURRENT_PROJECT_VERSION   destination=upload        Verarbeitung abwarten (VALID)
                                        Cloud-Signing per API-Key method=app-store-connect  Exportkonformität, „Was testen“
                                                                                            interne Gruppe + Tester, Build-Zugriff
```

## Einrichtung

Mit MoonPool installiert `scripts/setup-kit.sh` das Tool (CLI `testflight-upload` in `~/.local/bin`, MCP-Server, Skill, Agent). Zugangsdaten im MoonPool-Proxy unter *Secrets* eintragen: `ASC_KEY_ID`, `ASC_ISSUER_ID`, `.p8` hochladen (→ `ASC_PRIVATE_KEY_PATH`), optional `TESTFLIGHT_TEAM_ID`, `TESTFLIGHT_GROUP`, `TESTFLIGHT_TESTERS`, `TESTFLIGHT_TESTER_MODE`. Der Proxy schreibt sie nach `~/.config/moonpool/secrets.env`.

Ohne MoonPool liegen die Zugangsdaten in `~/.config/testflight-upload/` (bzw. `TESTFLIGHT_CONFIG_DIR`):

```
~/.config/testflight-upload/.env                 ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH=keys/AuthKey_<ID>.p8, TESTFLIGHT_*
~/.config/testflight-upload/keys/AuthKey_<ID>.p8 App Store Connect API-Key (Team-Schlüssel, Rolle Admin für Cloud-Signing)
```

Vorlage: [`examples/env.example`](examples/env.example). Reihenfolge (erster Treffer gewinnt): Umgebungsvariablen → `TESTFLIGHT_ENV_FILE` → `~/.config/moonpool/secrets.env` (bzw. `MOONPOOL_SECRETS_FILE`) → `~/.config/testflight-upload/.env` → Legacy `<paket>/config/.env` → `~/.appconnect` (`keyID.md`, `issuerID.md`, `AuthKey_*.p8`). `ASC_PRIVATE_KEY_PATH` ist ein Alias zu `ASC_KEY_PATH`; der private Schlüssel (`ASC_KEY_PATH`/`ASC_PRIVATE_KEY_PATH`/`ASC_PRIVATE_KEY`) kommt immer aus der ersten Quelle, die einen davon setzt. Ohne Pfad wird `AuthKey_<ID>.p8` in `keys/` der Tool-Config, `~/.config/moonpool/keys/`, `~/.appconnect`, `~/.appstoreconnect/private_keys` und `~/.private_keys` gesucht. Relative `*_PATH`-Werte gelten relativ zur definierenden Datei.

Für die gewählten Agents registrieren (MCP-Server, Skill `testflight-upload`, Agent `testflight-uploader`):

```bash
~/.local/share/moonpool/kit/scripts/register-agents.sh --agents claude,codex,omp
```

Voraussetzungen: Xcode (eingeloggt muss niemand sein, der API-Key genügt), `xcodegen` bei `project.yml`, App bereits in App Store Connect angelegt.

## CLI

```bash
# Befehl `testflight-upload` (setup-kit.sh verlinkt ihn nach ~/.local/bin; sonst: npm link im Paket)

testflight-upload status   -p ~/dev/MyApp         # Projekt, Scheme, Bundle-ID, Team, API-Key, App, letzte Builds, Gruppe
testflight-upload upload   -p ~/dev/MyApp -m "Neuer Login-Screen"   # alles in einem Rutsch
testflight-upload upload   --no-distribute         # nur hochladen
testflight-upload distribute 202611111456 -m "…"  # bereits hochgeladenen Build freigeben
testflight-upload builds | apps | init | jobs | job <id>
```

`-p` darf das Repo-Root sein; das Xcode-Projekt wird dort, in `ios/`/`app/` oder in einem einzelnen Unterordner gefunden. Scheme (gleichnamig zum Projekt bzw. erstes App-Scheme), Bundle-ID, Team und Version kommen aus `xcodebuild -showBuildSettings`. Build-Nummer: Zeitstempel `YYYYMMDDHHMM` oder `-b <n>`. Archive/Logs: `~/.cache/testflight-upload/builds/<scheme>/<build>/`.

Die CLI-Ausgabe ist standardmäßig deutsch, englisch mit `MOONPOOL_LANG=en` bzw. englischem `LANG`/`LC_ALL`; MCP-Ergebnisse bleiben englisch.

Abweichungen pro Projekt in `.testflight.json` (`testflight-upload init` schreibt sie, Schema: [`src/config.ts`](src/config.ts), Beispiel: [`examples/testflight.json`](examples/testflight.json)).

`--export-only` erzeugt nur die `.ipa` – dafür muss ein Apple-Distribution-Zertifikat lokal im Schlüsselbund liegen; Cloud-Signing per API-Key funktioniert nur beim Upload.

## MCP-Server

| Tool | Zweck |
|---|---|
| `testflight_status` | Diagnose: alles, was ein Upload braucht, mit konkreten Problemen |
| `testflight_upload` | Upload-Pipeline als Hintergrund-Job starten → `jobId` |
| `testflight_distribute` | bereits hochgeladenen Build abwarten + freigeben (Job) |
| `testflight_job` / `testflight_jobs` | Status, Ergebnis/Fehler, Log-Ende eines Jobs / letzte Jobs |
| `testflight_builds` | letzte Builds der App mit Verarbeitungsstatus |
| `testflight_apps` | Apps des Teams |

Jobs laufen als losgelöste Prozesse (`~/.cache/testflight-upload/jobs/`) und überleben einen Neustart des MCP-Servers. `projectDir` ist optional (Standard: Arbeitsverzeichnis des Agents bzw. `TESTFLIGHT_PROJECT_DIR`).

## Entwicklung

```bash
npm test          # Unit- + E2E-Tests (gemocktes xcodebuild und App Store Connect, MCP über stdio)
npm run typecheck
```

| Datei | Inhalt |
|---|---|
| `src/config.ts` | Env-Dateien, API-Key-Auflösung, `.testflight.json`-Schema, TestFlight-Defaults |
| `src/project.ts` | Xcode-Projekt, Scheme, Build-Settings, App-Icons finden |
| `src/build.ts` | ExportOptions.plist, Icon-Check, archive + export/upload |
| `src/asc.ts` | App Store Connect Client (ES256-JWT, Builds, Gruppen, Tester) |
| `src/distribute.ts` | Verarbeitung abwarten, Exportkonformität, „Was testen“, Gruppe/Tester |
| `src/pipeline.ts` / `src/status.ts` | Orchestrierung / Diagnose |
| `src/jobs.ts` | Hintergrund-Jobs für den MCP-Server |
| `src/cli.ts` / `src/server.ts` | CLI / MCP-Server |
