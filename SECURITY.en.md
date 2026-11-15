# Security

[Deutsch](SECURITY.md) · **English**

## Reporting vulnerabilities

Please **no public issues** for security problems. Report them confidentially via
[GitHub Security Advisories](https://github.com/benkrebs/MoonPoolKit/security/advisories/new)
("Report a vulnerability"). You usually get an answer within a few days; after the fix the advisory is published
together.

Supported are the newest release (`vX.Y.Z`) and `main`.

## Supply chain

MoonPool installs software on your computer. To keep that traceable:

- **The kit's own tools come only via git** from this repository. The **release** channel follows only tags `vX.Y.Z`
  (no prerelease suffix); **main** delivers untested snapshots and has to be chosen deliberately. Updates are refused
  when the local checkout has changes.
- **Third-party tools are never bundled** but installed from their original source (npm, Homebrew, official install
  script). The commands are public in [`catalog/tools.json`](catalog/tools.json); the MoonPool proxy and the iOS app
  **show every command before running it and run it only after confirmation**. `install.sh` asks before every
  installation (unless `--yes`).
- Catalog changes are reviewed in pull requests with sources; CI validates the catalog against
  [`catalog/schema.json`](catalog/schema.json).
- `setup-kit.sh` installs npm dependencies only from `package-lock.json` (`npm ci --omit=dev`).

## Secrets

- Credentials live locally in `~/.config/moonpool/secrets.env` (0600) and `~/.config/moonpool/keys/` (0700) – never in
  the repository. `.gitignore` excludes `.env*`, `*.p8` and `config/`.
- The tools do not log secrets; the gateway's key API never returns secret values in plain text (the config editor
  shows secret files only after an explicit "Show", `reveal=1`).
- Push relay: notifications and watch data are end-to-end encrypted (AES-256-GCM, AAD `v1|kid|push_type`, the key stays
  on iPhone/Watch and the computer). The relay sees metadata (device token, topic, time, size, IP) and low-content Live
  Activity data (counters, token sum, quota) in plain text; details in [`relay/README.en.md`](relay/README.en.md).
