# Agents

[Deutsch](README.md) · **English**

One subagent definition per file: `agents/<name>.md`. Frontmatter (`name`, `description`, optionally `tools`, `model`), body = system prompt.
Format compatible with Claude Code subagents (omp and OpenCode read the same format).

Add new agents to `kit.json` → `agents`. Activate: `scripts/register-agents.sh --agents <liste>`.
