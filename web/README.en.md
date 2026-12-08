# MoonPool Web

[Deutsch](README.md) · **English**

Concise English version; the German [README.md](README.md) is canonical.

MoonPool in the browser – the same features as the iOS app, for large screens. The service runs as a Docker
container (e.g. on Coolify), signs the browser in with user name + password and a **second factor**, and then
forwards REST and WebSocket traffic to the **MoonPool Gateway** on your Mac. The gateway stays the single source of
data; the gateway token lives only in the container and never reaches the browser.

Second factor: the gateway generates a 4-digit code and shows it as a popup in the MoonPool iOS app (push
notification + message to open apps). You type the code into the browser.

```
Browser ──HTTPS (external nginx/Traefik)──▶ moonpool-web (Docker Compose: Coolify, Hetzner, own network …)
                                              │  session cookie (user/password from env + 2FA)
                                              └─tailnet (sidecar tag:moonpool-web), HTTP + WebSocket,
                                                Bearer <gateway token>──▶ Gateway (Mac) ──▶ herdr
Gateway ──push (APNs direct / relay, E2E) + WS message──▶ MoonPool iOS app: popup with the 4-digit code
```

- No framework: `node:http` + `ws`, TypeScript via Node type stripping (Node ≥ 23.6), frontend in `app/`
  (Vite + Preact + dockview), built into the image.
- State in `DATA_DIR` (`/data`): `sessions.json` (SHA-256 of session ids only), `layouts/<user>.json`,
  `prefs/<user>.json`.
- Requires a MoonPool Gateway with web sign-in (feature `web-login`) and the MoonPool iOS app paired with it.

## Sign-in flow

1. Browser → `POST /auth/login` with user name and password, checked against `MOONPOOL_WEB_PASSWORD_HASH` (scrypt,
   constant time – also for a wrong user name).
2. The service requests a code from the gateway (`POST /api/web-login/challenge` with the browser's IP and user
   agent). The gateway pushes it to all phones and sends it to all open apps.
3. The app shows the code with browser/OS and IP. **“That wasn't me”** denies the sign-in (`challenge_denied`).
4. Enter the code → `POST /auth/second-factor` → verified by the gateway (5 attempts, valid 120 s). The browser
   then gets a fresh session id (no session fixation).

“Password ok, code pending” lasts at most 5 minutes; `POST /auth/resend` requests up to 3 new codes (at most every
15 s). `web_login*` messages are filtered out of the browser's WebSocket and `/api/web-login/*` is blocked for the
browser (`404`): the code only ever goes to the phone.

## Setup (Docker Compose, e.g. Coolify)

### 1. Tailnet access for the container

The compose stack ships its own Tailscale client (service `tailscale`, image `tailscale/tailscale`). `web` shares its
network namespace (`network_mode: service:tailscale`) and reaches the gateway via the Mac's Tailscale IP. **Only this
stack** joins the tailnet – the host (Coolify VM, Hetzner server, machine on your own network) needs neither Tailscale
nor a route to the Mac. The gateway already accepts tailnet addresses; `MOONPOOL_ALLOW_CLIENTS` is not needed.

1. **Tailnet policy** (admin console → Access controls): create a tag and allow the container only the gateway port
   on the Mac. Note: a rule with `"src": ["*"]` also matches tagged devices – switch the default "allow all" rule to
   `autogroup:member`.

   ```jsonc
   {
     "tagOwners": { "tag:moonpool-web": ["autogroup:admin"] },
     "hosts":     { "moonpool-mac": "100.101.102.103" },          // the Mac's Tailscale IP
     "grants": [
       // your own devices as before
       { "src": ["autogroup:member"], "dst": ["*"], "ip": ["*"] },
       // MoonPool Web: only the gateway (7777) or `tailscale serve` (443) on the Mac
       { "src": ["tag:moonpool-web"], "dst": ["moonpool-mac"], "ip": ["tcp:7777", "tcp:443"] }
     ]
   }
   ```

   A tagged device drops its creator's permissions – the container gets nothing beyond this rule. The sidecar also
   runs with `--shields-up`: nobody in the tailnet can connect to the container.
