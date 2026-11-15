import { createPrivateKey, sign } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { AscCredentials } from "./config.ts";

export const ASC_BASE_URL = "https://api.appstoreconnect.apple.com";
const TOKEN_LIFETIME_S = 15 * 60; // Apple allows max. 20 minutes

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const b64url = (data: string | Buffer) => Buffer.from(data).toString("base64url");

/** ES256 JWT for the App Store Connect API (team keys with issuer, individual keys with sub=user). */
export function createAscToken(creds: Pick<AscCredentials, "keyId" | "issuerId" | "privateKey">, nowS = Math.floor(Date.now() / 1000)): string {
  const header = { alg: "ES256", kid: creds.keyId, typ: "JWT" };
  const payload = {
    iat: nowS,
    exp: nowS + TOKEN_LIFETIME_S,
    aud: "appstoreconnect-v1",
    ...(creds.issuerId ? { iss: creds.issuerId } : { sub: "user" }),
  };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const signature = sign("sha256", Buffer.from(input), { key: createPrivateKey(creds.privateKey), dsaEncoding: "ieee-p1363" });
  return `${input}.${b64url(signature)}`;
}

export interface Resource<A = Record<string, unknown>> {
  type: string;
  id: string;
  attributes: A;
}

export interface App {
  id: string;
  name: string;
  bundleId: string;
}

export type ProcessingState = "PROCESSING" | "FAILED" | "INVALID" | "VALID";

export interface Build {
  id: string;
  version: string;
  processingState: ProcessingState;
  uploadedDate?: string;
  expired?: boolean;
  usesNonExemptEncryption?: boolean | null;
  marketingVersion?: string;
}

export interface BetaGroup {
  id: string;
  name: string;
  isInternalGroup: boolean;
  hasAccessToAllBuilds: boolean;
}

export interface BetaTester {
  id: string;
  email?: string;
}

export interface User {
  id: string;
  username?: string;
  firstName?: string;
  lastName?: string;
}

export interface AscClientOptions {
  fetch?: FetchLike;
  baseUrl?: string;
  /** Retries for 429/5xx. */
  retries?: number;
  sleep?: (ms: number) => Promise<unknown>;
}

export class AscError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

type BuildAttrs = {
  version: string;
  processingState: ProcessingState;
  uploadedDate?: string;
  expired?: boolean;
  usesNonExemptEncryption?: boolean | null;
};

export class AscClient {
  readonly creds: Pick<AscCredentials, "keyId" | "issuerId" | "privateKey">;
  readonly #fetch: FetchLike;
  readonly #base: string;
  readonly #retries: number;
  readonly #sleep: (ms: number) => Promise<unknown>;
  #token?: { value: string; exp: number };

  constructor(creds: Pick<AscCredentials, "keyId" | "issuerId" | "privateKey">, opts: AscClientOptions = {}) {
    this.creds = creds;
    this.#fetch = opts.fetch ?? fetch;
    this.#base = opts.baseUrl ?? ASC_BASE_URL;
    this.#retries = opts.retries ?? 3;
    this.#sleep = opts.sleep ?? ((ms) => delay(ms));
  }

  #bearer(): string {
    const now = Math.floor(Date.now() / 1000);
    if (!this.#token || this.#token.exp - now < 60) this.#token = { value: createAscToken(this.creds, now), exp: now + TOKEN_LIFETIME_S };
    return this.#token.value;
  }

