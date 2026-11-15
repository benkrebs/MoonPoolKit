# MoonPool Push-Relay

**Deutsch** · [English](README.en.md)

Zustandsloser Weiterleiter für Apple-Push-Mitteilungen (APNs). Damit können Nutzer der öffentlichen
MoonPool-iOS-App (TestFlight) Push-Mitteilungen von **ihrem eigenen** Gateway bekommen, ohne den APNs-Schlüssel
des App-Betreibers zu besitzen: Der Gateway schickt eine Ende-zu-Ende-verschlüsselte Mitteilung an das Relay,
das Relay signiert die Anfrage mit dem APNs-Schlüssel und reicht sie an Apple weiter.

```
iPhone/Watch ──(1) /v1/register──▶ Relay            (relay_token zurück)
iPhone ──(2) relay_url, relay_token, e2e_key über das Tailnet──▶ Gateway
Gateway ──(3) /v1/push (Chiffretext)──▶ Relay ──HTTP/2 + JWT──▶ APNs ──▶ Gerät (NSE entschlüsselt)
```

- Keine Datenbank, kein Zustand: Das `relay_token` ist ein HMAC über das Push-Ziel.
- Keine Laufzeit-Abhängigkeiten (nur Node ≥ 23.6 mit TypeScript-Type-Stripping).
- Standard-Instanz: `https://push.moonpool.appriff.de` (in Gateway und App konfigurierbar).

## API

Alle Antworten sind JSON; Fehler haben die Form `{"error": {"code": "…", "message": "…"}}`.
Jede Antwort trägt einen `X-Request-Id`-Header (auch im Log).

### `GET /health`

`200 {"ok": true, "version": "0.1.0"}`

### `POST /v1/register`

```json
{ "device_token": "<hex>", "environment": "production" | "sandbox", "topic": "de.example.app" }
```

→ `200 {"relay_token": "<base64url>"}`

```
relay_token = base64url(HMAC-SHA256(RELAY_SECRET, "v1|" + environment + "|" + topic + "|" + device_token))
```

- `device_token`: Hex, 64–512 Zeichen (Geräte-Token oder Live-Activity-Token). Wird vor dem HMAC in
  Kleinbuchstaben umgewandelt.
- `topic` muss in `RELAY_TOPICS` stehen oder `<erlaubtes Topic>.push-type.<typ>` sein
  (z. B. `de.example.app.push-type.liveactivity`). Watch-Apps brauchen ihre eigene Bundle-ID in der Liste.
- Rate-Limit pro Client-IP (`RATE_REGISTER_IP_PER_MIN`).

### `POST /v1/push`

Header `Authorization: Relay <relay_token>`

```json
{ "device_token": "<hex>", "environment": "production", "topic": "de.example.app",
  "push_type": "alert" | "background" | "widgets" | "liveactivity",
  "priority": 10, "expiration": 1900000000, "collapse_id": "pane-1",
  "payload": { "aps": { … }, "e2e": { … } } }
```

→ `{"status": <APNs-Status>, "apns_id": "…", "reason": "…"}` (`apns_id`/`reason` nur, wenn APNs sie liefert)

| Feld | Regel | APNs-Header |
|---|---|---|
| `push_type` | Pflicht; `widgets`/`liveactivity` nur mit Topic `….push-type.widgets` bzw. `….push-type.liveactivity` (und umgekehrt) | `apns-push-type` |
| `priority` | optional, `1`, `5` oder `10`; Default `5` bei `background`, sonst `10`; `background` mit `10` ist verboten | `apns-priority` |
| `expiration` | optional, Unix-Sekunden (Ganzzahl ≥ 0; `0` = nur ein Zustellversuch) | `apns-expiration` |
| `collapse_id` | optional, 1–64 Byte | `apns-collapse-id` |
| `payload` | Pflicht, JSON-Objekt, serialisiert ≤ 4096 Byte | Body |