2. **Auth key** (admin console → Settings → Keys → *Generate auth key*): *Reusable* on, *Ephemeral* off,
   *Tags* → `tag:moonpool-web`. Set it as `TS_AUTHKEY`. It is only used for the first login (`TS_AUTH_ONCE`); the
   node key then lives in the volume `tailscale-state` (or `TS_STATE_DIR`). An expired auth key does not log the
   container out; tagged devices have no key expiry.
3. `MOONPOOL_GATEWAY_URL` = the Mac's Tailscale IP, e.g. `http://100.101.102.103:7777` (for `tailscale serve` use
   MagicDNS, see below – the certificate does not match the IP).

The sidecar needs `/dev/net/tun` plus `NET_ADMIN` and `NET_RAW` (no other capabilities, `no-new-privileges`) so that
`web`'s fetch and WebSocket reach the tailnet without a proxy. It turns healthy once it has a tailnet address; only
then does `web` start.

**MagicDNS** (`https://mac.tailnet.ts.net` with `tailscale serve` on the Mac): set `TS_ACCEPT_DNS=true` and allow
`tcp:443` in the policy.

Check: `docker compose exec tailscale tailscale status` (Mac listed?) and
`docker compose exec tailscale wget -qO- http://100.101.102.103:7777/api/health` → `{"ok":true,…}`.
Gateway token: `moonpool-gateway --print-token`.

### 2. Create the password hash

Format `scrypt:<N>:<r>:<p>:<salt>:<hash>` (no `$`, so Compose does not interpolate it); at least 12 characters.

```bash
cd web && npm run hash-password                      # Node ≥ 23.6, no npm install needed
docker build -t moonpool-web . && docker run --rm -it moonpool-web hash-password   # without compose (no TS key yet)
```

The script asks twice without echo and prints `MOONPOOL_WEB_PASSWORD_HASH=scrypt:…`. Non-interactive:
`printf '%s\n' "$PASSWORD" | npm run -s hash-password`. A new hash (or user name) signs every browser out.

Without a terminal: in the MoonPool app under server → "Password hash for MoonPool Web" (gateway with feature
`web-password-hash`, `POST /api/web-login/hash`) – enter the password twice, copy the line.

### 3. Create the resource

