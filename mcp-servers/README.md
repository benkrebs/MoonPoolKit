# MCP-Server

**Deutsch** · [English](README.en.md)

Jeder Server ist ein eigenständiges npm-Paket (Workspace des Root-Pakets):

```
mcp-servers/<name>/
├── package.json     bin, scripts (test, typecheck)
├── tsconfig.json    nur für Typecheck (Node führt .ts direkt aus)
├── src/server.ts    MCP-Einstieg (stdio)
└── test/*.test.ts   node --test
```

Neue Server in `kit.json` → `packages` eintragen (`bins`, `mcp`). Registrieren für die gewählten Agents:

```bash
scripts/setup-kit.sh --agents claude,codex,omp     # npm ci, Bins nach ~/.local/bin, Registrierung
scripts/register-agents.sh --agents claude          # nur Registrierung
```

| Server | Zweck |
|---|---|
| [asc-beta-feedback](asc-beta-feedback/README.md) | TestFlight-Feedback → GitHub-Issues im Projekt-Backlog |
| [testflight-upload](testflight-upload/README.md) | Xcode-App archivieren, hochladen und an interne TestFlight-Tester verteilen |
