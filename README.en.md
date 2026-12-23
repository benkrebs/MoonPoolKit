# MoonPoolKit

[Deutsch](README.md) · **English**

Toolkit for **MoonPool** – coding agents in herdr sessions, driven from iPhone and Apple Watch through a gateway on
your computer. The kit contains MoonPool's own tools, skills, agents and scripts that the MoonPool proxy
("MoonPool Gateway", menu bar app) installs and keeps up to date via git, plus the catalog of third-party tools that
MoonPool installs from their original sources.

Website: **https://moonpool.appriff.de** · License: [MIT](LICENSE) · Third-party components: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

## Contents

| Path | Content |
|---|---|
| [`mcp-servers/asc-beta-feedback`](mcp-servers/asc-beta-feedback/README.md) | CLI `asc-feedback` + MCP server: TestFlight feedback and crashes → GitHub issues in the project backlog |
| [`mcp-servers/testflight-upload`](mcp-servers/testflight-upload/README.md) | CLI `testflight-upload` + MCP server: archive an Xcode app, upload it, distribute it to internal TestFlight testers |
| [`skills/`](skills/README.md) | Skills `testflight-upload`, `testflight-feedback-triage` (Agent Skills format) |
| [`agents/`](agents/README.md) | Subagents `testflight-uploader`, `beta-feedback-triager` |
| [`prompts/`](prompts/README.md) | Prompt templates (e.g. feedback classification, loaded at runtime) |
| [`profiles/omp`](profiles/omp/README.md) | Optional omp profile (system instructions, background reviewer) |
| [`catalog/tools.json`](catalog/tools.json) | Catalog of third-party tools (install, updates, homepage, license), schema: [`catalog/schema.json`](catalog/schema.json) |
| [`kit.json`](kit.json) | Manifest of the kit's own building blocks (packages, bins, MCP servers, skills, agents, scripts) |
| `scripts/` | `install.sh` (bootstrap), `setup-kit.sh`, `register-agents.sh`, `new-project.sh` |
| `templates/project/` | Templates for new projects (base, ios, web) |
| `relay/` | Push relay with end-to-end encryption (Docker/Coolify), see [relay/README.en.md](relay/README.en.md) |
| `web/` | MoonPool Web: MoonPool in the browser with sign-in + second factor from the iOS app, proxies the gateway (Docker/Coolify), see [web/README.en.md](web/README.en.md) |

Third-party tools (herdr, Node.js, coding agents, Ghostty, container runtimes …) are **not bundled** but installed
from their original source; their terms apply (notes in the catalog and in the proxy).

## Installation

**Recommended: via the MoonPool proxy.** The menu bar app guides you through the setup (agents, tools, kit, keys,
pairing the iPhone) and installs the kit to `~/.local/share/moonpool/kit`.

> **Status:** the repo stays private until the name check is done; the `install.sh` URL and release downloads only
> work afterwards. There is no proxy release asset (`MoonPool-Gateway.zip`) yet.

**From a terminal** (macOS or Linux):

```bash
curl -fsSL https://moonpool.appriff.de/install.sh | bash
# no questions, with agents:
curl -fsSL https://moonpool.appriff.de/install.sh | bash -s -- --yes --agents omp,claude
```

`install.sh` checks the Xcode Command Line Tools, Homebrew, Node.js ≥ 23.6 and git and installs what is missing after
asking (macOS; on Linux Node.js and git must be present unless Homebrew is installed), clones the kit and runs
`setup-kit.sh`. On macOS it installs the MoonPool Gateway only when a release asset `MoonPool-Gateway.zip`,
`MOONPOOL_PROXY_URL` or an authorized MoonPool checkout is available – otherwise it prints a hint. On Linux the script
does not set up the gateway but shows the manual steps (systemd service from the MoonPool source). Options:
`--channel release|main`, `--agents`, `--kit-dir`, `--no-proxy`, `--yes`, `--dry-run`.

**From a checkout:**

```bash
git clone https://github.com/benkrebs/MoonPoolKit.git ~/.local/share/moonpool/kit
~/.local/share/moonpool/kit/scripts/setup-kit.sh --agents omp,claude [--remote-mcp notion] [--profile omp] [--dry-run]
```

