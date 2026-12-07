// Static frontend from app/dist: `/assets/*` immutable (hashed file names), everything else revalidated,
// SPA fallback to index.html for unknown page paths, and a plain notice when the frontend was not built.

import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { langOf, SECURITY_HEADERS, sendJson } from "./http.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
};

const NOT_BUILT = {
  de: "Das Frontend ist nicht gebaut. Im Ordner web/ <code>npm run build</code> ausführen (das Docker-Image macht das automatisch).",
  en: "The frontend is not built. Run <code>npm run build</code> in web/ (the Docker image does this automatically).",
};

export class StaticFiles {
  private readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  /** Absolute file below the root for a URL path, or null for traversal attempts and undecodable paths. */
  private resolve(urlPath: string): string | null {
    let decoded: string;
    try {
      decoded = decodeURIComponent(urlPath);
    } catch {
      return null;
    }
    if (decoded.includes("\0") || decoded.includes("\\")) return null;
    const file = path.resolve(this.root, `.${path.posix.normalize(decoded)}`);
    return file === this.root || file.startsWith(`${this.root}${path.sep}`) ? file : null;
  }

  private async stat(file: string): Promise<fs.Stats | null> {
    try {
      const stats = await fs.promises.stat(file);
      return stats.isFile() ? stats : null;
    } catch {
      return null;
    }
  }

  /** GET/HEAD of a non-API path. */
  async serve(req: http.IncomingMessage, res: http.ServerResponse, urlPath: string): Promise<void> {
    const resolved = urlPath === "/" ? null : this.resolve(urlPath);
    const found = resolved ? await this.stat(resolved) : null;
    if (resolved && found) {
      await this.send(req, res, resolved, found, urlPath.startsWith("/assets/"));
      return;
    }
    // Missing assets and other files are real 404s; page paths fall back to the SPA.
    const last = urlPath.slice(urlPath.lastIndexOf("/") + 1);
    const wantsHtml = String(req.headers.accept ?? "").includes("text/html");
    if (urlPath !== "/" && (urlPath.startsWith("/assets/") || (last.includes(".") && !wantsHtml))) {
      sendJson(res, 404, { error: { code: "not_found", message: langOf(req) === "en" ? "not found" : "nicht gefunden" } });
      return;
    }
    const index = path.join(this.root, "index.html");
    const indexStats = await this.stat(index);
    if (!indexStats) {
      this.notBuilt(req, res);
      return;
    }
    await this.send(req, res, index, indexStats, false);
  }

  private async send(req: http.IncomingMessage, res: http.ServerResponse, file: string, stats: fs.Stats, immutable: boolean): Promise<void> {
    const etag = `W/"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`;
    const headers: Record<string, string> = {
      ...SECURITY_HEADERS,
      "content-type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
      "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
      etag,
      "last-modified": stats.mtime.toUTCString(),
    };
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    res.writeHead(200, { ...headers, "content-length": String(stats.size) });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    await pipeline(fs.createReadStream(file), res);
  }

  private notBuilt(req: http.IncomingMessage, res: http.ServerResponse): void {
    const lang = langOf(req);
    const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>MoonPool Web</title></head><body><h1>MoonPool Web</h1><p>${NOT_BUILT[lang]}</p></body></html>`;
    res.writeHead(503, {
      ...SECURITY_HEADERS,
      "content-type": "text/html; charset=utf-8",
      "content-length": String(Buffer.byteLength(html)),
      "cache-control": "no-store",
    });
    res.end(req.method === "HEAD" ? undefined : html);
  }
}
