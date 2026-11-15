# MCP servers

[Deutsch](README.md) · **English**

Each server is a standalone npm package (workspace of the root package):

```
mcp-servers/<name>/
├── package.json     bin, scripts (test, typecheck)
├── tsconfig.json    nur für Typecheck (Node führt .ts direkt aus)
├── src/server.ts    MCP-Einstieg (stdio)
└── test/*.test.ts   node --test
```

Add new servers to `kit.json` → `packages` (`bins`, `mcp`). Register for the selected agents:

```bash
scripts/setup-kit.sh --agents claude,codex,omp     # npm ci, Bins nach ~/.local/bin, Registrierung
scripts/register-agents.sh --agents claude          # nur Registrierung
```

| Server | Purpose |
|---|---|
| [asc-beta-feedback](asc-beta-feedback/README.en.md) | TestFlight feedback → GitHub issues in the project backlog |
| [testflight-upload](testflight-upload/README.en.md) | Archive and upload an Xcode app and distribute it to internal TestFlight testers |
