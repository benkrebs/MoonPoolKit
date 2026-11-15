# Skills

**Deutsch** · [English](README.en.md)

Ein Skill pro Ordner: `skills/<name>/SKILL.md` (+ optionale Zusatzdateien, Skripte, Referenzen).
Format: [Agent Skills](https://agentskills.io) (Claude Code, Codex, omp, pi, Gemini CLI, OpenCode).

- `name` im Frontmatter = Ordnername (kebab-case)
- `description` beschreibt präzise, **wann** der Skill benutzt werden soll

Neue Skills in `kit.json` → `skills` eintragen. Aktivieren: `scripts/register-agents.sh --agents <liste>`.
