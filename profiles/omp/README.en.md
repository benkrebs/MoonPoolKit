# omp profile (optional)

[Deutsch](README.md) · **English**

A lean working profile for [omp (Oh My Pi)](https://omp.sh):

| File | Target | Contents |
|---|---|---|
| `SYSTEM.md` | `~/.omp/agent/SYSTEM.md` | Custom system instructions: answer briefly and directly, diffs instead of explanations, progress log for multi-step tasks, test after changes |
| `WATCHDOG.yml` | `~/.omp/agent/WATCHDOG.yml` | Instructions for the silent background reviewer (correctness, unsupported "done" claims, security, scope drift, destructive commands) |
| `config.snippet.yml` | – | Snippet for `~/.omp/agent/config.yml` to enable the reviewer; not applied automatically |

## Install

```bash
~/.local/share/moonpool/kit/scripts/setup-kit.sh --profile omp           # zusammen mit dem Kit
~/.local/share/moonpool/kit/scripts/setup-kit.sh --profile omp --dry-run # nur anzeigen
```

Or choose "omp profile" during kit setup in the MoonPool proxy.

- If a target file is missing, it is created; if it is identical, nothing happens.
- If an existing file differs, it is first backed up to `<datei>.moonpool.bak` and then replaced.
  Revert: `mv ~/.omp/agent/SYSTEM.md.moonpool.bak ~/.omp/agent/SYSTEM.md`.
- `config.yml` is never modified – apply the snippet yourself if needed (or in the proxy's config editor).

The files are suggestions: adapting them is explicitly encouraged. Changes in `~/.omp/agent/` are not overwritten by kit
updates as long as `setup-kit.sh` is not run again with `--profile omp`.
