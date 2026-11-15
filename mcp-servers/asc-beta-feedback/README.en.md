# asc-beta-feedback

[Deutsch](README.md) · **English**

Brings TestFlight beta feedback into development: screenshots with comments and crash reports from App Store Connect are analysed and created as GitHub issues (**fix** / **feature** / **improvement**). If the repo has a GitHub Project, they land there in the **Backlog** column.

Runs as an **MCP server** (Claude Code & co. triage interactively) and as a **CLI** (`asc-feedback sync`, e.g. via cron/GitHub Action). Works with any iOS project: one small `.asc-feedback.json` per project, credentials are stored globally.

```
App Store Connect API                 Analyse                         GitHub
─────────────────────                 ───────                         ──────
betaFeedbackScreenshotSubmissions ─┐  Claude (Vision, Tool-Use)       Issue + Labels (+ Issue-Type)
betaFeedbackCrashSubmissions ──────┼─ oder Keyword-Heuristik ───────► Screenshots/Crash-Log → Asset-Branch
  └─ crashLog (Parser + Signatur) ─┘  Duplikat-Erkennung              Project v2 → Status „Backlog“
```

## Setup (one-time)

With MoonPool, `scripts/setup-kit.sh` installs the tool: CLI `asc-feedback` in `~/.local/bin`, MCP server, skill and agent for the selected coding agents.

1. Create an **App Store Connect API key**: App Store Connect → Users and Access → Integrations → App Store Connect API → Team Keys (role *App Manager* or *Developer*).
2. Enter the **credentials** in the MoonPool proxy under *Secrets* (`ASC_KEY_ID`, `ASC_ISSUER_ID`, upload the `.p8` → `ASC_PRIVATE_KEY_PATH`). They end up in `~/.config/moonpool/secrets.env`.
   Without MoonPool: `~/.config/asc-feedback/.env` (template: [`examples/env.example`](examples/env.example)):
   ```bash
   mkdir -p ~/.config/asc-feedback && cp examples/env.example ~/.config/asc-feedback/.env && $EDITOR ~/.config/asc-feedback/.env
   ```
   Order (first match wins): environment variables → `ASC_FEEDBACK_ENV_FILE` → `~/.config/moonpool/secrets.env` (or `MOONPOOL_SECRETS_FILE`) → `~/.config/asc-feedback/.env`. The private key (`ASC_PRIVATE_KEY_PATH`, alias `ASC_KEY_PATH`, or `ASC_PRIVATE_KEY`) always comes only from the first source that sets one of them. Without a path, `AuthKey_<ID>.p8` is searched for in `~/.config/moonpool/keys/`, `~/.appstoreconnect/private_keys/` and `~/.private_keys/`.
3. **GitHub**: `gh auth login` is enough (scopes `repo`, `project`; if needed `gh auth refresh -s project`). Alternatively `GITHUB_TOKEN`.
4. Optional **`ANTHROPIC_API_KEY`** for AI analysis in CLI/sync mode. Without a key, a keyword heuristic is used; in MCP mode the calling agent does the analysis anyway.
5. Making the CLI available globally without MoonPool: `scripts/setup-kit.sh` in the kit or `cd mcp-servers/asc-beta-feedback && npm link`

## Per iOS project

```bash
cd ~/dev/MyiOSApp
asc-feedback init      # erkennt Bundle-ID (Xcode/XcodeGen/Tuist) und GitHub-Repo → .asc-feedback.json
asc-feedback doctor    # prüft ASC-Zugang, App, Repo, Project + Backlog-Spalte, Analyse
asc-feedback list      # Feedback mit Status (NEW / #Issue / skipped)
asc-feedback sync -n   # Vorschau
asc-feedback sync      # Issues anlegen
asc-feedback delete --imported   # übernommenes Feedback in App Store Connect löschen (nur mit Issue; --id <id>, -n)
```

Without the bin link: `node ~/.local/share/moonpool/kit/mcp-servers/asc-beta-feedback/src/cli.ts <command>`.

CLI output is German by default, English with `MOONPOOL_LANG=en` or an English `LANG`/`LC_ALL`; MCP tool results stay English.