  async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.#fetch(`${this.#base}${path}`, {
        method,
        headers: { authorization: `Bearer ${this.#bearer()}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if ((res.status === 429 || res.status >= 500) && attempt < this.#retries) {
        await this.#sleep(1000 * 2 ** attempt);
        continue;
      }
      const text = await res.text();
      const json = text ? JSON.parse(text) : null;
      if (!res.ok) {
        const errors = (json?.errors ?? []) as { title?: string; detail?: string }[];
        const detail = errors.map((e) => e.detail ?? e.title).join("; ") || text;
        throw new AscError(`${method} ${path} → ${res.status}: ${detail}`, res.status);
      }
      return json as T;
    }
  }

  async listApps(): Promise<App[]> {
    const res = await this.request<{ data: Resource<{ name: string; bundleId: string }>[] }>("GET", "/v1/apps?limit=200&fields[apps]=name,bundleId");
    return res.data.map((a) => ({ id: a.id, name: a.attributes.name, bundleId: a.attributes.bundleId }));
  }

  async findApp(bundleId: string): Promise<App | null> {
    const res = await this.request<{ data: Resource<{ name: string; bundleId: string }>[] }>(
      "GET",
      `/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&fields[apps]=name,bundleId`,
    );
    // filter[bundleId] also matches prefixes – pick the exact one.
    const a = res.data.find((r) => r.attributes.bundleId === bundleId);
    return a ? { id: a.id, name: a.attributes.name, bundleId: a.attributes.bundleId } : null;
  }

  async listBuilds(appId: string, opts: { version?: string; limit?: number } = {}): Promise<Build[]> {
    const q = new URLSearchParams({ "filter[app]": appId, sort: "-uploadedDate", limit: String(opts.limit ?? 10), include: "preReleaseVersion" });
    if (opts.version) q.set("filter[version]", opts.version);
    const res = await this.request<{
      data: (Resource<BuildAttrs> & { relationships?: { preReleaseVersion?: { data?: { id: string } | null } } })[];
      included?: Resource<{ version?: string }>[];
    }>("GET", `/v1/builds?${q}`);
    const versions = new Map((res.included ?? []).map((r) => [r.id, r.attributes.version]));
    return res.data.map((b) => ({
      id: b.id,
      version: b.attributes.version,
      processingState: b.attributes.processingState,
      uploadedDate: b.attributes.uploadedDate,
      expired: b.attributes.expired,
      usesNonExemptEncryption: b.attributes.usesNonExemptEncryption,
      marketingVersion: versions.get(b.relationships?.preReleaseVersion?.data?.id ?? ""),
    }));
  }

  async setUsesNonExemptEncryption(buildId: string, value: boolean): Promise<void> {
    await this.request("PATCH", `/v1/builds/${buildId}`, { data: { type: "builds", id: buildId, attributes: { usesNonExemptEncryption: value } } });
  }

  /** Creates or updates the "What to test" text of a build for one locale. */
  async setWhatToTest(buildId: string, locale: string, text: string): Promise<"created" | "updated"> {
    const res = await this.request<{ data: Resource<{ locale: string; whatsNew?: string }>[] }>("GET", `/v1/builds/${buildId}/betaBuildLocalizations`);
    const existing = res.data.find((l) => l.attributes.locale === locale);
    if (existing) {
      await this.request("PATCH", `/v1/betaBuildLocalizations/${existing.id}`, {
        data: { type: "betaBuildLocalizations", id: existing.id, attributes: { whatsNew: text } },
      });
      return "updated";
    }
    await this.request("POST", "/v1/betaBuildLocalizations", {
      data: {
        type: "betaBuildLocalizations",
        attributes: { locale, whatsNew: text },
        relationships: { build: { data: { type: "builds", id: buildId } } },
      },
    });
    return "created";
  }

  async listBetaGroups(appId: string): Promise<BetaGroup[]> {
    const res = await this.request<{ data: Resource<Omit<BetaGroup, "id">>[] }>("GET", `/v1/apps/${appId}/betaGroups?limit=200`);
    return res.data.map((g) => ({ id: g.id, ...g.attributes }));
  }

  async createInternalGroup(appId: string, name: string): Promise<BetaGroup> {
    const res = await this.request<{ data: Resource<Omit<BetaGroup, "id">> }>("POST", "/v1/betaGroups", {
      data: {
        type: "betaGroups",
        attributes: { name, isInternalGroup: true, hasAccessToAllBuilds: true },
        relationships: { app: { data: { type: "apps", id: appId } } },
      },
    });
    return { id: res.data.id, ...res.data.attributes };
  }

  async listGroupTesters(groupId: string): Promise<BetaTester[]> {
    const res = await this.request<{ data: Resource<{ email?: string }>[] }>("GET", `/v1/betaGroups/${groupId}/betaTesters?limit=200`);
    return res.data.map((t) => ({ id: t.id, email: t.attributes.email }));
  }

  async removeGroupTesters(groupId: string, testerIds: string[]): Promise<void> {
    await this.request("DELETE", `/v1/betaGroups/${groupId}/relationships/betaTesters`, {
      data: testerIds.map((id) => ({ type: "betaTesters", id })),
    });
  }

  async listUsers(): Promise<User[]> {
    const res = await this.request<{ data: Resource<Omit<User, "id">>[] }>("GET", "/v1/users?limit=200");
    return res.data.map((u) => ({ id: u.id, ...u.attributes }));
  }

  async addTesterToGroup(groupId: string, tester: { email: string; firstName?: string; lastName?: string }): Promise<void> {
    await this.request("POST", "/v1/betaTesters", {
      data: {
        type: "betaTesters",
        attributes: tester,
        relationships: { betaGroups: { data: [{ type: "betaGroups", id: groupId }] } },
      },
    });
  }

  async addBuildToGroup(groupId: string, buildId: string): Promise<void> {
    await this.request("POST", `/v1/betaGroups/${groupId}/relationships/builds`, { data: [{ type: "builds", id: buildId }] });
  }
}