Ablauf der Prüfungen: Rate-Limit pro IP → Token-Format → Body (≤ 16 KiB, `Content-Type: application/json`) →
Token-Prüfung (konstante Laufzeit, aktuelles und ggf. vorheriges Secret) → Rate-Limit pro `relay_token` →
Topic-Allowlist → Feldprüfungen → APNs.

HTTP-Status der Relay-Antwort:

| APNs | Relay | Bedeutung für den Gateway |
|---|---|---|
| 200 | 200 | zugestellt an APNs |
| 400 (`BadDeviceToken`, `DeviceTokenNotForTopic`, …) | 400 | Gerät/Token prüfen, ggf. entfernen |
| 410 (`Unregistered`, `ExpiredToken`) | 410 | Gerät entfernen |
| 413, 429 | 413, 429 | Payload zu groß / zu viele Pushes an dieses Gerät |
| 403, 404, 405, 5xx | 502 | Problem auf Relay-/APNs-Seite (z. B. Schlüssel widerrufen); später erneut versuchen |

Maßgeblich ist immer `status`/`reason` im Body. Ist APNs nicht erreichbar: `502 {"error":{"code":"apns_unreachable"}}`.

Wurde mit einem Token des **vorherigen** Secrets authentifiziert, enthält die Antwort zusätzlich den Header
`X-Relay-Token-Stale: 1` – die App sollte sich neu registrieren und das neue Token an den Gateway übergeben.

Fehlercodes: `invalid_json`, `unsupported_media_type`, `body_too_large`, `payload_too_large`,
`invalid_device_token`, `invalid_environment`, `invalid_topic`, `invalid_push_type`, `topic_push_type_mismatch`,
`invalid_priority`, `invalid_expiration`, `invalid_collapse_id`, `invalid_payload`, `unauthorized`,
`topic_not_allowed`, `rate_limited` (mit `Retry-After`), `not_found`, `method_not_allowed`, `apns_unreachable`,
`internal`.

## E2E-Umschlag

Der Gateway verschlüsselt das Payload, das er sonst direkt an APNs geschickt hätte, und schickt nur einen
Platzhalter im Klartext:

```json
{ "aps": { "alert": { "title": "MoonPool", "body": "Neue Nachricht" }, "sound": "default", "mutable-content": 1 },
  "e2e": { "v": 1, "kid": "1a2b3c4d", "n": "<base64, 12 Byte>", "c": "<base64, Chiffretext + 16-Byte-Tag>" } }
```

Hintergrund-Pushes an die Watch tragen außen nur `{"aps": {"content-available": 1}, "e2e": {…}}`.

- Verfahren: AES-256-GCM, Nonce `n` (12 Byte, pro Nachricht zufällig), `c` = Chiffretext gefolgt vom
  Authentifizierungs-Tag, AAD = `v1|<kid>|<push_type>` (UTF-8; `push_type` = `alert` bzw. `background`).
- Klartext = das vollständige JSON-Payload (inkl. `aps`), das der Gateway ohne Relay gesendet hätte, plus `ts`
  (Unix-Zeit in Sekunden). Empfänger verwerfen Umschläge mit falscher AAD sowie ohne `ts` oder mit `ts` älter als
  7 Tage.
- Schlüssel: 32 Byte, von der iOS-App pro Gerät × Gateway erzeugt und beim Anmelden am Gateway
  (`POST /api/push/devices` mit `relay_url`, `relay_token`, `e2e_key`, `e2e_kid`) über das Tailnet übergeben.
  `kid` = erste 8 Hex-Zeichen von SHA-256(Schlüssel); benennt den Schlüssel, damit die App mehrere
  Gateways/Schlüssel unterscheiden kann.
- Die Notification Service Extension (`mutable-content: 1`) bzw. die Watch-App entschlüsselt und ersetzt den
  Inhalt; ohne passenden Schlüssel oder bei verworfenem Umschlag bleibt der Platzhalter sichtbar.

