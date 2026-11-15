# testflight-upload

[Deutsch](README.md) · **English**

Gets iOS apps onto TestFlight fully automatically: archive, upload to App Store Connect, wait for processing and release to the internal tester group. Generalises the flow from MoonPool (`ios/TestFlight/upload.sh` + `testflight.mjs`) for any Xcode/XcodeGen project.

Runs as an **MCP server** (agents start uploads as background jobs and poll their status) and as a **CLI**.

```
xcodegen generate (bei project.yml) ─► xcodebuild archive ─► xcodebuild -exportArchive ─► App Store Connect API
  Icon-Check (kein Alpha)               CURRENT_PROJECT_VERSION   destination=upload        Verarbeitung abwarten (VALID)
                                        Cloud-Signing per API-Key method=app-store-connect  Exportkonformität, „Was testen“
                                                                                            interne Gruppe + Tester, Build-Zugriff
```

## Setup

With MoonPool, `scripts/setup-kit.sh` installs the tool (CLI `testflight-upload` in `~/.local/bin`, MCP server, skill, agent). Enter the credentials in the MoonPool proxy under *Secrets*: `ASC_KEY_ID`, `ASC_ISSUER_ID`, upload the `.p8` (→ `ASC_PRIVATE_KEY_PATH`), optionally `TESTFLIGHT_TEAM_ID`, `TESTFLIGHT_GROUP`, `TESTFLIGHT_TESTERS`, `TESTFLIGHT_TESTER_MODE`. The proxy writes them to `~/.config/moonpool/secrets.env`.

Without MoonPool, the credentials live in `~/.config/testflight-upload/` (or `TESTFLIGHT_CONFIG_DIR`):

```
~/.config/testflight-upload/.env                 ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH=keys/AuthKey_<ID>.p8, TESTFLIGHT_*
~/.config/testflight-upload/keys/AuthKey_<ID>.p8 App Store Connect API-Key (Team-Schlüssel, Rolle Admin für Cloud-Signing)
```

Template: [`examples/env.example`](examples/env.example). Order (first match wins): environment variables → `TESTFLIGHT_ENV_FILE` → `~/.config/moonpool/secrets.env` (or `MOONPOOL_SECRETS_FILE`) → `~/.config/testflight-upload/.env` → legacy `<paket>/config/.env` → `~/.appconnect` (`keyID.md`, `issuerID.md`, `AuthKey_*.p8`). `ASC_PRIVATE_KEY_PATH` is an alias for `ASC_KEY_PATH`; the private key (`ASC_KEY_PATH`/`ASC_PRIVATE_KEY_PATH`/`ASC_PRIVATE_KEY`) always comes from the first source that sets one of them. Without a path, `AuthKey_<ID>.p8` is searched for in `keys/` of the tool config, `~/.config/moonpool/keys/`, `~/.appconnect`, `~/.appstoreconnect/private_keys` and `~/.private_keys`. Relative `*_PATH` values are relative to the defining file.

Register for the selected agents (MCP server, skill `testflight-upload`, agent `testflight-uploader`):

```bash
~/.local/share/moonpool/kit/scripts/register-agents.sh --agents claude,codex,omp
```

Requirements: Xcode (nobody needs to be signed in, the API key is enough), `xcodegen` for `project.yml`, app already created in App Store Connect.

## CLI

```bash
# Befehl `testflight-upload` (setup-kit.sh verlinkt ihn nach ~/.local/bin; sonst: npm link im Paket)

testflight-upload status   -p ~/dev/MyApp         # Projekt, Scheme, Bundle-ID, Team, API-Key, App, letzte Builds, Gruppe
testflight-upload upload   -p ~/dev/MyApp -m "Neuer Login-Screen"   # alles in einem Rutsch
testflight-upload upload   --no-distribute         # nur hochladen
testflight-upload distribute 202611111456 -m "…"  # bereits hochgeladenen Build freigeben
testflight-upload builds | apps | init | jobs | job <id>
```

`-p` may be the repo root; the Xcode project is found there, in `ios/`/`app/` or in a single subfolder. Scheme (same name as the project or the first app scheme), bundle ID, team and version come from `xcodebuild -showBuildSettings`. Build number: timestamp `YYYYMMDDHHMM` or `-b <n>`. Archives/logs: `~/.cache/testflight-upload/builds/<scheme>/<build>/`.

CLI output is German by default, English with `MOONPOOL_LANG=en` or an English `LANG`/`LC_ALL`; MCP tool results stay English.

Per-project deviations go in `.testflight.json` (`testflight-upload init` writes it, schema: [`src/config.ts`](src/config.ts), example: [`examples/testflight.json`](examples/testflight.json)).

`--export-only` only produces the `.ipa` – this requires an Apple Distribution certificate in the local keychain; cloud signing via API key only works for uploads.

## MCP server

| Tool | Purpose |
|---|---|
| `testflight_status` | Diagnostics: everything an upload needs, with concrete problems |
| `testflight_upload` | start the upload pipeline as a background job → `jobId` |
| `testflight_distribute` | wait for an already uploaded build + release it (job) |
| `testflight_job` / `testflight_jobs` | status, result/error, log tail of a job / recent jobs |
| `testflight_builds` | recent builds of the app with processing status |
| `testflight_apps` | apps of the team |

Jobs run as detached processes (`~/.cache/testflight-upload/jobs/`) and survive a restart of the MCP server. `projectDir` is optional (default: the agent's working directory or `TESTFLIGHT_PROJECT_DIR`).

## Development

```bash
npm test          # Unit- + E2E-Tests (gemocktes xcodebuild und App Store Connect, MCP über stdio)
npm run typecheck
```

| File | Contents |
|---|---|
| `src/config.ts` | Env files, API key resolution, `.testflight.json` schema, TestFlight defaults |
| `src/project.ts` | Find Xcode project, scheme, build settings, app icons |
| `src/build.ts` | ExportOptions.plist, icon check, archive + export/upload |
| `src/asc.ts` | App Store Connect client (ES256 JWT, builds, groups, testers) |
| `src/distribute.ts` | Wait for processing, export compliance, "What to Test", group/testers |
| `src/pipeline.ts` / `src/status.ts` | Orchestration / diagnostics |
| `src/jobs.ts` | Background jobs for the MCP server |
| `src/cli.ts` / `src/server.ts` | CLI / MCP server |
