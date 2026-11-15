#!/usr/bin/env node
// MoonPool push relay entry point: validate the environment (exit 78 on problems), serve, drain on SIGTERM/SIGINT.

import fs from "node:fs";
import { ApnsClient } from "./apns.ts";
import { ConfigError, EXIT_CONFIG, loadConfig, type RelayConfig } from "./config.ts";
import { Logger } from "./log.ts";
import { createRelay } from "./server.ts";

let config: RelayConfig;
try {
  config = loadConfig();
} catch (e) {
  if (!(e instanceof ConfigError)) throw e;
  for (const problem of e.problems) process.stderr.write(`moonpool-push-relay: config error: ${problem}\n`);
  process.exit(EXIT_CONFIG);
}

const { version } = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
const log = new Logger(config.logLevel);
const relay = createRelay({ config, apns: new ApnsClient(config.apns), log, version });

relay.server.on("error", (e) => {
  log.error("server error", { error: e.message });
  process.exit(1);
});
relay.server.listen(config.port, () => {
  log.info("listening", {
    version,
    port: config.port,
    topics: config.topics.join(","),
    rotation: config.previousSecret !== null,
    trusted_proxies: config.trustedProxies !== null,
    rate_register_ip_per_min: config.rate.registerPerIp,
    rate_push_ip_per_min: config.rate.pushPerIp,
    rate_push_token_per_min: config.rate.pushPerToken,
  });
});

let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    log.info("shutting down", { signal });
    relay.close().then(
      () => process.exit(0),
      (e: unknown) => {
        log.error("shutdown failed", { error: e instanceof Error ? e.message : String(e) });
        process.exit(1);
      },
    );
  });
}
