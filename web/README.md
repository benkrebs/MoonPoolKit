# MoonPool Web

**Deutsch** · [English](README.en.md)

MoonPool im Browser – dieselben Funktionen wie die iOS-App, für große Bildschirme. Der Dienst läuft als Docker-
Container (z. B. auf Coolify), meldet den Browser mit Benutzername + Passwort und einem **zweiten Faktor** an und
reicht danach REST- und WebSocket-Verkehr an den **MoonPool Gateway** auf deinem Mac weiter. Der Gateway bleibt die
einzige Datenquelle; das Gateway-Token liegt nur im Container und erreicht den Browser nie.

Zweiter Faktor: Der Gateway erzeugt einen 4-stelligen Code und zeigt ihn als Popup in der MoonPool-iOS-App
(Push-Mitteilung + Nachricht an geöffnete Apps). Den Code tippst du im Browser ein.

```
Browser ──HTTPS (externer nginx/Traefik)──▶ moonpool-web (Docker Compose: Coolify, Hetzner, eigenes Netz …)
                                              │  Session-Cookie (Benutzer/Passwort aus der Umgebung + 2FA)
                                              └─Tailnet (Sidecar tag:moonpool-web), HTTP + WebSocket,
                                                Bearer <Gateway-Token>──▶ Gateway (Mac) ──▶ herdr
Gateway ──Push (APNs direkt / Relay, E2E) + WS-Nachricht──▶ MoonPool-iOS-App: Popup mit dem 4-stelligen Code
```

- Kein Framework: `node:http` + `ws`, TypeScript über Node-Type-Stripping (Node ≥ 23.6), Frontend unter `app/`
  (Vite + Preact + dockview), im Image fertig gebaut.
- Zustand in `DATA_DIR` (`/data`): `sessions.json` (nur SHA-256 der Session-IDs), `layouts/<user>.json`,
  `prefs/<user>.json`.
- Voraussetzung: MoonPool Gateway mit Web-Anmeldung (Feature `web-login`) und die MoonPool-iOS-App, die mit diesem
  Gateway gekoppelt ist.

## Ablauf der Anmeldung

1. Browser → `POST /auth/login` mit Benutzername und Passwort. Der Dienst prüft das Passwort gegen
   `MOONPOOL_WEB_PASSWORD_HASH` (scrypt, konstante Laufzeit – auch bei falschem Benutzernamen).
2. Der Dienst fordert beim Gateway einen Code an (`POST /api/web-login/challenge` mit IP und User-Agent des Browsers).
   Der Gateway schickt eine Push-Mitteilung an alle Telefone und eine Nachricht an alle geöffneten Apps.
3. Die App zeigt den Code groß an, dazu Browser/Betriebssystem und IP. Mit **„Das war ich nicht“** lehnst du die
   Anmeldung ab – der Browser bekommt dann `challenge_denied`.
4. Code im Browser eingeben → `POST /auth/second-factor` → der Gateway prüft (höchstens 5 Versuche, Code 120 s
   gültig). Danach bekommt der Browser eine neue Session-ID (Schutz vor Session Fixation).

Der Zwischenzustand „Passwort ok, Code ausstehend“ gilt höchstens 5 Minuten; `POST /auth/resend` fordert bis zu
3 neue Codes an (frühestens alle 15 s). Nachrichten `web_login*` des Gateways werden aus dem WebSocket zum Browser
herausgefiltert, und `/api/web-login/*` ist für den Browser gesperrt (`404`): Der Code kommt nur aufs Telefon.

## Einrichtung (Docker Compose, z. B. Coolify)

### 1. Tailnet-Zugang für den Container

Der Compose-Stack bringt einen eigenen Tailscale-Client mit (Service `tailscale`, Image `tailscale/tailscale`).
`web` teilt sich dessen Netzwerk-Namespace (`network_mode: service:tailscale`) und erreicht den Gateway über die
Tailscale-IP des Macs. **Nur dieser Stack** ist im Tailnet – der Host (Coolify-VM, Hetzner-Server, Rechner im eigenen
Netz) muss Tailscale weder installiert haben noch den Mac erreichen. Der Gateway nimmt Tailnet-Adressen ohnehin an;
`MOONPOOL_ALLOW_CLIENTS` ist nicht nötig.

