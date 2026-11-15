import { z } from "zod";
import type { ExistingIssue, FetchLike } from "./types.ts";

export const GITHUB_API = "https://api.github.com";

const LABEL_COLORS: Record<string, string> = {
  bug: "d73a4a",
  crash: "b60205",
  "feature-request": "a2eeef",
  enhancement: "a2eeef",
  improvement: "0e8a16",
  "beta-feedback": "5319e7",
};

const IssueSchema = z.looseObject({
  number: z.number(),
  node_id: z.string(),
  title: z.string(),
  state: z.enum(["open", "closed"]),
  body: z.string().nullish(),
  html_url: z.string(),
  labels: z.array(z.union([z.string(), z.looseObject({ name: z.string().nullish() })])),
  pull_request: z.unknown().optional(),
});

const RefSchema = z.looseObject({ object: z.looseObject({ sha: z.string() }) });
const ShaSchema = z.looseObject({ sha: z.string() });
const GraphQLEnvelope = z.looseObject({
  data: z.unknown().optional(),
  errors: z.array(z.looseObject({ message: z.string() })).optional(),
});

export class GitHubApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const toIssue = (raw: z.infer<typeof IssueSchema>): ExistingIssue => ({
  number: raw.number,
  nodeId: raw.node_id,
  title: raw.title,
  state: raw.state,
  body: raw.body ?? "",
  url: raw.html_url,
  labels: raw.labels.map((l) => (typeof l === "string" ? l : (l.name ?? ""))).filter(Boolean),
});

export interface NewIssue {
  title: string;
  body: string;
  labels: string[];
  assignees?: string[];
  /** GitHub issue type name (organisation repos). */
  type?: string;
}

export class GitHubClient {
  readonly owner: string;
  readonly repo: string;
  readonly #token: string;
  readonly #fetch: FetchLike;
  readonly #baseUrl: string;
  readonly #knownLabels = new Set<string>();
  #assetBranchReady: Promise<void> | null = null;

  constructor(repo: { owner: string; name: string }, token: string, opts: { fetch?: FetchLike; baseUrl?: string } = {}) {
    this.owner = repo.owner;
    this.repo = repo.name;
    this.#token = token;
    this.#fetch = opts.fetch ?? fetch;
    this.#baseUrl = opts.baseUrl ?? GITHUB_API;
  }

  get slug(): string {
    return `${this.owner}/${this.repo}`;
  }

  async #request(method: string, path: string, body?: unknown): Promise<Response> {
    const url = path.startsWith("http") ? path : `${this.#baseUrl}${path}`;
    const res = await this.#fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${this.#token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      throw new GitHubApiError(res.status, `GitHub ${method} ${path} → ${res.status}: ${await res.text()}`);
    }
    return res;
  }

  async rest<S extends z.ZodType>(schema: S, method: string, path: string, body?: unknown): Promise<z.infer<S>> {
    const res = await this.#request(method, path, body);
    return schema.parse(res.status === 204 ? undefined : await res.json());
  }

  async graphql<S extends z.ZodType>(schema: S, query: string, variables: Record<string, unknown>): Promise<z.infer<S>> {
    const env = await this.rest(GraphQLEnvelope, "POST", "/graphql", { query, variables });
    if (env.errors?.length) throw new Error(`GitHub GraphQL: ${env.errors.map((e) => e.message).join("; ")}`);
    return schema.parse(env.data);
  }

  /** All issues (open + closed, no PRs) carrying `label`. */
  async listIssuesWithLabel(label: string): Promise<ExistingIssue[]> {
    const out: ExistingIssue[] = [];
    let next: string | null =
      `/repos/${this.slug}/issues?state=all&per_page=100&labels=${encodeURIComponent(label)}`;
    while (next) {
      const res = await this.#request("GET", next);
      for (const raw of z.array(IssueSchema).parse(await res.json())) {
        if (raw.pull_request === undefined) out.push(toIssue(raw));
      }
      next = res.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1] ?? null;
    }
    return out;
  }

  async getIssue(number: number): Promise<ExistingIssue> {
    return toIssue(await this.rest(IssueSchema, "GET", `/repos/${this.slug}/issues/${number}`));
  }

  async ensureLabels(names: string[]): Promise<void> {
    for (const name of names) {
      if (this.#knownLabels.has(name)) continue;
      try {
        await this.#request("GET", `/repos/${this.slug}/labels/${encodeURIComponent(name)}`);
      } catch (e) {
        if (!(e instanceof GitHubApiError && e.status === 404)) throw e;
        try {
          await this.#request("POST", `/repos/${this.slug}/labels`, {
            name,
            color: LABEL_COLORS[name] ?? "ededed",
            description: name === "beta-feedback" ? "Imported from TestFlight beta feedback" : undefined,
          });
        } catch (err) {
          // 422 = created concurrently
          if (!(err instanceof GitHubApiError && err.status === 422)) throw err;
        }
      }
      this.#knownLabels.add(name);
    }
  }

  async createIssue(issue: NewIssue): Promise<ExistingIssue> {
    await this.ensureLabels(issue.labels);
    const raw = await this.rest(IssueSchema, "POST", `/repos/${this.slug}/issues`, {
      title: issue.title,
      body: issue.body,
      labels: issue.labels,
      assignees: issue.assignees?.length ? issue.assignees : undefined,
      type: issue.type,
    });
    return toIssue(raw);
  }

  async updateIssueBody(number: number, body: string): Promise<void> {
    await this.#request("PATCH", `/repos/${this.slug}/issues/${number}`, { body });
  }

  async addComment(number: number, body: string): Promise<void> {
    await this.#request("POST", `/repos/${this.slug}/issues/${number}/comments`, { body });
  }

  assetUrl(branch: string, path: string): string {
    return `https://github.com/${this.slug}/blob/${encodeURIComponent(branch)}/${path}?raw=true`;
  }

  /** Commits a file to an orphan asset branch (created on first use) and returns a URL usable in issues. */
  async uploadAsset(branch: string, path: string, content: Buffer, message: string): Promise<string> {
    this.#assetBranchReady ??= this.#ensureOrphanBranch(branch);
    await this.#assetBranchReady;
    try {
      await this.#request("PUT", `/repos/${this.slug}/contents/${path}`, {
        message,
        content: content.toString("base64"),
        branch,
      });
    } catch (e) {
      // 422 = file already exists (deterministic path → same content from an earlier run)
      if (!(e instanceof GitHubApiError && e.status === 422)) throw e;
    }
    return this.assetUrl(branch, path);
  }

  async #ensureOrphanBranch(branch: string): Promise<void> {
    try {
      await this.rest(RefSchema, "GET", `/repos/${this.slug}/git/ref/heads/${encodeURIComponent(branch)}`);
      return;
    } catch (e) {
      if (!(e instanceof GitHubApiError && e.status === 404)) throw e;
    }
    const tree = await this.rest(ShaSchema, "POST", `/repos/${this.slug}/git/trees`, {
      tree: [
        {
          path: "README.md",
          mode: "100644",
          type: "blob",
          content:
            "# Beta feedback assets\n\nScreenshots and crash logs imported from TestFlight by asc-beta-feedback.\nThis branch is not meant to be merged.\n",
        },
      ],
    });
    const commit = await this.rest(ShaSchema, "POST", `/repos/${this.slug}/git/commits`, {
      message: "Initialise beta feedback asset branch",
      tree: tree.sha,
      parents: [],
    });
    await this.rest(z.unknown(), "POST", `/repos/${this.slug}/git/refs`, {
      ref: `refs/heads/${branch}`,
      sha: commit.sha,
    });
  }
}