Das Relay prüft den Umschlag nicht – es reicht `payload` unverändert durch.

## Bedrohungsmodell

**Was das Relay sieht:** Geräte-Token, Topic (Bundle-ID), Umgebung, Push-Typ, Priorität, Ablaufzeit,
Collapse-ID, Zeitpunkt, Größe und die IP-Adresse des Gateways bzw. der App. Bei E2E-Mitteilungen außerdem den
Klartext-Platzhalter in `aps` (Titel/Text des Platzhalters, Badge, Sound, Kategorie) – **nicht** den Inhalt.

**Was das Relay nicht sieht:** den Inhalt verschlüsselter Mitteilungen, den E2E-Schlüssel (der geht nur über das
Tailnet von der App an den Gateway), das Gateway-Token.

**Was das Relay nicht verhindert:**
- Ein Betreiber mit Zugriff auf das Relay kann Metadaten auswerten (wer bekommt wann wie oft Pushes) und mit dem
  APNs-Schlüssel beliebige Pushes an registrierte Geräte senden – auch gefälschte Platzhalter. Die NSE zeigt
  ohne gültige Entschlüsselung nur den Platzhalter; Inhalte kann ein Angreifer ohne E2E-Schlüssel nicht fälschen.
- Das Relay erzwingt keine Verschlüsselung, es leitet weiter, was der Gateway schickt. Der MoonPool-Gateway
  verschlüsselt Mitteilungen (`alert`) und Watch-Daten (`background`, von der Watch-App entschlüsselt).
  `liveactivity`-Pushes verarbeitet iOS selbst – sie lassen sich nicht verschlüsseln und enthalten daher nur
  inhaltsarme Zähler, Startzeit, Offline-Markierung, Token-Summe und Kontingent-Auslastung/Reset; `widgets`-Pushes sind reine Neu-laden-Signale.
- `/v1/register` ist nicht authentifiziert: Wer ein Geräte-Token kennt, bekommt ein `relay_token` und kann
  Pushes an dieses Gerät schicken (bis zum Rate-Limit). Geräte-Token sind nicht öffentlich, aber kein Geheimnis
  im kryptografischen Sinn (siehe „Künftige Härtung“).
- Wer `RELAY_SECRET` kennt, kann `relay_token` für beliebige Geräte berechnen. Das Secret ist deshalb genauso
  zu schützen wie der APNs-Schlüssel.

**Logs:** JSON-Zeilen auf stdout. Payloads werden nie geloggt; Geräte- und Relay-Tokens nur als gekürzter
SHA-256-Fingerabdruck (12 Hex-Zeichen), IP-Adressen nur als gesalzener Fingerabdruck (Salz pro Prozessstart).
URLs werden nicht roh geloggt.

## Konfiguration

| Variable | Pflicht | Default | Bedeutung |
|---|---|---|---|
| `PORT` | nein | `8080` | HTTP-Port |
| `RELAY_PORT` | nein (nur Compose) | `8089` | Host-Port der Portfreigabe (Ziel des externen nginx) |
| `RELAY_BIND_ADDRESS` | nein (nur Compose) | `0.0.0.0` | Host-Adresse der Portfreigabe |
| `RELAY_SECRET` | ja | – | HMAC-Schlüssel für `relay_token`, ≥ 32 Byte (`openssl rand -base64 48`) |
| `RELAY_SECRET_PREVIOUS` | nein | – | vorheriges Secret während einer Rotation (wird nur geprüft, nie ausgegeben) |
| `APNS_KEY_ID` | ja | – | Schlüssel-ID (10 Zeichen) aus `AuthKey_<KEY_ID>.p8` |
| `APNS_TEAM_ID` | ja | – | Team-ID (10 Zeichen) des Apple-Developer-Accounts |
| `APNS_PRIVATE_KEY` | eins von beiden | – | Inhalt der `.p8` (PEM; Zeilenumbrüche auch als `\n` oder komplett base64-kodiert) |
| `APNS_PRIVATE_KEY_FILE` | eins von beiden | – | Pfad zur `.p8` im Container |
| `RELAY_TOPICS` | ja | – | erlaubte Topics, Komma-Liste (App-Bundle-ID, Watch-Bundle-ID, …) |
| `RATE_REGISTER_IP_PER_MIN` | nein | `30` | Registrierungen pro Minute und IP |
| `RATE_PUSH_IP_PER_MIN` | nein | `600` | Pushes pro Minute und IP |
| `RATE_PUSH_TOKEN_PER_MIN` | nein | `120` | Pushes pro Minute und `relay_token` |
| `TRUSTED_PROXIES` | nein | – (Compose: private Netze) | IPs/CIDR-Bereiche, deren `X-Forwarded-For` gilt |
| `LOG_LEVEL` | nein | `info` | `debug`, `info`, `warn`, `error` |

