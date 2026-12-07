// Pure helpers for the web view panel: which URLs may be framed, and decoding of gateway raw links so an expired
// link (valid 1 h) can be renewed from the file path it encodes. No DOM – runnable under `node --test`.

export type FrameKind = "web" | "raw";

/**
 * Normalises a user/param URL to a same-origin path below `/web/` (gateway web views) or `/raw/` (raw file links);
 * null for anything else (other origins, the app itself, `//host` tricks).
 */
export function frameUrl(input: string, origin: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw, `${origin}/`);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  if (raw.startsWith("//") || raw.includes("\\")) return null;
  const path = `${url.pathname}${url.search}${url.hash}`;
  if (url.pathname === "/web") return `/web/${url.search}${url.hash}`;
  return frameKind(path) ? path : null;
}

export function frameKind(path: string): FrameKind | null {
  if (path.startsWith("/web/")) return "web";
  if (path.startsWith("/raw/")) return "raw";
  return null;
}

export interface RawLinkInfo {
  /** Expiry (ms since epoch). */
  expires: number;
  /** Scope root (Git root or folder) on the gateway. */
  root: string;
  /** Decoded path below the root ("" for the root itself). */
  rel: string;
  /** Absolute target path on the gateway. */
  path: string;
}

function decodeBase64Url(value: string): string | null {
  try {
    const b64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Decodes `/raw/<exp36>.<base64url root>.<sig>/<rel…>` (see gateway `RawLinks`); null when malformed. */
export function parseRawLink(path: string): RawLinkInfo | null {
  const m = /^\/raw\/([^/?#]+)(?:\/([^?#]*))?/.exec(path);
  if (!m) return null;
  const [expRaw = "", rootRaw = "", sig = ""] = (m[1] ?? "").split(".");
  const expires = parseInt(expRaw, 36);
  const root = decodeBase64Url(rootRaw);
  if (!Number.isFinite(expires) || !root || !sig || !root.startsWith("/")) return null;
  let rel: string;
  try {
    rel = (m[2] ?? "").split("/").filter(Boolean).map(decodeURIComponent).join("/");
  } catch {
    return null;
  }
  const base = root.length > 1 ? root.replace(/\/+$/, "") : "";
  return { expires, root, rel, path: rel ? `${base}/${rel}` : root };
}