1. **Tailnet-Richtlinie** (Admin-Konsole → Access controls): eigenes Tag anlegen und dem Container nur den
   Gateway-Port auf dem Mac erlauben. Wichtig: Eine Regel mit `"src": ["*"]` gilt auch für getaggte Geräte – die
   Standardregel „alle dürfen alles“ also auf `autogroup:member` umstellen.

   ```jsonc
   {
     "tagOwners": { "tag:moonpool-web": ["autogroup:admin"] },
     "hosts":     { "moonpool-mac": "100.101.102.103" },          // Tailscale-IP des Macs
     "grants": [
       // eigene Geräte wie bisher
       { "src": ["autogroup:member"], "dst": ["*"], "ip": ["*"] },
       // MoonPool Web: nur Gateway (7777) bzw. `tailscale serve` (443) auf dem Mac
       { "src": ["tag:moonpool-web"], "dst": ["moonpool-mac"], "ip": ["tcp:7777", "tcp:443"] }
     ]
   }
   ```

   Ein getaggtes Gerät verliert die Rechte seines Erstellers – mehr als diese Regel darf der Container nicht.
   Zusätzlich startet der Sidecar mit `--shields-up`: Aus dem Tailnet kommt niemand an den Container heran.
2. **Auth-Key** (Admin-Konsole → Settings → Keys → *Generate auth key*): *Reusable* an, *Ephemeral* aus,
   *Tags* → `tag:moonpool-web`. Als `TS_AUTHKEY` setzen. Er wird nur bei der ersten Anmeldung gebraucht
   (`TS_AUTH_ONCE`), danach liegt der Node-Schlüssel im Volume `tailscale-state` (bzw. `TS_STATE_DIR`). Läuft der
   Key ab, bleibt der Container angemeldet; getaggte Geräte haben keinen Key-Ablauf.
3. `MOONPOOL_GATEWAY_URL` = Tailscale-IP des Macs, z. B. `http://100.101.102.103:7777` (mit `tailscale serve`:
   `https://100.101.102.103` geht nicht wegen des Zertifikats – dann MagicDNS, siehe unten).

Der Sidecar braucht `/dev/net/tun` sowie `NET_ADMIN` und `NET_RAW` (sonst keine Capabilities, `no-new-privileges`),
damit `fetch` und WebSocket von `web` das Tailnet ohne Proxy erreichen. Er meldet sich gesund, sobald er eine
Tailnet-Adresse hat; erst dann startet `web`.

**MagicDNS** (`https://mac.tailnet.ts.net` mit `tailscale serve` auf dem Mac): `TS_ACCEPT_DNS=true` setzen und in
der Richtlinie `tcp:443` freigeben.

Prüfen: `docker compose exec tailscale tailscale status` (Mac sichtbar?) und
`docker compose exec tailscale wget -qO- http://100.101.102.103:7777/api/health` → `{"ok":true,…}`.

Gateway-Token auf dem Mac ausgeben: `moonpool-gateway --print-token`.

### 2. Passwort-Hash erzeugen

Der Dienst speichert kein Klartext-Passwort, sondern einen scrypt-Hash (`scrypt:<N>:<r>:<p>:<salt>:<hash>`, ohne
`$`, damit Compose nichts ersetzt). Das Passwort braucht mindestens 12 Zeichen.

```bash
# mit Node ≥ 23.6 (kein npm install nötig)
cd web && npm run hash-password

# oder mit Docker, ohne Compose (der Stack bräuchte sonst schon den Tailscale-Key)
docker build -t moonpool-web . && docker run --rm -it moonpool-web hash-password
```

Das Skript fragt das Passwort zweimal ab (ohne Anzeige) und gibt `MOONPOOL_WEB_PASSWORD_HASH=scrypt:…` aus.
Nicht-interaktiv: `printf '%s\n' "$PASSWORT" | npm run -s hash-password`.

Ohne Terminal: In der MoonPool-App unter Server → „Passwort-Hash für MoonPool Web“ (Gateway ab Feature
`web-password-hash`, `POST /api/web-login/hash`) – Passwort zweimal eingeben, Zeile kopieren.

Ein neuer Hash (oder ein anderer Benutzername) meldet alle Browser ab.

### 3. Ressource anlegen

