# Changelog

**Deutsch** · [English](CHANGELOG.en.md)

Alle nennenswerten Änderungen. Format nach [Keep a Changelog](https://keepachangelog.com/de/1.1.0/), Versionen nach [SemVer](https://semver.org/lang/de/).
Releases sind git-Tags `vX.Y.Z`; alles auf `main` danach sind Zwischenstände.

## [Unreleased]

### Neu
- MoonPool Web (`web/`): MoonPool im Browser als Docker-Compose-Dienst für Coolify – Anmeldung mit Benutzername/Passwort (scrypt-Hash aus der Umgebung, `hash-password`) und 4-stelligem Code als Popup in der MoonPool-iOS-App, Sessions mit Leerlauf- und absolutem Ablauf, Rate-Limits, Origin-Prüfung; leitet REST, `/raw`, `/web` (PI WEB) und den WebSocket mit dem serverseitigen Gateway-Token an den Gateway weiter. CI testet und baut das Image.
- MoonPool Web: Tailscale-Sidecar im Compose-Stack – nur der Container ist im Tailnet (Tag `tag:moonpool-web`, `--shields-up`, Richtlinie nur auf den Gateway-Port des Macs), der Host braucht kein Tailscale; Betrieb im eigenen Netz oder z. B. auf Hetzner. Neue Pflichtvariable `TS_AUTHKEY`.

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

[Unreleased]: https://github.com/benkrebs/MoonPoolKit/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/benkrebs/MoonPoolKit/releases/tag/v0.2.0
[0.1.0]: https://github.com/benkrebs/MoonPoolKit/releases/tag/v0.1.0
