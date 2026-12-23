# Third-Party Notices – MoonPoolKit

Stand: 14. November 2026. MoonPoolKit steht unter der MIT-Lizenz (siehe [`LICENSE`](LICENSE)),
Copyright © 2026 Benjamin Krebs.

MoonPoolKit enthält nur eigenen Code und eigene Inhalte (Skripte, MCP-Server, Skills, Agents, Prompts, Katalog,
Vorlagen, Push-Relay). **Fremde Software wird nicht mitgeliefert**: npm-Abhängigkeiten werden beim
Nutzer per `npm ci` aus der npm-Registry installiert, fremde Werkzeuge über ihre offiziellen
Installationsmethoden (siehe `catalog/tools.json`). Deshalb enthält diese Datei keine fremden Lizenztexte; die
Lizenztexte der installierten Pakete liegen nach der Installation unter `node_modules/<paket>/`.

Arten der Nutzung:

- **per npm beim Nutzer installiert** – Abhängigkeit eines Kit-Pakets, wird nicht verteilt.
- **nur aus Originalquelle installiert** – Kit-Skripte bzw. der MoonPool-Setup-Assistent rufen die offizielle
  Installationsmethode des Herstellers auf.
- **nur verlinkt** – Dienst oder Software, auf die das Kit verweist bzw. die es über eine API nutzt.
- **beim Image-Build bezogen** – Docker-Basis-Image, das Coolify/Docker beim Bauen aus der Originalquelle lädt.

## npm-Abhängigkeiten der MCP-Server (`mcp-servers/asc-beta-feedback`, `mcp-servers/testflight-upload`)

Direkte Abhängigkeiten: `@modelcontextprotocol/sdk`, `zod`; darunter alle transitiven Produktionsabhängigkeiten
(ermittelt aus `package-lock.json` des Kits, Stand 14.11.2026, ohne `dev`-Pakete; 92 Pakete). Bei Änderungen
an der Lockfile neu erzeugen. Das Push-Relay (`relay/`) hat keine npm-Laufzeitabhängigkeiten.