`setup-kit.sh` installs the npm dependencies (`npm ci --omit=dev`), links `asc-feedback` and `testflight-upload` to
`~/.local/bin` (`--bin-dir`) and registers everything with the chosen agents. The last output line is
`MOONPOOL_RESULT {json}`. All scripts are idempotent.

**Language:** scripts and CLIs speak German by default; English with `MOONPOOL_LANG=en` or (without
`MOONPOOL_LANG`) when `LC_ALL`/`LANG` starts with `en`. `new-project.sh` then also creates the English templates.
MCP results for agents stay English.

## Channels and updates

| Channel | State | For whom |
|---|---|---|
| `release` (default) | highest tag `vX.Y.Z` | everyone |
| `main` | snapshots since the last release | anyone who wants to test new features early |

The proxy shows whether a new release or only snapshots on `main` are available and updates via git
(`git fetch` → tag or `main` → `setup-kit.sh`). Local changes in the checkout block updates.

## Keys (secrets)

Enter credentials in the proxy (*Settings… → Keys*) or in the iOS app (*Manage Mac → Keys*). They are stored in
`~/.config/moonpool/secrets.env` (0600, `KEY=VALUE`, override `MOONPOOL_SECRETS_FILE`), key files in
`~/.config/moonpool/keys/`. The kit tools read in this order: environment variables → `secrets.env` → tool-specific
`.env` (`~/.config/asc-feedback/.env`, `~/.config/testflight-upload/.env`). Important keys: `ASC_KEY_ID`,
`ASC_ISSUER_ID`, `ASC_PRIVATE_KEY_PATH`, `TESTFLIGHT_*`, optionally `ANTHROPIC_API_KEY`, `GITHUB_TOKEN` (otherwise
`gh auth token`). You always use third-party services with your own account.

## Agents

`register-agents.sh --agents <list>` (called by `setup-kit.sh`) registers skills, agents and MCP servers following each
agent's documentation and sets up the herdr integration (`herdr integration install <agent>`). Entries with the same
name are replaced; `--uninstall` removes only what points into the kit.

If you manage some tools yourself (e.g. in your own repository), list their names, one per line, in
`~/.config/moonpool/external-entries`: the kit then leaves skills, agents, MCP servers and CLI links with these names
untouched on install and update.

| Agent | Skills | Agents | MCP servers | herdr |
|---|---|---|---|---|
| Claude Code (`claude`) | `~/.claude/skills` | `~/.claude/agents` | `claude mcp add --scope user` | ✓ |
| Codex (`codex`) | `~/.agents/skills` | – | `codex mcp add` | ✓ |
| omp (`omp`) | `~/.omp/agent/skills` | `~/.omp/agent/agents` | `~/.omp/agent/mcp.json` | ✓ |
| pi (`pi`) | `~/.agents/skills` | – (pi has no subagents) | `~/.pi/agent/mcp.json` | ✓ |
| Gemini CLI (`gemini`) | `~/.agents/skills` | – | `gemini mcp add --scope user` | – |
| OpenCode (`opencode`) | `~/.agents/skills` | – | `~/.config/opencode/opencode.json(c)` → `mcp.servers` | ✓ |
| Hermes (`hermes`) | `~/.hermes/skills` | – | `hermes config set mcp_servers.<name>` | ✓ |

Optional remote MCP servers (e.g. Notion) only with `--remote-mcp notion`; sign-in happens in the agent itself.
For omp, pi, OpenCode and Hermes the kit recommends against signing in with other vendors' subscriptions – use the accounts or
API keys the vendor provides for third-party programs.

## Development

```bash
npm install
npm test && npm run typecheck && npm run lint:sh
```

Node.js ≥ 23.6 runs TypeScript directly (no build). More in [CONTRIBUTING.en.md](CONTRIBUTING.en.md), security and
supply chain in [SECURITY.en.md](SECURITY.en.md), changes in [CHANGELOG.en.md](CHANGELOG.en.md).
