# Changelog

**Deutsch** · [English](CHANGELOG.en.md)

Alle nennenswerten Änderungen. Format nach [Keep a Changelog](https://keepachangelog.com/de/1.1.0/), Versionen nach [SemVer](https://semver.org/lang/de/).
Releases sind git-Tags `vX.Y.Z`; alles auf `main` danach sind Zwischenstände.

## [Unreleased]

### Neu
- Hermes Agent im Werkzeug-Katalog (Installation, Update, herdr-Integration); `setup-kit.sh` und `register-agents.sh` registrieren Skills und MCP-Server auch bei Hermes.

## [0.6.0] – 2026-12-21

Ab dieser Version tragen Kit, Gateway, Mac-App, iOS-/Watch-App und MoonPool Web dieselbe Versionsnummer.

### Neu
- MoonPool Gateway 0.6.0 (`MoonPool-Gateway.zip`) und MoonPool-App 0.6.0; die App zeigt Mermaid-Diagramme in Markdown und hat einen visuellen Markdown-Editor.

### Behoben
- `testflight-upload`: Eine leere Testerliste (`testers: []`) lässt die Gruppe jetzt wirklich unverändert, statt auf die konfigurierte Liste zurückzufallen; neue CLI-Option `--no-testers`.

## [0.4.1] – 2026-12-21

### Neu
- `~/.config/moonpool/external-entries`: Skills, Agents, MCP-Server und CLI-Links, deren Namen hier stehen, verwaltest du selbst – `setup-kit.sh` und `register-agents.sh` ersetzen sie bei Installation und Update nicht mehr.

## [0.4.0] – 2026-12-10

### Neu
- Snippets geteilt: MoonPool Web nutzt die Snippet-Bibliothek des Gateways – dieselben Snippets wie in der iOS-App und im Mac-Programm, Änderungen erscheinen sofort überall; bisher nur im Browser gespeicherte Snippets werden beim ersten Verbinden übernommen.
- MoonPool Web: Mausrad scrollt den Verlauf eines Panes (Hinweis „N Zeilen zurück“, jede Eingabe springt ans Ende, ⇧PageUp/⇧PageDown); Eingabe auch im Textmodus; Snippet-Button direkt neben den Eingabe-Modi.
- MoonPool Web: Terminal passt sich der Panel-Breite an – kein seitliches Scrollen mehr beim Tippen.
- MoonPool Web, Markdown-WYSIWYG: ⇧Enter für Zeilenumbrüche in Tabellenzellen (als `<br>` gespeichert), „/“-Menü in Zellen für Aufzählung, nummerierte Liste, Aufgabenliste; ☐/☑ per Klick abhaken.
- MoonPool Gateway 0.5.0 (`MoonPool-Gateway.zip`): geteilte Snippet-Bibliothek (`/api/snippets`), Snippets-Reiter im Mac-Programm, sofortige Bildschirm-Aktualisierung nach dem Scrollen.

### Behoben
- MoonPool Web: Das Mausrad über dem Terminal schickte ↑/↓ an den Agent und rief alte Prompts aus dem Verlauf auf.

## [0.3.0] – 2026-12-08

### Neu
- MoonPool Web (`web/`): MoonPool im Browser als Docker-Compose-Dienst für Coolify – Anmeldung mit Benutzername/Passwort (scrypt-Hash aus der Umgebung, `hash-password`) und 4-stelligem Code als Popup in der MoonPool-iOS-App, Sessions mit Leerlauf- und absolutem Ablauf, Rate-Limits, Origin-Prüfung; leitet REST, `/raw`, `/web` (PI WEB) und den WebSocket mit dem serverseitigen Gateway-Token an den Gateway weiter. CI testet und baut das Image.
- MoonPool Web: Tailscale-Sidecar im Compose-Stack – nur der Container ist im Tailnet (Tag `tag:moonpool-web`, `--shields-up`, Richtlinie nur auf den Gateway-Port des Macs), der Host braucht kein Tailscale; Betrieb im eigenen Netz oder z. B. auf Hetzner. Neue Pflichtvariable `TS_AUTHKEY`.
- MoonPool Web: KI-Kontingente in der Kopfleiste zeigen pro Anbieter alle Fenster nebeneinander (5h, dann 7d …) statt nur des knappsten.
- MoonPool Web: Spaces lassen sich per Button alle zu- oder aufklappen (aufgeklappt mit Tabs).
- MoonPool Web: Snippet-Button neben der Terminal-Eingabe – Snippet suchen und einfügen oder sofort senden (Enter / ⌘↩).
- MoonPool Web: WYSIWYG-Modus für Markdown-Dateien (Milkdown Crepe) mit „/“-Befehlen, Block-Griff, Formatierungsleiste, Tabellen, Aufgabenlisten, Code-Blöcken und Formeln; Front Matter, Zeilenenden und unveränderte Blöcke bleiben erhalten, eingefügte Bilder landen neben der Datei.
- MoonPool Gateway 0.4.0 (`MoonPool-Gateway.zip`): Autark-Modus (Backlog-Issues in Zeitfenstern innerhalb der Kontingent-Grenzen abarbeiten), zweiter Faktor für MoonPool Web (`web-login`, Code als Popup in der App), `--allow-client`/`MOONPOOL_ALLOW_CLIENTS`, Passwort-Hash für MoonPool Web.

## [0.2.0] – 2026-12-04

### Neu
- MoonPool Gateway 0.3.0 als notarisierte Mac-App (`MoonPool-Gateway.zip`): PI WEB als Web-Ansicht für pi-Panes, Beta-Feedback mit Crash-Reports, Live Activity mit 5h/7d-Kontingent, Watch-Komplikation „Agents + Kontingent“.
- Katalog: PI WEB (`pi-web`), `update_hint` für Apps, die sich selbst aktualisieren, Terminal-Ausführung für Installationen mit Admin-Passwort (Tailscale, Docker Desktop, Xcode CLT); Coolify-CLI ohne sudo.
- Zweisprachig: Doku auf Deutsch (kanonisch) mit englischer Fassung (`*.en.md`); Skripte und CLIs auf Englisch mit `MOONPOOL_LANG=en` bzw. englischem `LANG`; `new-project.sh` nutzt dann englische Vorlagen (`<datei>@en`).
- `asc-feedback list --crash`: Abstürze mit Crash-Log und Analyse (Headline, Frames, Signatur) – für die Feedback-Ansicht der MoonPool-App.

## [0.1.0] – 2026-11-14

### Neu
- `asc-beta-feedback` (CLI `asc-feedback`, MCP-Server): TestFlight-Feedback und Crashes → GitHub-Issues im Projekt-Backlog.
- `testflight-upload` (CLI + MCP-Server): Xcode-App archivieren, hochladen und an interne TestFlight-Tester verteilen.
- Zugangsdaten zentral über den MoonPool-Proxy: `~/.config/moonpool/secrets.env` (Präzedenz: Umgebung > secrets.env > tool-eigene `.env`); `ASC_PRIVATE_KEY_PATH` als Alias zu `ASC_KEY_PATH`.
- Skills `testflight-upload`, `testflight-feedback-triage`; Agents `testflight-uploader`, `beta-feedback-triager`; Prompt `beta-feedback/classify-feedback`.
- `kit.json` (Manifest der Bausteine) und `catalog/tools.json` + `catalog/schema.json` (Katalog fremder Tools mit Installations-/Update-Befehlen, Homepage und Lizenz).
- Skripte `install.sh` (Bootstrap), `setup-kit.sh`, `register-agents.sh` (Claude Code, Codex, omp, pi, Gemini CLI, OpenCode, herdr-Integrationen).
- Optionales omp-Profil (`profiles/omp`).
- CI für macOS und Linux (Tests, Typecheck, shellcheck, Katalog-Validierung, Docker-Builds).

[Unreleased]: https://github.com/benkrebs/MoonPoolKit/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/benkrebs/MoonPoolKit/releases/tag/v0.4.0
[0.3.0]: https://github.com/benkrebs/MoonPoolKit/releases/tag/v0.3.0
[0.2.0]: https://github.com/benkrebs/MoonPoolKit/releases/tag/v0.2.0
[0.1.0]: https://github.com/benkrebs/MoonPoolKit/releases/tag/v0.1.0