| Komponente | Version/Stand | Lizenz (SPDX) | Quelle | Art der Nutzung |
|---|---|---|---|---|
| `@modelcontextprotocol/sdk` (direkt) | 1.32.2 | MIT | https://github.com/modelcontextprotocol/typescript-sdk | per npm beim Nutzer installiert |
| `zod` (direkt) | 4.6.7 | MIT | https://github.com/colinhacks/zod | per npm beim Nutzer installiert |
| `accepts` | 2.0.0 | MIT | https://github.com/jshttp/accepts | per npm beim Nutzer installiert |
| `ajv` | 8.20.0 | MIT | https://github.com/ajv-validator/ajv | per npm beim Nutzer installiert |
| `ajv-formats` | 3.0.1 | MIT | https://github.com/ajv-validator/ajv-formats | per npm beim Nutzer installiert |
| `body-parser` | 2.4.0 | MIT | https://github.com/expressjs/body-parser | per npm beim Nutzer installiert |
| `bytes` | 3.1.2 | MIT | https://github.com/visionmedia/bytes.js | per npm beim Nutzer installiert |
| `call-bind-apply-helpers` | 1.0.2 | MIT | https://github.com/ljharb/call-bind-apply-helpers | per npm beim Nutzer installiert |
| `call-bound` | 1.0.4 | MIT | https://github.com/ljharb/call-bound | per npm beim Nutzer installiert |
| `content-disposition` | 2.0.1 | MIT | https://github.com/jshttp/content-disposition | per npm beim Nutzer installiert |
| `content-type` | 1.0.5 | MIT | https://github.com/jshttp/content-type | per npm beim Nutzer installiert |
| `content-type` | 2.1.0 | MIT | https://github.com/jshttp/content-type | per npm beim Nutzer installiert |
| `cookie` | 0.7.2 | MIT | https://github.com/jshttp/cookie | per npm beim Nutzer installiert |
| `cookie-signature` | 1.2.2 | MIT | https://github.com/visionmedia/node-cookie-signature | per npm beim Nutzer installiert |
| `cors` | 2.8.6 | MIT | https://github.com/expressjs/cors | per npm beim Nutzer installiert |
| `cross-spawn` | 7.0.6 | MIT | https://github.com/moxystudio/node-cross-spawn | per npm beim Nutzer installiert |
| `debug` | 4.4.3 | MIT | https://github.com/debug-js/debug | per npm beim Nutzer installiert |
| `depd` | 2.0.0 | MIT | https://github.com/dougwilson/nodejs-depd | per npm beim Nutzer installiert |
| `dunder-proto` | 1.0.1 | MIT | https://github.com/es-shims/dunder-proto | per npm beim Nutzer installiert |
| `ee-first` | 1.1.1 | MIT | https://github.com/jonathanong/ee-first | per npm beim Nutzer installiert |
| `encodeurl` | 2.0.3 | MIT | https://github.com/pillarjs/encodeurl | per npm beim Nutzer installiert |
| `es-define-property` | 1.0.1 | MIT | https://github.com/ljharb/es-define-property | per npm beim Nutzer installiert |
| `es-errors` | 1.3.0 | MIT | https://github.com/ljharb/es-errors | per npm beim Nutzer installiert |
| `es-object-atoms` | 1.1.2 | MIT | https://github.com/ljharb/es-object-atoms | per npm beim Nutzer installiert |
| `escape-html` | 1.0.3 | MIT | https://github.com/component/escape-html | per npm beim Nutzer installiert |
| `etag` | 1.8.1 | MIT | https://github.com/jshttp/etag | per npm beim Nutzer installiert |
| `eventsource` | 3.0.7 | MIT | https://github.com/EventSource/eventsource | per npm beim Nutzer installiert |
| `eventsource-parser` | 3.1.1 | MIT | https://github.com/rexxars/eventsource-parser | per npm beim Nutzer installiert |
| `express` | 5.3.0 | MIT | https://github.com/expressjs/express | per npm beim Nutzer installiert |
| `express-rate-limit` | 8.7.4 | MIT | https://github.com/express-rate-limit/express-rate-limit | per npm beim Nutzer installiert |
| `fast-deep-equal` | 3.1.3 | MIT | https://github.com/epoberezkin/fast-deep-equal | per npm beim Nutzer installiert |
| `fast-uri` | 3.1.9 | BSD-3-Clause | https://github.com/fastify/fast-uri | per npm beim Nutzer installiert |
| `finalhandler` | 2.1.1 | MIT | https://github.com/pillarjs/finalhandler | per npm beim Nutzer installiert |
| `forwarded` | 0.2.0 | MIT | https://github.com/jshttp/forwarded | per npm beim Nutzer installiert |
| `fresh` | 2.0.0 | MIT | https://github.com/jshttp/fresh | per npm beim Nutzer installiert |
| `function-bind` | 1.1.2 | MIT | https://github.com/Raynos/function-bind | per npm beim Nutzer installiert |
| `get-intrinsic` | 1.3.0 | MIT | https://github.com/ljharb/get-intrinsic | per npm beim Nutzer installiert |
| `get-proto` | 1.0.1 | MIT | https://github.com/ljharb/get-proto | per npm beim Nutzer installiert |
| `gopd` | 1.2.0 | MIT | https://github.com/ljharb/gopd | per npm beim Nutzer installiert |
| `has-symbols` | 1.1.0 | MIT | https://github.com/inspect-js/has-symbols | per npm beim Nutzer installiert |
| `hasown` | 2.0.4 | MIT | https://github.com/inspect-js/hasOwn | per npm beim Nutzer installiert |
| `hono` | 4.13.18 | MIT | https://github.com/honojs/hono | per npm beim Nutzer installiert |
| `@hono/node-server` | 2.1.8 | MIT | https://github.com/honojs/node-server | per npm beim Nutzer installiert |
| `http-errors` | 2.0.1 | MIT | https://github.com/jshttp/http-errors | per npm beim Nutzer installiert |
| `iconv-lite` | 0.7.3 | MIT | https://github.com/pillarjs/iconv-lite | per npm beim Nutzer installiert |
| `inherits` | 2.0.4 | ISC | https://github.com/isaacs/inherits | per npm beim Nutzer installiert |
| `ip-address` | 10.7.6 | MIT | https://github.com/beaugunderson/ip-address | per npm beim Nutzer installiert |
| `ipaddr.js` | 1.9.1 | MIT | https://github.com/whitequark/ipaddr.js | per npm beim Nutzer installiert |
| `is-promise` | 4.0.0 | MIT | https://github.com/then/is-promise | per npm beim Nutzer installiert |
| `isexe` | 2.0.0 | ISC | https://github.com/isaacs/isexe | per npm beim Nutzer installiert |
| `jose` | 6.2.17 | MIT | https://github.com/panva/jose | per npm beim Nutzer installiert |
| `json-schema-traverse` | 1.0.0 | MIT | https://github.com/epoberezkin/json-schema-traverse | per npm beim Nutzer installiert |
| `json-schema-typed` | 8.0.2 | BSD-2-Clause | https://github.com/RemyRylan/json-schema-typed | per npm beim Nutzer installiert |
| `math-intrinsics` | 1.1.0 | MIT | https://github.com/es-shims/math-intrinsics | per npm beim Nutzer installiert |
| `media-typer` | 1.1.1 | MIT | https://github.com/jshttp/media-typer | per npm beim Nutzer installiert |
| `merge-descriptors` | 2.0.0 | MIT | https://github.com/sindresorhus/merge-descriptors | per npm beim Nutzer installiert |
| `mime-db` | 1.54.0 | MIT | https://github.com/jshttp/mime-db | per npm beim Nutzer installiert |
| `mime-types` | 3.0.2 | MIT | https://github.com/jshttp/mime-types | per npm beim Nutzer installiert |
| `ms` | 2.1.3 | MIT | https://github.com/vercel/ms | per npm beim Nutzer installiert |
| `negotiator` | 1.1.0 | MIT | https://github.com/jshttp/negotiator | per npm beim Nutzer installiert |
| `object-assign` | 4.1.1 | MIT | https://github.com/sindresorhus/object-assign | per npm beim Nutzer installiert |
| `object-inspect` | 1.13.4 | MIT | https://github.com/inspect-js/object-inspect | per npm beim Nutzer installiert |
| `on-finished` | 2.4.2 | MIT | https://github.com/jshttp/on-finished | per npm beim Nutzer installiert |
| `once` | 1.4.0 | ISC | https://github.com/isaacs/once | per npm beim Nutzer installiert |
| `parseurl` | 1.3.3 | MIT | https://github.com/pillarjs/parseurl | per npm beim Nutzer installiert |
| `path-key` | 3.1.1 | MIT | https://github.com/sindresorhus/path-key | per npm beim Nutzer installiert |
| `path-to-regexp` | 8.4.2 | MIT | https://github.com/pillarjs/path-to-regexp | per npm beim Nutzer installiert |
| `pkce-challenge` | 5.0.1 | MIT | https://github.com/crouchcd/pkce-challenge | per npm beim Nutzer installiert |
| `proxy-addr` | 2.0.8 | MIT | https://github.com/jshttp/proxy-addr | per npm beim Nutzer installiert |
| `qs` | 6.17.1 | BSD-3-Clause | https://github.com/ljharb/qs | per npm beim Nutzer installiert |
| `range-parser` | 1.3.0 | MIT | https://github.com/jshttp/range-parser | per npm beim Nutzer installiert |
| `raw-body` | 3.0.2 | MIT | https://github.com/stream-utils/raw-body | per npm beim Nutzer installiert |
| `require-from-string` | 2.0.2 | MIT | https://github.com/floatdrop/require-from-string | per npm beim Nutzer installiert |
| `router` | 2.2.0 | MIT | https://github.com/pillarjs/router | per npm beim Nutzer installiert |
| `safer-buffer` | 2.1.2 | MIT | https://github.com/ChALkeR/safer-buffer | per npm beim Nutzer installiert |
| `send` | 1.2.1 | MIT | https://github.com/pillarjs/send | per npm beim Nutzer installiert |
| `serve-static` | 2.2.1 | MIT | https://github.com/expressjs/serve-static | per npm beim Nutzer installiert |
| `setprototypeof` | 1.2.0 | ISC | https://github.com/wesleytodd/setprototypeof | per npm beim Nutzer installiert |
| `shebang-command` | 2.0.0 | MIT | https://github.com/kevva/shebang-command | per npm beim Nutzer installiert |
| `shebang-regex` | 3.0.0 | MIT | https://github.com/sindresorhus/shebang-regex | per npm beim Nutzer installiert |
| `side-channel` | 1.1.1 | MIT | https://github.com/ljharb/side-channel | per npm beim Nutzer installiert |
| `side-channel-list` | 1.0.1 | MIT | https://github.com/ljharb/side-channel-list | per npm beim Nutzer installiert |
| `side-channel-map` | 1.0.1 | MIT | https://github.com/ljharb/side-channel-map | per npm beim Nutzer installiert |
| `side-channel-weakmap` | 1.0.2 | MIT | https://github.com/ljharb/side-channel-weakmap | per npm beim Nutzer installiert |
| `statuses` | 2.0.2 | MIT | https://github.com/jshttp/statuses | per npm beim Nutzer installiert |
| `toidentifier` | 1.0.1 | MIT | https://github.com/component/toidentifier | per npm beim Nutzer installiert |
| `type-is` | 2.1.0 | MIT | https://github.com/jshttp/type-is | per npm beim Nutzer installiert |
| `unpipe` | 1.0.0 | MIT | https://github.com/stream-utils/unpipe | per npm beim Nutzer installiert |
| `vary` | 1.1.2 | MIT | https://github.com/jshttp/vary | per npm beim Nutzer installiert |
| `which` | 2.0.2 | ISC | https://github.com/isaacs/node-which | per npm beim Nutzer installiert |
| `wrappy` | 1.0.2 | ISC | https://github.com/npm/wrappy | per npm beim Nutzer installiert |
| `zod-to-json-schema` | 3.25.2 | ISC | https://github.com/StefanTerdell/zod-to-json-schema | per npm beim Nutzer installiert |