1. Neue Ressource → *Public/Private Repository* → `https://github.com/benkrebs/MoonPoolKit`, Branch `main`
   (oder ein Release-Tag).
2. Build Pack **Docker Compose**, Base Directory `/web`, Docker Compose Location `/docker-compose.yml`.
3. Umgebungsvariablen setzen (Coolify markiert die Pflichtvariablen aus `${VAR:?…}`), siehe
   [Konfiguration](#konfiguration): `TS_AUTHKEY`, `MOONPOOL_WEB_USER`, `MOONPOOL_WEB_PASSWORD_HASH`,
   `MOONPOOL_GATEWAY_URL`, `MOONPOOL_GATEWAY_TOKEN`. Key, Token und Hash als „Is Secret“ markieren.
4. Port: `WEB_PORT` (Standard `8090`) und `WEB_BIND_ADDRESS` (am besten die LAN-IP der VM; `127.0.0.1`, wenn
   Coolifys eigener Traefik davor sitzt). Die Portfreigabe hängt am Service `tailscale`, weil `web` dessen Netz nutzt.
5. Datenverzeichnis: `WEB_DATA_DIR` auf einen absoluten Pfad setzen und dem Container-Benutzer (UID 1000) geben:

   ```bash
   sudo mkdir -p /srv/moonpool-web && sudo chown 1000:1000 /srv/moonpool-web
   ```

   Ist das Verzeichnis nicht beschreibbar, läuft der Dienst trotzdem, hält Sessions und Layouts aber nur im
   Speicher und schreibt beim Start einen Fehler mit genau diesem Befehl ins Log.
6. Deploy. Prüfen: `curl http://<vm>:8090/health` → `{"ok":true,"version":"…","gateway":"up"}`.

Der Container `web` hat einen `HEALTHCHECK`, läuft als Benutzer `node` (UID 1000) mit read-only Dateisystem
(`/tmp` als tmpfs), ohne Capabilities und mit `no-new-privileges`. Logs: höchstens 2 × 10 MB je Container.

Ohne Coolify (eigenes Netz, Hetzner …): `cp .env.example .env`, Werte eintragen, `docker compose up -d --build`.

### 4. HTTPS davor: nginx oder Traefik

Der Dienst spricht nur HTTP; TLS übernimmt ein Reverse Proxy. Wichtig: **WebSocket-Upgrade** (`/ws`, `/web/…`),
große Uploads (bis 2 GiB) und die Forwarded-Header. Die Adresse des Proxys muss in `TRUSTED_PROXIES` stehen
(Standard: Loopback und private Netze), sonst gelten `X-Forwarded-For/-Proto/-Host` nicht.

**Externer nginx:**

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    http2 on;
    server_name moonpool.example.org;
    # ssl_certificate …; ssl_certificate_key …;
    add_header Strict-Transport-Security "max-age=31536000" always;

    client_max_body_size 2g;
    proxy_request_buffering off;
    proxy_buffering off;

    location / {
        proxy_pass http://192.168.1.50:8090;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 1h;
        proxy_send_timeout 1h;
    }
}
```

**Traefik (z. B. Coolifys Proxy):** In Coolify beim Service `tailscale` die Domain eintragen
(`https://moonpool.example.org:8080` – der Port ist der Container-Port von `web`, der im Netz des Sidecars
lauscht). Traefik leitet WebSockets ohne weitere Einstellung weiter und setzt `X-Forwarded-*`; sein Docker-Netz liegt
in den privaten Bereichen von `TRUSTED_PROXIES`. Die Portfreigabe dann mit `WEB_BIND_ADDRESS=127.0.0.1` auf den
Host beschränken.

Mit HTTPS davor setzt `COOKIE_SECURE=auto` das `Secure`-Flag anhand von `X-Forwarded-Proto`; wer sichergehen will,
setzt `COOKIE_SECURE=true`.

## Konfiguration