Rate-Limits sind Token-Buckets im Speicher: Der Wert ist zugleich die erlaubte Spitze; `0` schaltet das Limit ab.
Bei mehreren Relay-Instanzen gilt das Limit pro Instanz.

`TRUSTED_PROXIES`: Nur wenn die direkte Gegenstelle in der Liste steht, wird `X-Forwarded-For` ausgewertet
(von rechts, der erste nicht vertrauenswürdige Eintrag ist der Client). Ohne Eintrag zählt die Socket-Adresse –
hinter einem Reverse Proxy teilen sich dann alle Clients ein IP-Limit. Bei externem nginx dessen Adresse eintragen.
Das Relay darf nicht gleichzeitig direkt aus dem Internet erreichbar sein, wenn private Netze als vertrauenswürdig
gelten (Portfreigabe per `RELAY_BIND_ADDRESS`/Firewall auf die nginx-VM beschränken).

Fehlerhafte Konfiguration: Der Prozess meldet **alle** Probleme auf stderr (`config error: …`) und beendet sich
mit Exit-Code 78 (`EX_CONFIG`). `SIGTERM`/`SIGINT` beenden geordnet (laufende Anfragen dürfen bis 10 s fertig
werden).

## Deployment auf Coolify (`push.moonpool.appriff.de`)

1. Neue Ressource → *Public/Private Repository* → `https://github.com/benkrebs/MoonPoolKit`, Branch `main`
   (oder ein Release-Tag).
2. Build Pack **Docker Compose**, Base Directory `/relay`, Docker Compose Location `/docker-compose.yml`.
3. Portfreigabe statt Coolify-Domain: `RELAY_PORT` (Standard `8089`) und `RELAY_BIND_ADDRESS` setzen, `TRUSTED_PROXIES`
   auf die nginx-VM. Der externe nginx terminiert TLS für `https://push.moonpool.appriff.de` und leitet per
   `proxy_pass http://<coolify-vm>:<RELAY_PORT>` weiter (`X-Forwarded-For` setzen).
4. Umgebungsvariablen setzen (Coolify markiert die Pflichtvariablen aus `${VAR:?…}`):
   `RELAY_SECRET`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `RELAY_TOPICS` und `APNS_PRIVATE_KEY` *oder*
   `APNS_PRIVATE_KEY_FILE`. Secrets als „Is Secret“/nicht im Build verfügbar markieren.
   Für die MoonPool-App: `RELAY_TOPICS=de.appriff.moonpool,de.appriff.moonpool.watchkitapp` – daraus leitet das
   Relay `de.appriff.moonpool.push-type.liveactivity` (Live Activity) und
   `de.appriff.moonpool.watchkitapp.push-type.widgets` (Watch-Komplikationen) selbst ab.
5. Deploy. Prüfen: `curl https://push.moonpool.appriff.de/health` → `{"ok":true,"version":"…"}`.
   Der Container hat einen `HEALTHCHECK`, läuft als Benutzer `node` (UID 1000) mit read-only Dateisystem und
   ohne Capabilities.

