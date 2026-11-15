# omp-Profil (optional)

**Deutsch** · [English](README.en.md)

Ein schlankes Arbeitsprofil für [omp (Oh My Pi)](https://omp.sh):

| Datei | Ziel | Inhalt |
|---|---|---|
| `SYSTEM.md` | `~/.omp/agent/SYSTEM.md` | Eigene System-Anweisungen: knapp und direkt antworten, Diffs statt Erklärungen, Fortschrittsprotokoll bei mehrstufigen Aufgaben, nach Änderungen testen |
| `WATCHDOG.yml` | `~/.omp/agent/WATCHDOG.yml` | Anweisungen für den stillen Hintergrund-Reviewer (Korrektheit, unbelegte „fertig“-Behauptungen, Sicherheit, Scope-Drift, destruktive Befehle) |
| `config.snippet.yml` | – | Ausschnitt für `~/.omp/agent/config.yml` zum Aktivieren des Reviewers; wird nicht automatisch übernommen |

## Installieren

```bash
~/.local/share/moonpool/kit/scripts/setup-kit.sh --profile omp           # zusammen mit dem Kit
~/.local/share/moonpool/kit/scripts/setup-kit.sh --profile omp --dry-run # nur anzeigen
```

Oder im MoonPool-Proxy bei der Kit-Einrichtung „omp-Profil“ wählen.

- Fehlt eine Zieldatei, wird sie angelegt; ist sie identisch, passiert nichts.
- Weicht eine vorhandene Datei ab, wird sie zuerst nach `<datei>.moonpool.bak` gesichert und dann ersetzt.
  Zurück: `mv ~/.omp/agent/SYSTEM.md.moonpool.bak ~/.omp/agent/SYSTEM.md`.
- `config.yml` wird nie verändert – den Ausschnitt bei Bedarf selbst übernehmen (oder im Config-Editor des Proxys).

Die Dateien sind Vorschläge: anpassen ausdrücklich erwünscht. Änderungen in `~/.omp/agent/` werden bei Kit-Updates
nicht überschrieben, solange `setup-kit.sh` nicht erneut mit `--profile omp` läuft.