| Variable | Pflicht | Default | Bedeutung |
|---|---|---|---|
| `WEB_BIND_ADDRESS` | nein (nur Compose) | `0.0.0.0` | Host-Adresse der Portfreigabe |
| `WEB_PORT` | nein (nur Compose) | `8090` | Host-Port; Container-Port ist fest `8080` |
| `WEB_DATA_DIR` | nein (nur Compose) | `./data` | Host-Verzeichnis für `/data` (Sessions, Layouts); UID 1000 |
| `TS_AUTHKEY` | ja (nur Compose) | – | Tailscale-Auth-Key mit `tag:moonpool-web` (reusable, nicht ephemeral) |
| `TS_STATE_DIR` | nein (nur Compose) | Volume `tailscale-state` | Tailscale-Zustand (Node-Schlüssel); oder absoluter Host-Pfad |
| `TS_HOSTNAME` | nein (nur Compose) | `moonpool-web` | Gerätename im Tailnet |
| `TS_EXTRA_ARGS` | nein (nur Compose) | `--advertise-tags=tag:moonpool-web --shields-up` | weitere Flags für `tailscale up`; Tag muss zum Auth-Key passen |
| `TS_ACCEPT_DNS` | nein (nur Compose) | `false` | `true` = MagicDNS-Namen (`*.ts.net`) auflösen |
| `PORT` | nein | `8080` | Port im Container |
| `DATA_DIR` | nein | `/data` | Datenverzeichnis im Container |
| `MOONPOOL_WEB_USER` | ja | – | Benutzername (1–64 Zeichen `A–Z a–z 0–9 . _ @ -`) |
| `MOONPOOL_WEB_PASSWORD_HASH` | ja | – | `scrypt:<N>:<r>:<p>:<salt>:<hash>` aus `hash-password` |
| `MOONPOOL_GATEWAY_URL` | ja | – | Tailscale-Adresse, z. B. `http://100.101.102.103:7777` oder `https://mac.tailnet.ts.net` |
| `MOONPOOL_GATEWAY_TOKEN` | ja | – | Gateway-Token (`moonpool-gateway --print-token`) |
| `MOONPOOL_WEB_2FA` | nein | `app` | `app` = Code aus der iOS-App; `off` nur für Tests (Warnung im Log) |
| `SESSION_IDLE_MIN` | nein | `720` | Abmeldung nach so vielen Minuten ohne Aktivität |
| `SESSION_MAX_DAYS` | nein | `7` | absolute Lebensdauer einer Session (höchstens 365) |
| `COOKIE_SECURE` | nein | `auto` | `auto` (HTTPS laut `X-Forwarded-Proto` eines vertrauenswürdigen Proxys), `true`, `false` |
| `TRUSTED_PROXIES` | nein | Loopback + private Netze | IPs/CIDR, deren `X-Forwarded-*` gilt; `none` = nur Socket-Adresse |
| `LOG_LEVEL` | nein | `info` | `debug`, `info`, `warn`, `error` |

Fehlerhafte Konfiguration: Der Prozess meldet **alle** Probleme auf stderr (`config error: …`) und beendet sich mit
Exit-Code 78 (`EX_CONFIG`). `SIGTERM`/`SIGINT` beenden geordnet (WebSockets werden mit 1001 geschlossen, laufende
Anfragen dürfen bis 10 s fertig werden, Sessions werden gespeichert).

## Endpunkte

Fehler haben die Form `{"error": {"code": "…", "message": "…"}}` (Sprache nach `Accept-Language`, Deutsch als
Standard); jede Antwort trägt `X-Request-Id`.

| Endpunkt | Bedeutung |
|---|---|
| `GET /health` | `{ok, version, gateway: "up"\|"down"}` ohne Anmeldung; Gateway-Status 10 s gecacht |
| `GET /auth/state` | `{stage: "login"\|"second_factor"\|"ok", user?, second_factor?, lang_hint}` |
| `POST /auth/login` | `{username, password}` → `second_factor` (bzw. `ok` bei `MOONPOOL_WEB_2FA=off`); `401 invalid_credentials`, `429 rate_limited` (`retry_after_s`), `502 gateway_unreachable` |
| `POST /auth/second-factor` | `{code}` → `{stage:"ok", user}`; `401 code_invalid` (`attempts_left`), `410 challenge_gone`, `410 challenge_denied` |
| `POST /auth/resend` | neuer Code → `{stage:"second_factor", second_factor}` |
| `POST /auth/logout` | `{ok:true}`; schließt auch die WebSockets der Session |
| `GET/PUT /app-api/layout` | `{layout}` pro Benutzer, ≤ 512 KiB |
| `GET/PUT /app-api/prefs` | `{prefs}` pro Benutzer, ≤ 64 KiB |
| `GET /app-api/me` | `{user, gateway: {url_host, reachable}, session: {created_at, expires_at}}` |
| `/api/*`, `/web/*` | an den Gateway (Session nötig, sonst `401 unauthenticated`); `/api/web-login/*` → `404` |
| `/raw/<cap>/…` | an den Gateway, nur GET/HEAD, ohne Session: die Capability aus `/api/fs/link` (1 h gültig, auf einen Ordner beschränkt) ist die Berechtigung – nötig, weil sandboxed iframes (HTML-Vorschau) kein Cookie senden |
| `/ws` | WebSocket zum Gateway (`/ws?<query>`), ohne `web_login*`-Nachrichten |

