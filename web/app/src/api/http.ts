// Same-origin REST client. The web service proxies /api/* to the gateway and injects the gateway token, so the
// browser only carries its session cookie. Errors are `{error:{code,message,...}}` (gateway and web service alike).

import { signal } from "@preact/signals";
import { lang } from "../i18n.ts";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** Extra fields of the error object (e.g. `attempts_left`, `retry_after_s`). */
  readonly data: Record<string, unknown>;

  constructor(status: number, code: string, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

/** Set when any proxied request reports that the session is gone; the app then shows the login. */
export const sessionLost = signal(false);

export type Query = Record<string, string | number | boolean | null | undefined | string[]>;

export function withQuery(path: string, query?: Query): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === false) continue;
    if (Array.isArray(value)) params.set(key, value.join(","));
    else params.set(key, value === true ? "1" : String(value));
  }
  const qs = params.toString();
  return qs ? `${path}${path.includes("?") ? "&" : "?"}${qs}` : path;
}

export interface RequestOptions {
  method?: string;
  query?: Query;
  /** JSON-serialised unless it is a Blob/ArrayBuffer/FormData/string (sent as is). */
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

async function errorFrom(res: Response): Promise<ApiError> {
  let code = `http_${res.status}`;
  let message = res.statusText || `HTTP ${res.status}`;
  let data: Record<string, unknown> = {};
  try {
    const body = (await res.json()) as { error?: Record<string, unknown> };
    if (body?.error) {
      data = body.error;
      if (typeof body.error.code === "string") code = body.error.code;
      if (typeof body.error.message === "string") message = body.error.message;
    }
  } catch {
    // not JSON
  }
  return new ApiError(res.status, code, message, data);
}

/** Raw fetch with language header, error mapping and session-loss detection. */
export async function request(path: string, opts: RequestOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { "accept-language": lang.value, ...opts.headers };
  let body: BodyInit | undefined;
  if (opts.body !== undefined) {
    if (opts.body instanceof Blob || opts.body instanceof ArrayBuffer || opts.body instanceof FormData || typeof opts.body === "string") {
      body = opts.body as BodyInit;
    } else {
      body = JSON.stringify(opts.body);
      headers["content-type"] ??= "application/json";
    }
  }
  const res = await fetch(withQuery(path, opts.query), {
    method: opts.method ?? (body === undefined ? "GET" : "POST"),
    headers,
    body,
    signal: opts.signal,
    credentials: "same-origin",
  });
  if (!res.ok) {
    const err = await errorFrom(res);
    if (res.status === 401 && err.code === "unauthenticated") sessionLost.value = true;
    throw err;
  }
  return res;
}

export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const res = await request(path, opts);
  if (res.status === 204) return undefined as T;
  const type = res.headers.get("content-type") ?? "";
  return (type.includes("application/json") ? await res.json() : await res.text()) as T;
}

export const get = <T>(path: string, query?: Query, signal?: AbortSignal): Promise<T> => api<T>(path, { query, signal });
export const post = <T>(path: string, body?: unknown, query?: Query): Promise<T> => api<T>(path, { method: "POST", body: body ?? {}, query });
export const put = <T>(path: string, body?: unknown, query?: Query): Promise<T> => api<T>(path, { method: "PUT", body: body ?? {}, query });
export const patch = <T>(path: string, body?: unknown, query?: Query): Promise<T> => api<T>(path, { method: "PATCH", body: body ?? {}, query });
export const del = <T>(path: string, query?: Query): Promise<T> => api<T>(path, { method: "DELETE", query });

/** URL of a gateway file for <img>/<video>/<iframe>/download links (cookie-authenticated through the proxy). */
export function fileUrl(path: string, download = false): string {
  return withQuery("/api/fs/file", { path, download });
}

export interface UploadProgress {
  loaded: number;
  total: number;
}

/**
 * Streams a file to the gateway (`POST /api/uploads`, or any raw-body endpoint) with progress. Resolves with the
 * parsed JSON response; `signal` aborts.
 */
export function upload<T>(path: string, file: Blob, query: Query, onProgress?: (p: UploadProgress) => void, signal?: AbortSignal, method = "POST"): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  const xhr = new XMLHttpRequest();
  xhr.open(method, withQuery(path, query));
  xhr.withCredentials = true;
  xhr.setRequestHeader("accept-language", lang.value);
  xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
  xhr.upload.onprogress = (e) => onProgress?.({ loaded: e.loaded, total: e.lengthComputable ? e.total : file.size });
  xhr.onerror = () => reject(new ApiError(0, "network_error", "network error"));
  xhr.onabort = () => reject(new ApiError(0, "aborted", "aborted"));
  xhr.onload = () => {
    let body: { error?: Record<string, unknown> } | undefined;
    try {
      body = JSON.parse(xhr.responseText) as typeof body;
    } catch {
      body = undefined;
    }
    if (xhr.status >= 200 && xhr.status < 300) {
      resolve(body as T);
      return;
    }
    const e = body?.error ?? {};
    if (xhr.status === 401 && e.code === "unauthenticated") sessionLost.value = true;
    reject(new ApiError(xhr.status, typeof e.code === "string" ? e.code : `http_${xhr.status}`, typeof e.message === "string" ? e.message : xhr.statusText, e));
  };
  signal?.addEventListener("abort", () => xhr.abort(), { once: true });
  xhr.send(file);
  return promise;
}
