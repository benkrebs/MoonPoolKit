# Prompts

**Deutsch** · [English](README.en.md)

Ein Prompt pro Datei: `prompts/<bereich>/<name>.md`.

```markdown
---
name: classify-feedback
description: Wofür der Prompt gedacht ist
variables: [language, existing_issues]
used_by: [mcp-servers/asc-beta-feedback]   # optional: Code lädt diese Datei zur Laufzeit
---
Prompt-Text mit {{language}} …
```