## Docker-Basis-Images (Push-Relay, Projektvorlage `web`)

| Komponente | Version/Stand | Lizenz (SPDX) | Quelle | Art der Nutzung |
|---|---|---|---|---|
| `node:24-alpine` (Docker Official Image; Node.js auf Alpine Linux) – Push-Relay, Vorlage `web` | 24-alpine | MIT (Node.js); Alpine-Pakete u. a. MIT, GPL-2.0-only (BusyBox) | https://hub.docker.com/_/node | beim Image-Build bezogen (Coolify baut aus dem Quellcode; es werden keine Images veröffentlicht) |


## Fremde Werkzeuge und Dienste (Katalog, Setup, Registrierung)

| Komponente | Version/Stand | Lizenz (SPDX) | Quelle | Art der Nutzung |
|---|---|---|---|---|
| herdr | 0.9.5 | Apache-2.0 | https://github.com/herdrdev/herdr/blob/master/LICENSE | nur aus Originalquelle installiert (`curl -fsSL https://herdr.dev/install.sh \| sh` bzw. Homebrew) |
| omp (Oh My Pi) | 18.20.0 (npm `@oh-my-pi/pi-coding-agent`) | MIT | https://github.com/can1357/oh-my-pi/blob/main/LICENSE | nur aus Originalquelle installiert (npm/offizielles Installationsskript) |
| pi (pi-coding-agent) | 1.5.2 (npm `@earendil-works/pi-coding-agent`, früher `@mariozechner/pi-coding-agent`) | MIT | https://github.com/earendil-works/pi/blob/main/LICENSE | nur aus Originalquelle installiert (npm) |
| Claude Code | 2.1.325 (npm `@anthropic-ai/claude-code`) | LicenseRef-Anthropic-Proprietary | https://github.com/anthropics/claude-code/blob/main/LICENSE.md | nur aus Originalquelle installiert (offizieller Installer von Anthropic); Nutzungsbedingungen akzeptiert der Nutzer selbst |
| Codex CLI | 0.169.0 (npm `@openai/codex`) | Apache-2.0 | https://github.com/openai/codex/blob/main/LICENSE | nur aus Originalquelle installiert (npm/Homebrew) |
| Gemini CLI | 0.68.0 (npm `@google/gemini-cli`) | Apache-2.0 | https://github.com/google-gemini/gemini-cli/blob/main/LICENSE | nur aus Originalquelle installiert (npm/Homebrew) |
| OpenCode | 1.19.5 (npm `opencode-ai`) | MIT | https://github.com/anomalyco/opencode/blob/dev/LICENSE | nur aus Originalquelle installiert (npm/offizielles Installationsskript) |
| Hermes Agent | 1.0.8 | MIT | https://github.com/NousResearch/hermes-agent/blob/main/LICENSE | nur aus Originalquelle installiert (offizielles Installationsskript) |
| PI WEB | 2.202611.1 (npm `@gang-of-beads/pi-web`) | MIT | https://github.com/Gang-of-Beads/pi-web/blob/main/LICENSE | nur aus Originalquelle installiert (npm), optional; das Gateway leitet nur lokal an den PI-WEB-Dienst weiter |
| Ghostty | 1.4.0 | MIT | https://github.com/ghostty-org/ghostty/blob/main/LICENSE | nur aus Originalquelle installiert (Homebrew-Cask/ghostty.org), optional |
| Tailscale (tailscaled, CLI) | 1.104.7 | BSD-3-Clause | https://github.com/tailscale/tailscale/blob/main/LICENSE | nur aus Originalquelle installiert |
| Tailscale macOS-App (GUI) | 1.104.7 (Cask `tailscale-app`) | LicenseRef-Tailscale-Proprietary | https://tailscale.com/terms | nur aus Originalquelle installiert (Mac App Store/Cask/tailscale.com); GUI nicht quelloffen, siehe https://github.com/tailscale/tailscale#other-clients |
| GitHub CLI (gh) | 2.104.0 | MIT | https://github.com/cli/cli/blob/trunk/LICENSE | nur aus Originalquelle installiert (Homebrew) |
| git | 2.56.1 | GPL-2.0-only (einzelne Teile LGPL-2.1-or-later/BSD-3-Clause/MIT) | https://github.com/git/git/blob/master/COPYING | nur aus Originalquelle installiert (Xcode CLT/Homebrew); nur als separates Programm aufgerufen |
| Node.js | 26.13.1 (mind. 23.6) | MIT (plus Lizenzen gebündelter Komponenten) | https://github.com/nodejs/node/blob/main/LICENSE | nur aus Originalquelle installiert (Homebrew/nodejs.org); nicht im Mac-Proxy enthalten |
| Homebrew | 7.0.13 | BSD-2-Clause | https://github.com/Homebrew/brew/blob/main/LICENSE.txt | nur aus Originalquelle installiert (offizielles Installationsskript von brew.sh) |
| Docker Desktop | 4.99.0 | LicenseRef-Docker-Subscription-Service-Agreement | https://www.docker.com/legal/docker-subscription-service-agreement/ | nur aus Originalquelle installiert (Cask/docker.com), optional; Bedingungen vor Installation anzeigen |
| OrbStack | 2.2.5 | LicenseRef-OrbStack-Terms | https://docs.orbstack.dev/legal/terms | nur aus Originalquelle installiert (Cask/orbstack.dev), optional; Bedingungen vor Installation anzeigen |
| Colima | 0.10.3 | MIT | https://github.com/abiosoft/colima/blob/main/LICENSE | nur aus Originalquelle installiert (Homebrew), optional |
| docker CLI | 29.9.3 | Apache-2.0 | https://github.com/docker/cli/blob/master/LICENSE | nur aus Originalquelle installiert (Homebrew), optional (mit Colima) |
| XcodeGen | 2.46.0 | MIT | https://github.com/yonaskolb/XcodeGen/blob/master/LICENSE | nur aus Originalquelle installiert (Homebrew); Build-Werkzeug |
| Coolify | v4.7.5 | Apache-2.0 | https://github.com/coollabsio/coolify/blob/main/LICENSE | nur verlinkt (eigener Server des Nutzers) |
| Coolify CLI | v1.11.0 | MIT | https://github.com/coollabsio/coolify-cli/blob/main/LICENSE | nur aus Originalquelle installiert (optional) |
| Xcode / Command Line Tools | aktuelle Apple-Version | LicenseRef-Apple-Xcode-SDK-Agreement | https://www.apple.com/legal/sla/docs/xcode.pdf | nur aus Originalquelle installiert (`xcode-select --install`/App Store); Bedingungen akzeptiert der Nutzer selbst |
| App Store Connect API / TestFlight | Dienst | LicenseRef-Apple-Developer-Program-License-Agreement | https://developer.apple.com/support/terms/apple-developer-program-license-agreement/ | nur verlinkt (Dienst; eigener Developer-Account des Nutzers bzw. öffentlicher TestFlight-Link des Betreibers) |
| Apple Push Notification service (APNs) | Dienst | LicenseRef-Apple-Developer-Program-License-Agreement (Attachment 1) | https://developer.apple.com/support/terms/apple-developer-program-license-agreement/ | nur verlinkt (Dienst; nur über Push-Relay des App-Betreibers bzw. eigenen Schlüssel bei eigenem Build) |
| Notion (Remote-MCP `https://mcp.notion.com/mcp`) | Dienst | LicenseRef-Notion-Terms | https://www.notion.so/notion/Terms-and-Privacy-28ffdd083dc3473e9c2da6ec011b58ac | nur verlinkt (optional registrierter Remote-MCP-Endpunkt) |
| Anthropic API (optionale KI-Analyse in asc-beta-feedback) | Dienst | LicenseRef-Anthropic-Commercial-Terms | https://www.anthropic.com/legal/commercial-terms | nur verlinkt (eigener API-Schlüssel des Nutzers) |
| GitHub (API, Projects) | Dienst | LicenseRef-GitHub-Terms-of-Service | https://docs.github.com/en/site-policy/github-terms/github-terms-of-service | nur verlinkt (eigener Account des Nutzers) |

