import { createPrivateKey, sign } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { AscCredentials } from "./config.ts";
import type { BuildInfo, Feedback, FeedbackKind, FetchLike } from "./types.ts";

export const ASC_BASE_URL = "https://api.appstoreconnect.apple.com";
const TOKEN_LIFETIME_S = 15 * 60; // Apple allows max. 20 minutes

const b64url = (data: string | Buffer) => Buffer.from(data).toString("base64url");

/** ES256 JWT for the App Store Connect API (team keys with issuer, or individual keys with sub=user). */
export function createAscToken(creds: AscCredentials, nowS = Math.floor(Date.now() / 1000)): string {
  const header = { alg: "ES256", kid: creds.keyId, typ: "JWT" };
  const payload = {
    iat: nowS,
    exp: nowS + TOKEN_LIFETIME_S,
    aud: "appstoreconnect-v1",
    ...(creds.issuerId ? { iss: creds.issuerId } : { sub: "user" }),
  };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const signature = sign("sha256", Buffer.from(input), {
    key: createPrivateKey(creds.privateKey),
    dsaEncoding: "ieee-p1363",
  });
  return `${input}.${b64url(signature)}`;
}

// ---- JSON:API response schemas (validated at the boundary) -----------------

const opt = <T extends z.ZodType>(s: T) => s.nullish().transform((v) => v ?? undefined);

const ResourceSchema = z.looseObject({
  type: z.string(),
  id: z.string(),
  attributes: z.record(z.string(), z.unknown()).optional(),
  relationships: z
    .record(z.string(), z.looseObject({ data: z.looseObject({ type: z.string(), id: z.string() }).nullish() }))
    .optional(),
});
type Resource = z.infer<typeof ResourceSchema>;

const DocumentSchema = z.looseObject({
  data: z.union([ResourceSchema, z.array(ResourceSchema)]),
  included: z.array(ResourceSchema).optional(),
  links: z.looseObject({ next: z.string().optional() }).optional(),
});
type Document = z.infer<typeof DocumentSchema>;

const AppAttributes = z.looseObject({ name: z.string(), bundleId: z.string() });
const VersionAttributes = z.looseObject({ version: opt(z.string()) });
const CrashLogAttributes = z.looseObject({ logText: opt(z.string()) });

const SubmissionAttributes = z.looseObject({
  createdDate: z.string(),
  comment: opt(z.string()),
  email: opt(z.string()),
  deviceModel: opt(z.string()),
  osVersion: opt(z.string()),
  locale: opt(z.string()),
  timeZone: opt(z.string()),
  architecture: opt(z.string()),
  connectionType: opt(z.string()),
  pairedAppleWatch: opt(z.string()),
  appUptimeInMilliseconds: opt(z.number()),
  diskBytesAvailable: opt(z.number()),
  diskBytesTotal: opt(z.number()),
  batteryPercentage: opt(z.number()),
  screenWidthInPoints: opt(z.number()),
  screenHeightInPoints: opt(z.number()),
  appPlatform: opt(z.string()),
  devicePlatform: opt(z.string()),
  deviceFamily: opt(z.string()),
  buildBundleId: opt(z.string()),
  screenshots: opt(
    z.array(
      z.looseObject({
        url: z.string(),
        width: opt(z.number()),
        height: opt(z.number()),
        expirationDate: opt(z.string()),
      }),
    ),
  ),
});

const ErrorBody = z.object({ errors: z.array(z.looseObject({ title: z.string(), detail: z.string().optional() })) });

const asList = (doc: Document): Resource[] => (Array.isArray(doc.data) ? doc.data : [doc.data]);

export class AscApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const SUBMISSION_TYPE: Record<FeedbackKind, string> = {
  screenshot: "betaFeedbackScreenshotSubmissions",
  crash: "betaFeedbackCrashSubmissions",
};

export interface AscApp {
  id: string;
  name: string;
  bundleId: string;
}

export interface ListFeedbackOptions {
  /** ISO date – stop paging once older items are reached. */
  since?: string;
  /** Max. number of items to return. */
  limit?: number;
}