### Variante: APNs-Schlüssel als Datei

Statt den PEM-Text in eine Variable zu kopieren:

- **Coolify:** *Persistent Storage* → *Add* → *File Mount*, Destination `/run/secrets/apns_auth_key.p8`, Inhalt
  der `.p8` einfügen; dann `APNS_PRIVATE_KEY_FILE=/run/secrets/apns_auth_key.p8` setzen und `APNS_PRIVATE_KEY`
  leer lassen. Die Datei muss für UID 1000 lesbar sein.
- **Docker Compose ohne Coolify:** Compose-Secret verwenden:

  ```yaml
  services:
    relay:
      secrets: [apns_auth_key]
      environment:
        - APNS_PRIVATE_KEY_FILE=/run/secrets/apns_auth_key
  secrets:
    apns_auth_key:
      file: ./AuthKey_XXXXXXXXXX.p8
  ```

Lokal ohne Docker: `RELAY_SECRET=… APNS_KEY_ID=… APNS_TEAM_ID=… APNS_PRIVATE_KEY_FILE=… RELAY_TOPICS=… npm start`.

## Rotation

**`RELAY_SECRET`** (z. B. jährlich oder bei Verdacht):
1. `RELAY_SECRET_PREVIOUS` = bisheriges Secret, `RELAY_SECRET` = neues Secret, neu deployen.
2. Neue Registrierungen bekommen Tokens des neuen Secrets; alte Tokens funktionieren weiter, Antworten tragen
   `X-Relay-Token-Stale: 1`. Die App registriert sich beim Start und bei Token-Wechsel neu und meldet das neue
   `relay_token` an den Gateway.
3. Nach einer Übergangszeit (z. B. 30 Tage) `RELAY_SECRET_PREVIOUS` entfernen und neu deployen. Geräte, die sich
   bis dahin nicht neu registriert haben, bekommen `401` und müssen die App einmal öffnen.

Bei einem kompromittierten Secret Schritt 1 überspringen (sofort ohne `RELAY_SECRET_PREVIOUS` wechseln).

**APNs-Schlüssel:** Im Apple-Developer-Portal einen neuen Schlüssel mit APNs-Berechtigung anlegen,
`APNS_KEY_ID` und `APNS_PRIVATE_KEY`/Datei ersetzen, deployen, danach den alten Schlüssel widerrufen.
`relay_token` bleiben gültig (sie hängen nicht vom APNs-Schlüssel ab). Ein widerrufener oder falscher Schlüssel
zeigt sich als `502` mit `status: 403` und `reason: InvalidProviderToken` im Log.

## Grenzen und künftige Härtung

- **App Attest / DeviceCheck bei `/v1/register`:** Die App könnte bei der Registrierung eine App-Attest-Assertion
  mitschicken, die das Relay bei Apple prüft. Dann bekämen nur echte Installationen der App ein `relay_token`.
  Ist noch nicht umgesetzt; bis dahin begrenzen nur Rate-Limits und die Geheimhaltung der Geräte-Tokens.
- Tokens laufen nicht ab; Widerruf einzelner Geräte ist nur über die Rotation des Secrets möglich.
- Rate-Limits sind pro Instanz und gehen beim Neustart verloren.
- Keine Prüfung des E2E-Umschlags: Das Relay erzwingt nicht, dass `alert`-Payloads verschlüsselt sind.
- VoIP-, Complication- und Location-Pushes werden nicht unterstützt.

## Entwicklung

```sh
npm test            # node --test, ohne Netz (Fake-APNs als lokaler HTTP/2-Server)
npm run typecheck   # tsc -p .
docker build -t moonpool-push-relay .
```

Struktur: `src/main.ts` (Start, Signale), `src/config.ts` (Umgebung), `src/server.ts` (HTTP-API),
`src/apns.ts` (APNs-Client, HTTP/2, ES256-JWT, 50 min Cache), `src/ratelimit.ts`, `src/log.ts`.
