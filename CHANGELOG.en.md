# Changelog

[Deutsch](CHANGELOG.md) · **English**

Concise English version; the German [CHANGELOG.md](CHANGELOG.md) is canonical. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions: [SemVer](https://semver.org/).

## [Unreleased]

### Added
- MoonPool Web (`web/`): MoonPool in the browser as a Docker Compose service for Coolify – sign-in with user name/password (scrypt hash from the environment, `hash-password`) and a 4-digit code shown as a popup in the MoonPool iOS app, sessions with idle and absolute expiry, rate limits, Origin check; proxies REST, `/raw`, `/web` (PI WEB) and the WebSocket to the gateway with the server-side gateway token. CI tests it and builds the image.
- MoonPool Web: Tailscale sidecar in the compose stack – only the container joins the tailnet (tag `tag:moonpool-web`, `--shields-up`, policy limited to the Mac's gateway port), the host needs no Tailscale; runs on your own network or e.g. on Hetzner. New required variable `TS_AUTHKEY`.

## [0.2.0] – 2026-12-04

### Added
- MoonPool Gateway 0.3.0 as a notarized Mac app (`MoonPool-Gateway.zip`): PI WEB as web view for pi panes, beta feedback with crash reports, Live Activity with 5h/7d quota, watch complication “Agents + quota”.
- Catalog: PI WEB (`pi-web`), `update_hint` for self-updating apps, Terminal execution for installs needing the admin password (Tailscale, Docker Desktop, Xcode CLT); Coolify CLI without sudo.
- Bilingual: German docs (canonical) with English versions (`*.en.md`); scripts and CLIs in English with `MOONPOOL_LANG=en` or an English `LANG`; `new-project.sh` then uses English templates (`<file>@en`).
- `asc-feedback list --crash`: crashes with crash log and analysis (headline, frames, signature) – for the feedback view of the MoonPool app.

## [0.1.0] – 2026-11-14

### Added
- `asc-beta-feedback` (CLI `asc-feedback`, MCP server): TestFlight feedback and crashes → GitHub issues in the project backlog.
- `testflight-upload` (CLI + MCP server): archive, upload and distribute Xcode apps to internal TestFlight testers.
- Central credentials via the MoonPool proxy: `~/.config/moonpool/secrets.env` (environment > secrets.env > tool `.env`); `ASC_PRIVATE_KEY_PATH` aliases `ASC_KEY_PATH`.
- Skills, subagents and the `beta-feedback/classify-feedback` prompt.
- `kit.json` manifest and the third-party tool catalog (`catalog/tools.json` + schema).
- Scripts `install.sh`, `setup-kit.sh`, `register-agents.sh` (Claude Code, Codex, omp, pi, Gemini CLI, OpenCode, herdr integrations).
- Optional omp profile; CI for macOS and Linux.

[Unreleased]: https://github.com/benkrebs/MoonPoolKit/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/benkrebs/MoonPoolKit/releases/tag/v0.2.0
[0.1.0]: https://github.com/benkrebs/MoonPoolKit/releases/tag/v0.1.0
