// Isolates tests from the developer's real configuration (tool config/.env, MoonPool secrets.env, ~/.appconnect, ~/.config, caches).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "testflight-upload-home-"));
process.env.HOME = home;
process.env.TESTFLIGHT_CONFIG_DIR = join(home, "config");
process.env.TESTFLIGHT_CACHE_DIR = join(home, "cache");
for (const k of Object.keys(process.env)) if (/^(ASC_|MOONPOOL_|TESTFLIGHT_(?!CONFIG_DIR|CACHE_DIR))/.test(k)) delete process.env[k];
