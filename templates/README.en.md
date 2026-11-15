# Templates

[Deutsch](README.md) · **English**

`templates/project/` contains the project templates for [`scripts/new-project.sh`](../scripts/new-project.sh).

| Template | Contents |
|---|---|
| `base` | `AGENTS.md` (workflow: issues on the project board, `.omp/PROGRESS.md`, tests before completion, TestFlight/feedback skills), `README.md`, `.gitignore`. Always applied; the script creates `CLAUDE.md` as a symlink to `AGENTS.md`. |
| `ios` | SwiftUI app with XcodeGen (`project.yml`, iOS 17+, app icon without alpha channel, `ITSAppUsesNonExemptEncryption = NO`), test target (Swift Testing), `.asc-feedback.json`, `.testflight.json`. |
| `web` | Dependency-free Node service with `/health`, tests, `Dockerfile`, `docker-compose.yml` for Coolify (host port via `WEB_BIND_ADDRESS`/`WEB_PORT` for an external nginx, healthcheck). |

Copy rules (first `base`, then the selected template):
- `_gitignore` becomes `.gitignore`; `<file>.append` is appended to `<file>` from `base`, otherwise a file with the same name overwrites it.
- `<file>@en` replaces `<file>` when the scripts run in English (`MOONPOOL_LANG=en` or an English `LANG`); without a variant the German file is kept.
- Placeholders in text files: `{{NAME}}`, `{{OWNER}}`, `{{YEAR}}`, `{{TEMPLATE}}`, `{{BUNDLE_ID}}`, `{{TEAM_ID}}`,
  `{{MODULE}}` (Swift module name derived from the name), `{{PACKAGE}}` (npm package name). Binary files stay unchanged.

Example:
```sh
scripts/new-project.sh --name MeineApp --template ios --bundle-id de.example.meineapp --private
```