export class AscClient {
  #creds: AscCredentials | (() => AscCredentials);
  readonly #fetch: FetchLike;
  readonly #baseUrl: string;
  #token: { value: string; expiresAt: number } | null = null;
  readonly #builds = new Map<string, Promise<BuildInfo>>();

  /** Pass a function to resolve credentials lazily (first API call). */
  constructor(creds: AscCredentials | (() => AscCredentials), opts: { fetch?: FetchLike; baseUrl?: string } = {}) {
    this.#creds = creds;
    this.#fetch = opts.fetch ?? fetch;
    this.#baseUrl = opts.baseUrl ?? ASC_BASE_URL;
  }

  #authHeader(): string {
    const now = Math.floor(Date.now() / 1000);
    if (!this.#token || this.#token.expiresAt - 60 < now) {
      if (typeof this.#creds === "function") this.#creds = this.#creds();
      this.#token = { value: createAscToken(this.#creds, now), expiresAt: now + TOKEN_LIFETIME_S };
    }
    return `Bearer ${this.#token.value}`;
  }

  async #send(pathOrUrl: string, init: RequestInit = {}): Promise<Response> {
    const url = pathOrUrl.startsWith("http") ? pathOrUrl : `${this.#baseUrl}${pathOrUrl}`;
    for (let attempt = 0; ; attempt++) {
      const res = await this.#fetch(url, {
        ...init,
        headers: { Authorization: this.#authHeader(), Accept: "application/json", ...init.headers },
      });
      if (res.status === 429 && attempt < 4) {
        await sleep(Number(res.headers.get("retry-after") ?? 2 ** attempt) * 1000);
        continue;
      }
      if (res.ok) return res;
      const body = await res.text();
      let detail = body;
      try {
        const parsed = ErrorBody.safeParse(JSON.parse(body));
        if (parsed.success) detail = parsed.data.errors.map((e) => `${e.title}: ${e.detail ?? ""}`).join("; ");
      } catch {
        /* keep raw body */
      }
      throw new AscApiError(res.status, `App Store Connect ${res.status} for ${url}: ${detail}`);
    }
  }

  async #get(pathOrUrl: string): Promise<Document> {
    const res = await this.#send(pathOrUrl);
    return DocumentSchema.parse(await res.json());
  }

  async *#paginate(path: string): AsyncGenerator<Document> {
    let next: string | undefined = path;
    while (next) {
      const page: Document = await this.#get(next);
      yield page;
      next = page.links?.next;
    }
  }

  async listApps(): Promise<AscApp[]> {
    const apps: AscApp[] = [];
    for await (const page of this.#paginate("/v1/apps?fields[apps]=name,bundleId&limit=200")) {
      for (const r of asList(page)) apps.push({ id: r.id, ...AppAttributes.parse(r.attributes) });
    }
    return apps;
  }

  async resolveApp(app: { id?: string; bundleId?: string }): Promise<AscApp> {
    if (app.id) {
      const [r] = asList(await this.#get(`/v1/apps/${app.id}?fields[apps]=name,bundleId`));
      return { id: r!.id, ...AppAttributes.parse(r!.attributes) };
    }
    const doc = await this.#get(`/v1/apps?filter[bundleId]=${encodeURIComponent(app.bundleId ?? "")}&fields[apps]=name,bundleId`);
    // filter[bundleId] may return related bundle ids – pick the exact one.
    const match = asList(doc)
      .map((r) => ({ id: r.id, ...AppAttributes.parse(r.attributes) }))
      .find((a) => a.bundleId === app.bundleId);
    if (!match) throw new Error(`No app with bundle id ${app.bundleId} found in App Store Connect.`);
    return match;
  }

  /** Newest first. */
  async listFeedback(appId: string, kind: FeedbackKind, opts: ListFeedbackOptions = {}): Promise<Feedback[]> {
    const pageSize = Math.min(opts.limit ?? 200, 200);
    const since = opts.since ? Date.parse(opts.since) : undefined;
    const out: Feedback[] = [];
    const path = `/v1/apps/${appId}/${SUBMISSION_TYPE[kind]}?sort=-createdDate&limit=${pageSize}&include=build`;
    pages: for await (const page of this.#paginate(path)) {
      for (const r of asList(page)) {
        const item = await this.#normalize(kind, r, page.included);
        if (since !== undefined && Date.parse(item.createdDate) < since) break pages;
        out.push(item);
        if (opts.limit && out.length >= opts.limit) break pages;
      }
    }
    return out;
  }

  async getFeedback(kind: FeedbackKind, id: string): Promise<Feedback> {
    const doc = await this.#get(`/v1/${SUBMISSION_TYPE[kind]}/${id}?include=build`);
    return this.#normalize(kind, asList(doc)[0]!, doc.included);
  }

  /** Returns null when Apple has no log for the submission (yet). */
  async getCrashLog(submissionId: string): Promise<string | null> {
    try {
      const [r] = asList(await this.#get(`/v1/betaFeedbackCrashSubmissions/${submissionId}/crashLog`));
      return CrashLogAttributes.parse(r?.attributes ?? {}).logText ?? null;
    } catch (e) {
      if (e instanceof AscApiError && e.status === 404) return null;
      throw e;
    }
  }

  async deleteFeedback(kind: FeedbackKind, id: string): Promise<void> {
    await this.#send(`/v1/${SUBMISSION_TYPE[kind]}/${id}`, { method: "DELETE" });
  }

  /** Screenshot URLs are pre-signed – fetched without the API token. */
  async download(url: string): Promise<{ data: Buffer; contentType: string }> {
    const res = await this.#fetch(url);
    if (!res.ok) throw new Error(`Download failed (${res.status}): ${url}`);
    return {
      data: Buffer.from(await res.arrayBuffer()),
      contentType: res.headers.get("content-type")?.split(";")[0] ?? "image/png",
    };
  }

  /** Build number + marketing version, cached per build id. */
  getBuild(id: string, buildNumber?: string): Promise<BuildInfo> {
    let p = this.#builds.get(id);
    if (!p) {
      p = this.#get(
        `/v1/builds/${id}?include=preReleaseVersion&fields[builds]=version,preReleaseVersion&fields[preReleaseVersions]=version`,
      )
        .then((doc) => {
          const pre = doc.included?.find((i) => i.type === "preReleaseVersions");
          return {
            id,
            buildNumber: VersionAttributes.parse(asList(doc)[0]?.attributes ?? {}).version ?? buildNumber,
            version: VersionAttributes.parse(pre?.attributes ?? {}).version,
          };
        })
        .catch(() => ({ id, buildNumber }));
      this.#builds.set(id, p);
    }
    return p;
  }

  async #normalize(kind: FeedbackKind, r: Resource, included?: Resource[]): Promise<Feedback> {
    const a = SubmissionAttributes.parse(r.attributes ?? {});
    const buildId = r.relationships?.build?.data?.id;
    const includedBuild = buildId ? included?.find((i) => i.type === "builds" && i.id === buildId) : undefined;
    const includedBuildNumber = VersionAttributes.parse(includedBuild?.attributes ?? {}).version;
    return {
      id: r.id,
      kind,
      createdDate: a.createdDate,
      comment: a.comment?.trim() || undefined,
      testerEmail: a.email,
      bundleId: a.buildBundleId,
      device: {
        model: a.deviceModel,
        family: a.deviceFamily,
        osVersion: a.osVersion,
        platform: a.devicePlatform ?? a.appPlatform,
        locale: a.locale,
        timeZone: a.timeZone,
        architecture: a.architecture,
        connectionType: a.connectionType,
        batteryPercentage: a.batteryPercentage,
        appUptimeMs: a.appUptimeInMilliseconds,
        diskFreeBytes: a.diskBytesAvailable,
        diskTotalBytes: a.diskBytesTotal,
        screen:
          a.screenWidthInPoints && a.screenHeightInPoints
            ? `${a.screenWidthInPoints}×${a.screenHeightInPoints} pt`
            : undefined,
        pairedAppleWatch: a.pairedAppleWatch,
      },
      build: buildId ? await this.getBuild(buildId, includedBuildNumber) : undefined,
      screenshots: a.screenshots ?? [],
    };
  }
}
