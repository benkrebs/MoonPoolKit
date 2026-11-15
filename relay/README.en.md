# MoonPool push relay

[Deutsch](README.md) · **English**

Stateless forwarder for Apple push notifications (APNs). It lets users of the public MoonPool iOS app (TestFlight)
receive push notifications from **their own** gateway without owning the app operator's APNs key: the gateway sends an
end-to-end encrypted notification to the relay, the relay signs the request with the APNs key and hands it to Apple.

```
iPhone/Watch ──(1) /v1/register──▶ Relay            (returns relay_token)
iPhone ──(2) relay_url, relay_token, e2e_key over the tailnet──▶ Gateway
Gateway ──(3) /v1/push (ciphertext)──▶ Relay ──HTTP/2 + JWT──▶ APNs ──▶ device (NSE decrypts)
```

- No database, no state: the `relay_token` is an HMAC over the push target.
- No runtime dependencies (only Node ≥ 23.6 with TypeScript type stripping).
- Default instance: `https://push.moonpool.appriff.de` (configurable in gateway and app).

## API

All responses are JSON; errors have the shape `{"error": {"code": "…", "message": "…"}}`.
Every response carries an `X-Request-Id` header (also in the log).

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

- `device_token`: hex, 64–512 characters (device token or Live Activity token). Lower-cased before the HMAC.
- `topic` must be listed in `RELAY_TOPICS` or be `<allowed topic>.push-type.<type>`
  (e.g. `de.example.app.push-type.liveactivity`). Watch apps need their own bundle ID in the list.
- Rate limit per client IP (`RATE_REGISTER_IP_PER_MIN`).

### `POST /v1/push`

Header `Authorization: Relay <relay_token>`

```json
{ "device_token": "<hex>", "environment": "production", "topic": "de.example.app",
  "push_type": "alert" | "background" | "widgets" | "liveactivity",
  "priority": 10, "expiration": 1900000000, "collapse_id": "pane-1",
  "payload": { "aps": { … }, "e2e": { … } } }
```

→ `{"status": <APNs status>, "apns_id": "…", "reason": "…"}` (`apns_id`/`reason` only when APNs returns them)

| Field | Rule | APNs header |
|---|---|---|
| `push_type` | required; `widgets`/`liveactivity` only with topic `….push-type.widgets` / `….push-type.liveactivity` (and vice versa) | `apns-push-type` |
| `priority` | optional, `1`, `5` or `10`; default `5` for `background`, otherwise `10`; `background` with `10` is rejected | `apns-priority` |
| `expiration` | optional, Unix seconds (integer ≥ 0; `0` = a single delivery attempt) | `apns-expiration` |
| `collapse_id` | optional, 1–64 bytes | `apns-collapse-id` |
| `payload` | required, JSON object, serialized ≤ 4096 bytes | body |

Order of checks: rate limit per IP → token format → body (≤ 16 KiB, `Content-Type: application/json`) → token check
(constant time, current and optionally previous secret) → rate limit per `relay_token` → topic allowlist → field
checks → APNs.

HTTP status of the relay response:

| APNs | Relay | Meaning for the gateway |
|---|---|---|
| 200 | 200 | delivered to APNs |
| 400 (`BadDeviceToken`, `DeviceTokenNotForTopic`, …) | 400 | check the device/token, remove it if needed |
| 410 (`Unregistered`, `ExpiredToken`) | 410 | remove the device |
| 413, 429 | 413, 429 | payload too large / too many pushes to this device |
| 403, 404, 405, 5xx | 502 | problem on the relay/APNs side (e.g. key revoked); retry later |

`status`/`reason` in the body are authoritative. If APNs is unreachable: `502 {"error":{"code":"apns_unreachable"}}`.

When authenticated with a token of the **previous** secret, the response also carries the header
`X-Relay-Token-Stale: 1` – the app should register again and pass the new token to the gateway.

Error codes: `invalid_json`, `unsupported_media_type`, `body_too_large`, `payload_too_large`,
`invalid_device_token`, `invalid_environment`, `invalid_topic`, `invalid_push_type`, `topic_push_type_mismatch`,
`invalid_priority`, `invalid_expiration`, `invalid_collapse_id`, `invalid_payload`, `unauthorized`,
`topic_not_allowed`, `rate_limited` (with `Retry-After`), `not_found`, `method_not_allowed`, `apns_unreachable`,
`internal`.

## E2E envelope

The gateway encrypts the payload it would otherwise have sent to APNs directly and sends only a plain-text placeholder:

```json
{ "aps": { "alert": { "title": "MoonPool", "body": "New message" }, "sound": "default", "mutable-content": 1 },
  "e2e": { "v": 1, "kid": "1a2b3c4d", "n": "<base64, 12 bytes>", "c": "<base64, ciphertext + 16-byte tag>" } }
```

