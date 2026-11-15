# Mitwirken

**Deutsch** · [English](CONTRIBUTING.en.md)

Danke für dein Interesse! Kurz die Spielregeln:

- **Issues** für Fehler und Vorschläge; Sicherheitslücken bitte **nicht** öffentlich, sondern wie in [SECURITY.md](SECURITY.md) beschrieben melden.
- **Pull Requests** gegen `main`, klein und thematisch fokussiert. Releases entstehen ausschließlich über Tags `vX.Y.Z`.
- Voraussetzung: Node.js ≥ 23.6 (führt TypeScript direkt aus, kein Build-Schritt), optional `shellcheck`.
- Vor dem PR im Root:
  ```bash
  npm install
  npm test && npm run typecheck && npm run lint:sh
  ```
- **Code:** TypeScript mit Node-Type-Stripping (keine Enums, keine Parameter-Properties, Imports mit `.ts`-Endung), Tests mit `node --test`, Netzwerkzugriffe über injizierbares `fetch`. Bezeichner/Kommentare Englisch, Doku/Oberfläche Deutsch (kanonisch) mit englischer Fassung (`*.en.md`, `t "de" "en"` in Skripten, `t()` in den CLIs).
- **Skripte:** Bash ≥ 3.2 (macOS-`/bin/bash`), `set -euo pipefail`, idempotent, `--dry-run`.
- **Katalog (`catalog/tools.json`):** Befehle, Paket-/Cask-Namen, Homepage und Lizenz nur aus offiziellen Quellen; Quelle im PR nennen. Fremde Tools werden nie mitgeliefert, nur aus der Originalquelle installiert.
- **Neue Bausteine** (Skill, Agent, MCP-Server) in `kit.json` eintragen.
- Keine Secrets, E-Mail-Adressen, Team-/Schlüssel-IDs oder persönlichen Pfade committen.

Mit deinem Beitrag stimmst du zu, dass er unter der [MIT-Lizenz](LICENSE) des Projekts veröffentlicht wird.
