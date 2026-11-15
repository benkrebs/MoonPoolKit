# Sicherheit

**Deutsch** · [English](SECURITY.en.md)

## Lücken melden

Bitte **keine öffentlichen Issues** für Sicherheitsprobleme. Melde sie vertraulich über
[GitHub Security Advisories](https://github.com/benkrebs/MoonPoolKit/security/advisories/new)
(„Report a vulnerability“). Du bekommst in der Regel innerhalb weniger Tage eine Rückmeldung; nach dem Fix wird das
Advisory gemeinsam veröffentlicht.

Unterstützt wird jeweils das neueste Release (`vX.Y.Z`) und `main`.

## Lieferkette (Supply Chain)

MoonPool installiert Software auf deinem Rechner. Damit das nachvollziehbar bleibt:

- **Eigene Werkzeuge kommen nur per git** aus diesem Repository. Der Kanal **Release** folgt ausschließlich Tags
  `vX.Y.Z` (ohne Prerelease-Suffix); **main** liefert ungetestete Zwischenstände und muss bewusst gewählt werden.
  Updates werden verweigert, wenn der lokale Checkout Änderungen enthält.
- **Fremde Tools werden nie mitgeliefert**, sondern aus der jeweiligen Originalquelle installiert (npm, Homebrew,
  offizielles Installationsskript). Die Befehle stehen offen in [`catalog/tools.json`](catalog/tools.json); der
  MoonPool-Proxy und die iOS-App **zeigen jeden Befehl vor der Ausführung an und führen ihn erst nach Bestätigung aus**.
  `install.sh` fragt vor jeder Installation nach (außer mit `--yes`).
- Katalogänderungen werden in Pull Requests mit Quellenangabe geprüft; CI validiert den Katalog gegen
  [`catalog/schema.json`](catalog/schema.json).
- `setup-kit.sh` installiert npm-Abhängigkeiten nur aus `package-lock.json` (`npm ci --omit=dev`).

## Secrets

- Zugangsdaten liegen lokal in `~/.config/moonpool/secrets.env` (0600) und `~/.config/moonpool/keys/` (0700) –
  nie im Repository. `.gitignore` schließt `.env*`, `*.p8` und `config/` aus.
- Die Werkzeuge loggen keine Secrets; die Schlüssel-API des Gateways gibt geheime Werte nie im Klartext zurück
  (der Config-Editor zeigt Secret-Dateien nur nach ausdrücklichem „Anzeigen“, `reveal=1`).
- Push-Relay: Mitteilungen und Watch-Daten sind Ende-zu-Ende-verschlüsselt (AES-256-GCM, AAD `v1|kid|push_type`,
  Schlüssel bleibt auf iPhone/Watch und Rechner). Das Relay sieht Metadaten (Geräte-Token, Topic, Zeitpunkt, Größe,
  IP) und inhaltsarme Live-Activity-Daten (Zähler, Token-Summe, Kontingent) im Klartext; Details in [`relay/README.md`](relay/README.md).
