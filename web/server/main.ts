#!/usr/bin/env node
// MoonPool Web entry point: validate the environment (exit 78 on problems), serve, drain on SIGTERM/SIGINT.

import fs from "node:fs";
import { ConfigError, EXIT_CONFIG, loadConfig, type WebConfig } from "./config.ts";
import { Logger } from "./log.ts";
import { createWebServer } from "./web.ts";

let config: WebConfig;
try {
  config = loadConfig();
} catch (e) {
  if (!(e instanceof ConfigError)) throw e;
  for (const problem of e.problems) process.stderr.write(`moonpool-web: config error: ${problem}\n`);
  process.exit(EXIT_CONFIG);
}

const { version } = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
const log = new Logger(config.logLevel);
const web = createWebServer({ config, log, version });

if (config.secondFactor === "off") {
  log.warn("MOONPOOL_WEB_2FA=off: the second factor is disabled – a password alone grants full access to the gateway. Only for tests!");
}

web.server.on("error", (e) => {
  log.error("server error", { error: e.message });
  process.exit(1);
});
web.server.listen(config.port, () => {
  log.info("listening", {
    version,
    port: config.port,
    gateway: config.gatewayUrl.host,
    second_factor: config.secondFactor,
    persistent: web.persistent,
    sessions: web.sessions.size,
    session_idle_min: config.sessionIdleMs / 60_000,
    session_max_days: config.sessionMaxMs / 86_400_000,
    cookie_secure: config.cookieSecure,
    trusted_proxies: config.trustedProxies !== null,
  });
  void web.gateway.reachable().then((up) => {
    if (up) log.info("gateway reachable", { gateway: config.gatewayUrl.host });
    else {
      log.warn("gateway not reachable – check MOONPOOL_GATEWAY_URL, the Mac and the network (Tailscale or --allow-client)", {
        gateway: config.gatewayUrl.host,
      });
    }
  });
});

let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    log.info("shutting down", { signal });
    web.close().then(
      () => process.exit(0),
      (e: unknown) => {
        log.error("shutdown failed", { error: e instanceof Error ? e.message : String(e) });
        process.exit(1);
      },
    );
  });
}