Die Vorlagen unter `templates/` enthalten nur eigene Dateien (das App-Icon der iOS-Vorlage ist ein eigenes Werk).

## Markenhinweise

Alle genannten Produkt-, Firmen- und Dienstnamen sind Marken oder eingetragene Marken ihrer jeweiligen Inhaber
und werden hier ausschließlich nominativ verwendet, d. h. nur, um das jeweilige Produkt zu benennen, mit dem
MoonPool zusammenarbeitet. Daraus ergibt sich keine Verbindung zu, Unterstützung durch oder Billigung von den
Markeninhabern. Insbesondere:

- Apple, iPhone, iPad, Apple Watch, Mac, macOS, watchOS, Xcode, TestFlight und App Store sind Marken der Apple Inc.
- Claude, Claude Code und Anthropic sind Marken der Anthropic PBC.
- OpenAI und Codex sind Marken der OpenAI OpCo, LLC; Gemini und Google sind Marken der Google LLC.
- Docker und Docker Desktop sind Marken der Docker, Inc.; OrbStack ist eine Marke der Orbital Labs, LLC.
- Tailscale ist eine Marke der Tailscale Inc.; WireGuard ist eine eingetragene Marke von Jason A. Donenfeld.
- GitHub ist eine Marke der GitHub, Inc.; Git ist eine Marke der Software Freedom Conservancy.
- Node.js ist eine Marke der OpenJS Foundation; Homebrew, Ghostty, herdr, Coolify, OpenCode, Oh My Pi und pi
  gehören ihren jeweiligen Projekten bzw. Inhabern; Notion ist eine Marke der Notion Labs, Inc.

MoonPoolKit verwendet keine fremden Logos. „MoonPool“ ist ein Projektname des Autors.