Background pushes to the watch only carry `{"aps": {"content-available": 1}, "e2e": {…}}` on the outside.

- Scheme: AES-256-GCM, nonce `n` (12 bytes, random per message), `c` = ciphertext followed by the authentication tag,
  AAD = `v1|<kid>|<push_type>` (UTF-8; `push_type` = `alert` or `background`).
- Plain text = the complete JSON payload (including `aps`) the gateway would have sent without the relay, plus `ts`
  (Unix time in seconds). Receivers discard envelopes with a wrong AAD, without `ts` or with `ts` older than 7 days.
- Key: 32 bytes, generated by the iOS app per device × gateway and handed over when registering with the gateway
  (`POST /api/push/devices` with `relay_url`, `relay_token`, `e2e_key`, `e2e_kid`) over the tailnet.
  `kid` = first 8 hex characters of SHA-256(key); it names the key so the app can tell several gateways/keys apart.
- The Notification Service Extension (`mutable-content: 1`) or the watch app decrypts and replaces the content; without
  a matching key or with a discarded envelope the placeholder stays visible.

The relay does not inspect the envelope – it passes `payload` through unchanged.

## Threat model

**What the relay sees:** device token, topic (bundle ID), environment, push type, priority, expiration, collapse ID,
time, size and the IP address of the gateway or app. For E2E notifications also the plain-text placeholder in `aps`
(placeholder title/body, badge, sound, category) – **not** the content.

**What the relay does not see:** the content of encrypted notifications, the E2E key (it travels only over the tailnet
from the app to the gateway), the gateway token.

**What the relay does not prevent:**
- An operator with access to the relay can analyze metadata (who gets pushes when and how often) and send arbitrary
  pushes to registered devices with the APNs key – including fake placeholders. Without valid decryption the NSE shows
  only the placeholder; an attacker without the E2E key cannot forge content.
- The relay does not enforce encryption; it forwards what the gateway sends. The MoonPool gateway encrypts
  notifications (`alert`) and watch data (`background`, decrypted by the watch app). `liveactivity` pushes are
  processed by iOS itself – they cannot be encrypted and therefore contain only low-content counters, start time,
  offline flag, token sum and quota usage/reset; `widgets` pushes are pure reload signals.
- `/v1/register` is not authenticated: whoever knows a device token gets a `relay_token` and can send pushes to that
  device (up to the rate limit). Device tokens are not public but not a secret in the cryptographic sense (see
  "Future hardening").
- Whoever knows `RELAY_SECRET` can compute `relay_token`s for any device. Protect the secret like the APNs key.

**Logs:** JSON lines on stdout. Payloads are never logged; device and relay tokens only as a shortened SHA-256
fingerprint (12 hex characters), IP addresses only as a salted fingerprint (salt per process start). URLs are not
logged raw.

## Configuration

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `PORT` | no | `8080` | HTTP port |
| `RELAY_PORT` | no (Compose only) | `8089` | host port of the port mapping (target of the external nginx) |
| `RELAY_BIND_ADDRESS` | no (Compose only) | `0.0.0.0` | host address of the port mapping |
| `RELAY_SECRET` | yes | – | HMAC key for `relay_token`, ≥ 32 bytes (`openssl rand -base64 48`) |
| `RELAY_SECRET_PREVIOUS` | no | – | previous secret during a rotation (only verified, never issued) |
| `APNS_KEY_ID` | yes | – | key ID (10 characters) from `AuthKey_<KEY_ID>.p8` |
| `APNS_TEAM_ID` | yes | – | team ID (10 characters) of the Apple Developer account |
| `APNS_PRIVATE_KEY` | one of both | – | content of the `.p8` (PEM; line breaks also as `\n` or fully base64-encoded) |
| `APNS_PRIVATE_KEY_FILE` | one of both | – | path to the `.p8` in the container |
| `RELAY_TOPICS` | yes | – | allowed topics, comma list (app bundle ID, watch bundle ID, …) |
| `RATE_REGISTER_IP_PER_MIN` | no | `30` | registrations per minute and IP |
| `RATE_PUSH_IP_PER_MIN` | no | `600` | pushes per minute and IP |
| `RATE_PUSH_TOKEN_PER_MIN` | no | `120` | pushes per minute and `relay_token` |
| `TRUSTED_PROXIES` | no | – (Compose: private networks) | IPs/CIDR ranges whose `X-Forwarded-For` is honored |
| `LOG_LEVEL` | no | `info` | `debug`, `info`, `warn`, `error` |

Rate limits are in-memory token buckets: the value is also the allowed burst; `0` disables the limit. With several
relay instances the limit applies per instance.