### MCP server for coding agents

```bash
# Skills, Agents und MCP-Server für die gewählten Agents registrieren (Claude Code, Codex, omp, Gemini CLI, OpenCode, pi)
~/.local/share/moonpool/kit/scripts/register-agents.sh --agents claude,omp
# oder nur Claude Code, manuell (der Server nutzt das jeweilige Arbeitsverzeichnis als iOS-Projekt)
claude mcp add --scope user asc-beta-feedback -- node ~/.local/share/moonpool/kit/mcp-servers/asc-beta-feedback/src/server.ts
```

Then, in the iOS project, say e.g. "Move the new TestFlight feedback into the backlog" (skill `testflight-feedback-triage`) or delegate to the subagent `beta-feedback-triager`.

| Tool | Purpose |
|---|---|
| `project_status` | resolved app, repo, project/backlog column, analysis |
| `list_feedback` | new feedback (or everything with `onlyNew: false`) |
| `get_feedback` | one item incl. screenshots (as images), crash analysis, open issues, triage guidelines |
| `create_issue_from_feedback` | create an issue from the agent's triage / attach as an occurrence / mark as not actionable |
| `sync_feedback` | fully automatic run (like CLI `sync`) |
| `list_apps` | apps of the ASC team |

All tools accept `projectDir` as well as `bundleId`/`repo` as overrides (then no config file is needed).

### Automatically via GitHub Action

Copy [`examples/github-workflow.yml`](examples/github-workflow.yml) into the iOS repo and set the secrets `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_PRIVATE_KEY` (contents of the .p8), `ANTHROPIC_API_KEY`, `PROJECTS_TOKEN`.

## Behaviour

- **Classification**: prompt [`prompts/beta-feedback/classify-feedback.md`](../../prompts/beta-feedback/classify-feedback.md) (overridable per project via `analysis.promptFile`). Claude receives the comment, metadata, screenshots and crash excerpt and responds in a structured way (type, title, summary, repro steps, expected/actual, severity, area, duplicate).
- **Crashes** are grouped by a signature (exception type + top app frames, without addresses/line numbers): identical crashes are added as another occurrence to the existing issue instead of a new issue. For closed issues, a regression comment is posted.
- **Duplicates** in screenshot feedback are detected by the model based on the open beta feedback issues → occurrence + comment with the new tester comment/screenshot.
- **Idempotency** without a database: every issue carries invisible markers (`<!-- asc-feedback:… -->`). Already imported feedback is skipped; feedback rated as "not actionable" is recorded locally in `~/.cache/asc-feedback/`.
- **Screenshots** expire at Apple, so they (and full crash logs) are committed to the repo's orphan branch `beta-feedback-assets` and embedded in the issue (`github.screenshots`: `upload` | `link` | `none`).
- **Project**: explicitly via `github.project.owner/number`, otherwise automatically the project linked to the repo (or a project with the repo name). Status field/value configurable (default `Status` = `Backlog`, "📋 Backlog" is found as well). `"project": false` disables this.
- **Privacy**: tester e-mails only go into the issue with `feedback.includeTesterEmail: true`.

Full configuration: [`examples/asc-feedback.json`](examples/asc-feedback.json) · Schema: [`src/config.ts`](src/config.ts).

## Development

```bash
npm test          # Unit- + E2E-Tests gegen gemockte ASC-/GitHub-/Anthropic-APIs
npm run typecheck
```

| File | Contents |
|---|---|
| `src/asc.ts` | App Store Connect client (ES256 JWT, paging, feedback, crash logs, builds) |
| `src/crash.ts` | Crash log parser (.crash text and .ips JSON), signature |
| `src/analyze.ts` | Analyzer interface, Anthropic (tool use + vision), heuristic |
| `src/github.ts` / `src/project.ts` | Issues, labels, asset branch / Projects v2 backlog |
| `src/render.ts` | Issue body, markers, occurrences |
| `src/pipeline.ts` | Orchestration (`sync`, `importFeedback`) |
| `src/cli.ts` / `src/server.ts` | CLI / MCP server |
