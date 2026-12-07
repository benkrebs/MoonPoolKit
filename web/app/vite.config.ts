// Vite build of the MoonPool Web frontend (Preact + dockview-core). `npm run build` in web/ runs `vite build app`.
// Dev: `npm run dev` in web/ starts the server on :8080 and Vite on :5173 with /api, /raw, /web, /auth, /app-api, /ws proxied.

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

/**
 * dockview-core's ESM build ships without its stylesheet; the UMD build injects it from a string. This plugin
 * extracts that string as `virtual:dockview.css`, so the styles always match the installed version.
 */
function dockviewCss(): Plugin {
  const id = "virtual:dockview.css";
  const resolved = "\0virtual-dockview.css";
  return {
    name: "moonpool-dockview-css",
    resolveId(source) {
      return source === id ? resolved : null;
    },
    load(source) {
      if (source !== resolved) return null;
      const umd = path.join(path.dirname(require.resolve("dockview-core/package.json")), "dist", "dockview-core.js");
      const code = fs.readFileSync(umd, "utf8");
      const match = /cssinject:[^\n]*dockview\.css[\s\S]*?\.textContent = ("(?:[^"\\]|\\.)*");/.exec(code);
      if (!match?.[1]) throw new Error("dockview-core stylesheet not found in dist/dockview-core.js");
      return JSON.parse(match[1]) as string;
    },
  };
}

const backend = process.env.MOONPOOL_WEB_DEV_BACKEND ?? "http://127.0.0.1:8080";

export default defineConfig({
  root: here,
  base: "/",
  publicDir: path.join(here, "public"),
  plugins: [dockviewCss()],
  oxc: {
    jsx: { runtime: "automatic", importSource: "preact" },
  },
  resolve: {
    alias: {
      react: "preact/compat",
      "react-dom": "preact/compat",
    },
  },
  build: {
    outDir: path.join(here, "dist"),
    emptyOutDir: true,
    target: "es2022",
    sourcemap: false,
    chunkSizeWarningLimit: 3000,
  },
  server: {
    port: 5173,
    proxy: {
      "/api": { target: backend, changeOrigin: false },
      "/raw": { target: backend, changeOrigin: false },
      "/web": { target: backend, changeOrigin: false, ws: true },
      "/auth": { target: backend, changeOrigin: false },
      "/app-api": { target: backend, changeOrigin: false },
      "/health": { target: backend, changeOrigin: false },
      "/ws": { target: backend, changeOrigin: false, ws: true },
    },
  },
});