Weitere Fehlercodes: `origin_mismatch` (403), `gateway_auth_failed` (502, Gateway lehnt das Token ab),
`web_login_unavailable` (502, Gateway ohne Web-Anmeldung), `gateway_error`, `body_too_large`, `invalid_json`,
`unsupported_media_type`, `invalid_request`, `method_not_allowed`, `not_found`, `internal`.

## Sicherheit

- **Eine Web-Session hat vollen Zugriff auf den Gateway** – also auf die Terminals deiner Agents. Starkes Passwort,
  nur über HTTPS, zweiten Faktor eingeschaltet lassen. Optional zusätzlich am nginx per IP oder Client-Zertifikat
  einschränken.
- Das Gateway-Token bleibt im Container; der Browser schickt nur das Session-Cookie. `Authorization`- und
  `Cookie`-Header des Browsers werden nie weitergereicht, `Set-Cookie` des Gateways nie zurückgegeben.
- Cookie `moonpool_session`: `HttpOnly; SameSite=Strict; Path=/` (+ `Secure` bei HTTPS), 32 zufällige Byte;
  gespeichert wird nur der SHA-256-Wert. Logout und Ablauf (Leerlauf + absolute Lebensdauer) beenden die Session
  serverseitig; ein neuer Passwort-Hash meldet alle Browser ab.
- CSRF: Zusätzlich zu `SameSite=Strict` müssen alle Anfragen außer GET/HEAD und jedes WebSocket-Upgrade einen
  `Origin`-Header mit dem eigenen Host tragen (bzw. `X-Forwarded-Host` eines vertrauenswürdigen Proxys).
- Brute Force: Login-Token-Bucket pro IP (10/min), exponentielle Sperre nach 5 Fehlversuchen pro IP (30 s,
  verdoppelt bis 1 h) und nach 10 Fehlversuchen pro Benutzername (60 s bis 15 min); höchstens 2 gleichzeitige
  scrypt-Prüfungen. Den Code begrenzt der Gateway (5 Versuche, 120 s).
- Strikte Content-Security-Policy, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`.
- `TRUSTED_PROXIES` vertraut standardmäßig den privaten Netzen. Der Container darf dann nicht direkt aus dem
  Internet erreichbar sein (Portfreigabe per `WEB_BIND_ADDRESS`/Firewall auf den Proxy beschränken), sonst ließe
  sich `X-Forwarded-For` fälschen.
- Logs: JSON-Zeilen auf stdout; IP-Adressen und Session-IDs nur als Fingerabdruck, keine URLs, keine Bodies.

## Lokale Entwicklung

```bash
cd web
npm install
cp .env.example .env          # Benutzer, Gateway-URL (z. B. http://127.0.0.1:7777) und Token eintragen
npm run hash-password         # Ausgabe in .env übernehmen
npm run dev                   # Server auf :8080 (node --watch), Vite auf http://localhost:5173
```

`npm run dev` setzt lokal `DATA_DIR=./data`, `COOKIE_SECURE=false` und `LOG_LEVEL=debug`, sofern nicht anders
gesetzt. Vite leitet `/api`, `/raw`, `/web`, `/auth`, `/app-api`, `/health` und `/ws` an den Server weiter.

| Befehl | Zweck |
|---|---|
| `npm start` | nur der Server (`node server/main.ts`) |
| `npm run build` | Frontend bauen (`vite build app` → `app/dist`) |
| `npm test` | Tests (`node --test`, mit Fake-Gateway) |
| `npm run typecheck` | `tsc` für Server, Skripte und Tests |
| `npm run hash-password` | Passwort-Hash erzeugen |
