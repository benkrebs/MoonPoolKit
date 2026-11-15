# Agents

**Deutsch** · [English](README.en.md)

Eine Subagent-Definition pro Datei: `agents/<name>.md`. Frontmatter (`name`, `description`, optional `tools`, `model`), Body = System-Prompt.
Format kompatibel mit Claude-Code-Subagents (omp und OpenCode lesen dasselbe Format).

Neue Agents in `kit.json` → `agents` eintragen. Aktivieren: `scripts/register-agents.sh --agents <liste>`.