1. New resource → *Public/Private Repository* → `https://github.com/benkrebs/MoonPoolKit`, branch `main`.
2. Build Pack **Docker Compose**, Base Directory `/web`, Docker Compose Location `/docker-compose.yml`.
3. Environment: `TS_AUTHKEY`, `MOONPOOL_WEB_USER`, `MOONPOOL_WEB_PASSWORD_HASH`, `MOONPOOL_GATEWAY_URL`,
   `MOONPOOL_GATEWAY_TOKEN` (mark key, token and hash as secret), see [Configuration](#configuration).
4. Port: `WEB_PORT` (default `8090`), `WEB_BIND_ADDRESS` (the VM's LAN IP; `127.0.0.1` behind Coolify's Traefik).
   The port mapping sits on service `tailscale` because `web` uses its network.
5. Data directory: set `WEB_DATA_DIR` to an absolute path owned by UID 1000:
   `sudo mkdir -p /srv/moonpool-web && sudo chown 1000:1000 /srv/moonpool-web`. If it is not writable the service
   keeps sessions and layouts in memory only and logs this command at startup.
6. Deploy and check `curl http://<vm>:8090/health` → `{"ok":true,"version":"…","gateway":"up"}`.

The `web` container has a `HEALTHCHECK`, runs as `node` (UID 1000) with a read-only root filesystem (`/tmp` tmpfs),
no capabilities and `no-new-privileges`; logs are capped at 2 × 10 MB per container.

Without Coolify (own network, Hetzner …): `cp .env.example .env`, fill in the values, `docker compose up -d --build`.

### 4. HTTPS in front: nginx or Traefik

The service speaks plain HTTP. The reverse proxy must pass **WebSocket upgrades** (`/ws`, `/web/…`), large uploads
(up to 2 GiB) and the forwarded headers; its address must be in `TRUSTED_PROXIES` (default: loopback and private
ranges).

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    http2 on;
    server_name moonpool.example.org;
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

**Traefik (e.g. Coolify's proxy):** set the domain on service `tailscale` as `https://moonpool.example.org:8080`
(`web`'s container port, listening in the sidecar's network). Traefik forwards WebSockets and sets `X-Forwarded-*`
out of the box; restrict the port mapping with `WEB_BIND_ADDRESS=127.0.0.1`.

`COOKIE_SECURE=auto` sets `Secure` based on `X-Forwarded-Proto`; set `COOKIE_SECURE=true` to be explicit.

## Configuration

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `WEB_BIND_ADDRESS` | no (compose only) | `0.0.0.0` | host address of the port mapping |
| `WEB_PORT` | no (compose only) | `8090` | host port; container port is fixed `8080` |
| `WEB_DATA_DIR` | no (compose only) | `./data` | host directory mounted to `/data`; UID 1000 |
| `TS_AUTHKEY` | yes (compose only) | – | Tailscale auth key tagged `tag:moonpool-web` (reusable, not ephemeral) |
| `TS_STATE_DIR` | no (compose only) | volume `tailscale-state` | Tailscale state (node key); or an absolute host path |
| `TS_HOSTNAME` | no (compose only) | `moonpool-web` | device name in the tailnet |
| `TS_EXTRA_ARGS` | no (compose only) | `--advertise-tags=tag:moonpool-web --shields-up` | extra `tailscale up` flags; tag must match the auth key |
| `TS_ACCEPT_DNS` | no (compose only) | `false` | `true` = resolve MagicDNS names (`*.ts.net`) |
| `PORT` | no | `8080` | container port |
| `DATA_DIR` | no | `/data` | data directory inside the container |
| `MOONPOOL_WEB_USER` | yes | – | user name (1–64 chars `A–Z a–z 0–9 . _ @ -`) |
| `MOONPOOL_WEB_PASSWORD_HASH` | yes | – | `scrypt:<N>:<r>:<p>:<salt>:<hash>` from `hash-password` |
| `MOONPOOL_GATEWAY_URL` | yes | – | tailnet address, e.g. `http://100.101.102.103:7777` or `https://mac.tailnet.ts.net` |
| `MOONPOOL_GATEWAY_TOKEN` | yes | – | gateway token (`moonpool-gateway --print-token`) |
| `MOONPOOL_WEB_2FA` | no | `app` | `app` = code from the iOS app; `off` for tests only (logged as warning) |
| `SESSION_IDLE_MIN` | no | `720` | sign-out after this many idle minutes |
| `SESSION_MAX_DAYS` | no | `7` | absolute session lifetime (max 365) |
| `COOKIE_SECURE` | no | `auto` | `auto` (HTTPS per trusted `X-Forwarded-Proto`), `true`, `false` |
| `TRUSTED_PROXIES` | no | loopback + private ranges | IPs/CIDRs whose `X-Forwarded-*` count; `none` = socket address only |
| `LOG_LEVEL` | no | `info` | `debug`, `info`, `warn`, `error` |

Invalid configuration: all problems go to stderr (`config error: …`), exit code 78 (`EX_CONFIG`). `SIGTERM`/`SIGINT`
shut down gracefully (WebSockets closed with 1001, requests get up to 10 s, sessions are saved).

## Endpoints

Errors: `{"error": {"code": "…", "message": "…"}}` (language per `Accept-Language`, German default); every response
carries `X-Request-Id`.

| Endpoint | Meaning |
|---|---|
| `GET /health` | `{ok, version, gateway: "up"\|"down"}`, no auth; gateway state cached 10 s |
| `GET /auth/state` | `{stage: "login"\|"second_factor"\|"ok", user?, second_factor?, lang_hint}` |
| `POST /auth/login` | `{username, password}` → `second_factor` (`ok` with `MOONPOOL_WEB_2FA=off`); `401 invalid_credentials`, `429 rate_limited` (`retry_after_s`), `502 gateway_unreachable` |
| `POST /auth/second-factor` | `{code}` → `{stage:"ok", user}`; `401 code_invalid` (`attempts_left`), `410 challenge_gone`, `410 challenge_denied` |
| `POST /auth/resend` | new code → `{stage:"second_factor", second_factor}` |
| `POST /auth/logout` | `{ok:true}`; also closes the session's WebSockets |
| `GET/PUT /app-api/layout` | `{layout}` per user, ≤ 512 KiB |
| `GET/PUT /app-api/prefs` | `{prefs}` per user, ≤ 64 KiB |
| `GET /app-api/me` | `{user, gateway: {url_host, reachable}, session: {created_at, expires_at}}` |
| `/api/*`, `/web/*` | proxied to the gateway (session required, else `401 unauthenticated`); `/api/web-login/*` → `404` |
| `/raw/<cap>/…` | proxied to the gateway, GET/HEAD only, no session: the capability from `/api/fs/link` (valid 1 h, scoped to one folder) is the authorisation – needed because sandboxed iframes (HTML preview) send no cookie |
| `/ws` | WebSocket to the gateway (`/ws?<query>`) without `web_login*` messages |

More error codes: `origin_mismatch` (403), `gateway_auth_failed` (502, token rejected), `web_login_unavailable`
(502, gateway without web sign-in), `gateway_error`, `body_too_large`, `invalid_json`, `unsupported_media_type`,
`invalid_request`, `method_not_allowed`, `not_found`, `internal`.

## Security

- **A web session has full access to the gateway** – i.e. your agents' terminals. Use a strong password, HTTPS only,
  keep the second factor on; optionally restrict by IP or client certificate at nginx.
- The gateway token stays in the container. The browser's `Authorization`/`Cookie` headers are never forwarded,
  the gateway's `Set-Cookie` never returned.
- Cookie `moonpool_session`: `HttpOnly; SameSite=Strict; Path=/` (+ `Secure` on HTTPS), 32 random bytes; only the
  SHA-256 is stored. Logout and expiry (idle + absolute) end sessions server-side; a new password hash signs everyone
  out.
- CSRF: besides `SameSite=Strict`, every non-GET/HEAD request and every WebSocket upgrade needs an `Origin` matching
  the host (or a trusted proxy's `X-Forwarded-Host`).
- Brute force: login token bucket per IP (10/min), exponential lockout after 5 failures per IP (30 s doubling up to
  1 h) and 10 failures per user name (60 s up to 15 min); at most 2 concurrent scrypt checks. The gateway limits
  code attempts (5, 120 s).
- Strict Content-Security-Policy, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`.
- With private ranges trusted, the container must not be directly reachable from the internet (restrict the port
  mapping to the proxy), otherwise `X-Forwarded-For` could be spoofed.
- Logs: JSON lines on stdout; IPs and session ids only as fingerprints, no URLs, no bodies.

## Local development

```bash
cd web
npm install
cp .env.example .env          # user, gateway URL (e.g. http://127.0.0.1:7777) and token
npm run hash-password         # copy the output into .env
npm run dev                   # server on :8080 (node --watch), Vite on http://localhost:5173
```

`npm run dev` defaults to `DATA_DIR=./data`, `COOKIE_SECURE=false`, `LOG_LEVEL=debug`. Vite proxies `/api`, `/raw`,
`/web`, `/auth`, `/app-api`, `/health` and `/ws` to the server. Other scripts: `npm start`, `npm run build`
(`vite build app`), `npm test`, `npm run typecheck`, `npm run hash-password`.
