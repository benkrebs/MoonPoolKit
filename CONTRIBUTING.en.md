# Contributing

[Deutsch](CONTRIBUTING.md) · **English**

Thanks for your interest! The ground rules in short:

- **Issues** for bugs and suggestions; please report security vulnerabilities **not** publicly but as described in [SECURITY.en.md](SECURITY.en.md).
- **Pull requests** against `main`, small and focused. Releases are made only via tags `vX.Y.Z`.
- Requirements: Node.js ≥ 23.6 (runs TypeScript directly, no build step), optionally `shellcheck`.
- Before the PR, in the repo root:
  ```bash
  npm install
  npm test && npm run typecheck && npm run lint:sh
  ```
- **Code:** TypeScript with Node type stripping (no enums, no parameter properties, imports with `.ts` extension), tests with `node --test`, network access through an injectable `fetch`. Identifiers/comments in English; docs/UI in German (canonical) with an English version (`*.en.md`, `t "de" "en"` in scripts, `t()` in the CLIs).
- **Scripts:** Bash ≥ 3.2 (macOS `/bin/bash`), `set -euo pipefail`, idempotent, `--dry-run`.
- **Catalog (`catalog/tools.json`):** commands, package/cask names, homepage and license only from official sources; cite the source in the PR. Every text is a `{"de": …, "en": …}` object. Third-party tools are never bundled, only installed from their original source.
- Add **new building blocks** (skill, agent, MCP server) to `kit.json`.
- Do not commit secrets, e-mail addresses, team/key IDs or personal paths.

By contributing you agree that your contribution is published under the project's [MIT license](LICENSE).