`TRUSTED_PROXIES`: `X-Forwarded-For` is evaluated only when the direct peer is in the list (from the right, the first
untrusted entry is the client). Without an entry the socket address counts – behind a reverse proxy all clients then
share one IP limit. With an external nginx, add its address. The relay must not be reachable directly from the
internet at the same time when private networks are trusted (restrict the port mapping to the nginx VM via
`RELAY_BIND_ADDRESS`/firewall).

Invalid configuration: the process reports **all** problems on stderr (`config error: …`) and exits with code 78
(`EX_CONFIG`). `SIGTERM`/`SIGINT` shut down gracefully (running requests get up to 10 s to finish).

## Deployment on Coolify (`push.moonpool.appriff.de`)

1. New resource → *Public/Private Repository* → `https://github.com/benkrebs/MoonPoolKit`, branch `main`
   (or a release tag).
2. Build pack **Docker Compose**, base directory `/relay`, Docker Compose location `/docker-compose.yml`.
3. Port mapping instead of a Coolify domain: set `RELAY_PORT` (default `8089`) and `RELAY_BIND_ADDRESS`,
   `TRUSTED_PROXIES` to the nginx VM. The external nginx terminates TLS for `https://push.moonpool.appriff.de` and
   forwards via `proxy_pass http://<coolify-vm>:<RELAY_PORT>` (set `X-Forwarded-For`).
4. Set the environment variables (Coolify marks the required variables from `${VAR:?…}`):
   `RELAY_SECRET`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `RELAY_TOPICS` and `APNS_PRIVATE_KEY` *or*
   `APNS_PRIVATE_KEY_FILE`. Mark secrets as "Is Secret"/not available at build time.
   For the MoonPool app: `RELAY_TOPICS=de.appriff.moonpool,de.appriff.moonpool.watchkitapp` – the relay derives
   `de.appriff.moonpool.push-type.liveactivity` (Live Activity) and
   `de.appriff.moonpool.watchkitapp.push-type.widgets` (watch complications) itself.
5. Deploy. Check: `curl https://push.moonpool.appriff.de/health` → `{"ok":true,"version":"…"}`.
   The container has a `HEALTHCHECK`, runs as user `node` (UID 1000) with a read-only file system and without
   capabilities.

### Variant: APNs key as a file

Instead of copying the PEM text into a variable:

- **Coolify:** *Persistent Storage* → *Add* → *File Mount*, destination `/run/secrets/apns_auth_key.p8`, paste the
  `.p8` content; then set `APNS_PRIVATE_KEY_FILE=/run/secrets/apns_auth_key.p8` and leave `APNS_PRIVATE_KEY` empty.
  The file must be readable for UID 1000.
- **Docker Compose without Coolify:** use a Compose secret:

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

Locally without Docker: `RELAY_SECRET=… APNS_KEY_ID=… APNS_TEAM_ID=… APNS_PRIVATE_KEY_FILE=… RELAY_TOPICS=… npm start`.

## Rotation

**`RELAY_SECRET`** (e.g. yearly or on suspicion):
1. `RELAY_SECRET_PREVIOUS` = old secret, `RELAY_SECRET` = new secret, redeploy.
2. New registrations get tokens of the new secret; old tokens keep working, responses carry `X-Relay-Token-Stale: 1`.
   The app registers again on launch and on token change and reports the new `relay_token` to the gateway.
3. After a transition period (e.g. 30 days) remove `RELAY_SECRET_PREVIOUS` and redeploy. Devices that have not
   registered again by then get `401` and have to open the app once.

With a compromised secret skip step 1 (switch immediately without `RELAY_SECRET_PREVIOUS`).

**APNs key:** create a new key with APNs permission in the Apple Developer portal, replace `APNS_KEY_ID` and
`APNS_PRIVATE_KEY`/file, deploy, then revoke the old key. `relay_token`s stay valid (they do not depend on the APNs
key). A revoked or wrong key shows up as `502` with `status: 403` and `reason: InvalidProviderToken` in the log.

## Limits and future hardening

- **App Attest / DeviceCheck on `/v1/register`:** the app could send an App Attest assertion on registration that the
  relay verifies with Apple. Then only genuine installations of the app would get a `relay_token`. Not implemented
  yet; until then only rate limits and the secrecy of device tokens limit abuse.
- Tokens do not expire; revoking single devices is only possible by rotating the secret.
- Rate limits are per instance and are lost on restart.
- No envelope check: the relay does not enforce that `alert` payloads are encrypted.
- VoIP, complication and location pushes are not supported.

## Development

```sh
npm test            # node --test, no network (fake APNs as a local HTTP/2 server)
npm run typecheck   # tsc -p .
docker build -t moonpool-push-relay .
```

Structure: `src/main.ts` (startup, signals), `src/config.ts` (environment), `src/server.ts` (HTTP API),
`src/apns.ts` (APNs client, HTTP/2, ES256 JWT, 50 min cache), `src/ratelimit.ts`, `src/log.ts`.
