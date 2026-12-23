# Changelog

[Deutsch](CHANGELOG.md) · **English**

Concise English version; the German [CHANGELOG.md](CHANGELOG.md) is canonical. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions: [SemVer](https://semver.org/).

## [Unreleased]

### Added
- Hermes Agent in the tool catalog (install, update, herdr integration); `setup-kit.sh` and `register-agents.sh` also register skills and MCP servers with Hermes.

## [0.6.0] – 2026-12-21

From this version on, the kit, gateway, Mac app, iOS/Watch app and MoonPool Web share one version number.

### Added
- MoonPool Gateway 0.6.0 (`MoonPool-Gateway.zip`) and MoonPool app 0.6.0; the app renders Mermaid diagrams in Markdown and has a visual Markdown editor.

### Fixed
- `testflight-upload`: an empty tester list (`testers: []`) now really leaves the group unchanged instead of falling back to the configured list; new CLI option `--no-testers`.

## [0.4.1] – 2026-12-21

### Added
- `~/.config/moonpool/external-entries`: skills, agents, MCP servers and CLI links listed here are managed by you – `setup-kit.sh` and `register-agents.sh` no longer replace them on install and update.

## [0.4.0] – 2026-12-10

### Added
- Shared snippets: MoonPool Web uses the gateway's snippet library – the same snippets as in the iOS app and the Mac app, changes show up everywhere right away; snippets stored only in the browser are taken over on the first connect.
- MoonPool Web: the mouse wheel scrolls a pane's history ("N lines up" pill, any input jumps to the bottom, ⇧PageUp/⇧PageDown); input also in text mode; snippet button right next to the input modes.
- MoonPool Web: the terminal fits the panel width – no more sideways scrolling while typing.
- MoonPool Web, Markdown WYSIWYG: ⇧Enter for line breaks in table cells (stored as `<br>`), "/" menu in cells for bullet, numbered and task lists; ☐/☑ toggle on click.
- MoonPool Gateway 0.5.0 (`MoonPool-Gateway.zip`): shared snippet library (`/api/snippets`), Snippets tab in the Mac app, immediate screen refresh after scrolling.

### Fixed
- MoonPool Web: the mouse wheel over the terminal sent ↑/↓ to the agent and recalled old prompts from its history.

## [0.3.0] – 2026-12-08

### Added
- MoonPool Web (`web/`): MoonPool in the browser as a Docker Compose service for Coolify – sign-in with user name/password (scrypt hash from the environment, `hash-password`) and a 4-digit code shown as a popup in the MoonPool iOS app, sessions with idle and absolute expiry, rate limits, Origin check; proxies REST, `/raw`, `/web` (PI WEB) and the WebSocket to the gateway with the server-side gateway token. CI tests it and builds the image.
- MoonPool Web: Tailscale sidecar in the compose stack – only the container joins the tailnet (tag `tag:moonpool-web`, `--shields-up`, policy limited to the Mac's gateway port), the host needs no Tailscale; runs on your own network or e.g. on Hetzner. New required variable `TS_AUTHKEY`.
- MoonPool Web: AI quotas in the top bar show every window per provider side by side (5h, then 7d …) instead of only the tightest.
- MoonPool Web: collapse or expand all spaces with one button (expanded shows the tabs).
- MoonPool Web: snippet button next to the terminal input – search a snippet and insert it or send it right away (Enter / ⌘↩).
- MoonPool Web: WYSIWYG mode for Markdown files (Milkdown Crepe) with “/” commands, block handle, formatting toolbar, tables, task lists, code blocks and math; front matter, line endings and untouched blocks are preserved, pasted images are saved next to the file.
- MoonPool Gateway 0.4.0 (`MoonPool-Gateway.zip`): Autark mode (work off backlog issues in time windows within quota caps), second factor for MoonPool Web (`web-login`, code as a popup in the app), `--allow-client`/`MOONPOOL_ALLOW_CLIENTS`, password hash for MoonPool Web.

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

[Unreleased]: https://github.com/benkrebs/MoonPoolKit/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/benkrebs/MoonPoolKit/releases/tag/v0.4.0
[0.3.0]: https://github.com/benkrebs/MoonPoolKit/releases/tag/v0.3.0
[0.2.0]: https://github.com/benkrebs/MoonPoolKit/releases/tag/v0.2.0
[0.1.0]: https://github.com/benkrebs/MoonPoolKit/releases/tag/v0.1.0
