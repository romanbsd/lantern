import { z } from "zod";
import {
  GitHubCheckConclusionSchema,
  GitHubCheckStatusSchema,
} from "@lantern/contracts";

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 512 * 1_024;
// The official GitHub REST API host. Unlike Mastodon (an operator-supplied
// host per connection), this is a fixed literal never influenced by request
// input, so there is no SSRF/DNS-rebind surface to pin against here.
const GITHUB_API_HOST = "api.github.com";

export type GitHubErrorKind =
  | "authentication"
  | "authorization_scope"
  | "not_found"
  | "rate_limit"
  | "outage"
  | "integrity"
  | "network";

export class GitHubError extends Error {
  override readonly name = "GitHubError";
  constructor(
    message: string,
    readonly kind: GitHubErrorKind,
    readonly retryable: boolean,
    readonly statusCode: number | null,
    options?: ErrorOptions,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message, options);
  }
}

function parseRetryAfterMs(header: string | null): number | null {
  if (header === null) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1_000);
  const dateMs = Date.parse(header);
  if (Number.isNaN(dateMs)) return null;
  return Math.max(0, dateMs - Date.now());
}

// GitHub paginates every list endpoint via the `Link` response header (RFC
// 8288), identical in shape to Mastodon's — only `rel="next"` is followed.
function parseNextPageUrl(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part.trim());
    if (match?.[1]) return match[1];
  }
  return null;
}

// GitHub signals both primary and secondary rate limiting as HTTP 403 (not
// only 429), identifiable by `x-ratelimit-remaining: 0` or a `Retry-After`
// header. Misclassifying that as a permanent authorization failure would
// make the collector give up instead of backing off.
function isRateLimited(headers: Headers): boolean {
  return (
    headers.get("x-ratelimit-remaining") === "0" ||
    headers.get("retry-after") !== null
  );
}

function classifyStatus(
  status: number,
  headers: Headers,
): {
  kind: GitHubErrorKind;
  retryable: boolean;
} {
  if (status === 401) return { kind: "authentication", retryable: false };
  if (status === 403 || status === 429) {
    if (status === 429 || isRateLimited(headers))
      return { kind: "rate_limit", retryable: true };
    return { kind: "authorization_scope", retryable: false };
  }
  if (status === 404) return { kind: "not_found", retryable: false };
  if (status >= 500) return { kind: "outage", retryable: true };
  return { kind: "integrity", retryable: false };
}

async function readBoundedBody(
  response: Response,
  limit: number,
): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    throw new GitHubError(
      "GitHub response exceeded the byte limit",
      "integrity",
      false,
      response.status,
    );
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new GitHubError(
        "GitHub response exceeded the byte limit",
        "integrity",
        false,
        response.status,
      );
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function parseJson<T>(
  response: Response,
  schema: z.ZodType<T>,
  limit: number,
): Promise<T> {
  const text = await readBoundedBody(response, limit);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new GitHubError(
      "GitHub response was not valid JSON",
      "integrity",
      false,
      response.status,
      { cause: error },
    );
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new GitHubError(
      "GitHub response failed schema validation",
      "integrity",
      false,
      response.status,
      { cause: parsed.error },
    );
  }
  return parsed.data;
}

const GitHubRepositorySchema = z.looseObject({
  id: z.number().int().positive(),
  node_id: z.string(),
  owner: z.looseObject({ login: z.string() }),
  name: z.string(),
  full_name: z.string(),
  default_branch: z.string(),
});
export type GitHubRepository = z.infer<typeof GitHubRepositorySchema>;

const GitHubUserSchema = z.looseObject({ login: z.string() }).nullable();

const GitHubIssueSchema = z.looseObject({
  id: z.number().int().positive(),
  node_id: z.string(),
  number: z.number().int().positive(),
  state: z.enum(["open", "closed"]),
  title: z.string().nullable().optional(),
  body: z.string().nullable().optional(),
  html_url: z.string(),
  updated_at: z.string(),
  pull_request: z.looseObject({}).optional(),
});
export type GitHubIssue = z.infer<typeof GitHubIssueSchema>;
const GitHubIssueListSchema = z.array(GitHubIssueSchema).max(100);

const GitHubPullRequestSchema = z.looseObject({
  id: z.number().int().positive(),
  node_id: z.string(),
  number: z.number().int().positive(),
  state: z.enum(["open", "closed"]),
  draft: z.boolean().nullable().optional(),
  merged_at: z.string().nullable().optional(),
  base: z.looseObject({ ref: z.string() }),
  head: z.looseObject({ ref: z.string(), sha: z.string() }),
  title: z.string().nullable().optional(),
  body: z.string().nullable().optional(),
  html_url: z.string(),
  updated_at: z.string(),
});
export type GitHubPullRequest = z.infer<typeof GitHubPullRequestSchema>;
const GitHubPullRequestListSchema = z.array(GitHubPullRequestSchema).max(100);

const GitHubReviewSchema = z.looseObject({
  id: z.number().int().positive(),
  node_id: z.string(),
  user: GitHubUserSchema.optional(),
  state: z.string(),
  body: z.string().nullable().optional(),
  submitted_at: z.string().nullable().optional(),
  html_url: z.string(),
});
export type GitHubReview = z.infer<typeof GitHubReviewSchema>;
const GitHubReviewListSchema = z.array(GitHubReviewSchema).max(100);

const GitHubCommitSchema = z.looseObject({
  sha: z.string(),
  html_url: z.string(),
  parents: z.array(z.looseObject({ sha: z.string() })),
  author: GitHubUserSchema.optional(),
  commit: z.looseObject({
    message: z.string(),
    author: z
      .looseObject({ date: z.string().nullable().optional() })
      .nullable()
      .optional(),
  }),
});
export type GitHubCommit = z.infer<typeof GitHubCommitSchema>;

const GitHubCheckRunSchema = z.looseObject({
  id: z.number().int().positive(),
  name: z.string(),
  head_sha: z.string(),
  // Shared with @lantern/contracts' GitHubCheckStatusSchema/
  // GitHubCheckConclusionSchema so the full set of values GitHub's Checks
  // API documents only needs updating in one place — a single unexpected
  // value here fails the whole check_runs array (see parseJson), aborting
  // the entire collection run.
  status: GitHubCheckStatusSchema,
  conclusion: GitHubCheckConclusionSchema.nullable().optional(),
  started_at: z.string().nullable().optional(),
  completed_at: z.string().nullable().optional(),
  details_url: z.string().nullable().optional(),
  html_url: z.string().nullable().optional(),
  run_attempt: z.number().int().positive().optional(),
  check_suite: z.looseObject({ id: z.number().int().positive() }).optional(),
  app: z.looseObject({ name: z.string().optional() }).nullable().optional(),
  workflow_run: z
    .looseObject({ workflow_id: z.number().int().positive().optional() })
    .nullable()
    .optional(),
});
export type GitHubCheckRun = z.infer<typeof GitHubCheckRunSchema>;
const GitHubCheckRunListSchema = z.looseObject({
  total_count: z.number().int().min(0),
  check_runs: z.array(GitHubCheckRunSchema).max(100),
});

const GitHubWorkflowJobSchema = z.looseObject({
  id: z.number().int().positive(),
  run_id: z.number().int().positive(),
  workflow_name: z.string().nullable(),
  head_sha: z.string(),
  name: z.string(),
});
export type GitHubWorkflowJob = z.infer<typeof GitHubWorkflowJobSchema>;

export type GitHubClientOptions = {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  maxResponseBytes?: number;
};

/**
 * Thin, read-only REST client against the official GitHub API. Never issues
 * a write (no POST/PATCH/PUT/DELETE endpoint is implemented) and never
 * follows a redirect, matching this slice's read-only evidence scope.
 */
export class GitHubClient {
  private readonly maxResponseBytes: number;

  constructor(
    private readonly accessToken: string,
    private readonly options: GitHubClientOptions = {},
  ) {
    this.maxResponseBytes = options.maxResponseBytes ?? MAX_RESPONSE_BYTES;
  }

  private async request(path: string, signal?: AbortSignal): Promise<Response> {
    const timeoutSignal = AbortSignal.timeout(
      this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    const combinedSignal = signal
      ? AbortSignal.any([signal, timeoutSignal])
      : timeoutSignal;
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const url = path.startsWith("https://")
      ? path
      : `https://${GITHUB_API_HOST}${path}`;
    // `path` can be an absolute URL forwarded from a prior response's `Link`
    // header (see parseNextPageUrl). Since this request attaches the bearer
    // token unconditionally, an unexpected host in that header must not
    // receive the credential. A malformed URL must fail the same closed,
    // non-retryable way rather than escape as a raw TypeError that gets
    // reclassified upstream as a retryable failure.
    let requestUrl: URL;
    try {
      requestUrl = new URL(url);
    } catch (error) {
      throw new GitHubError(
        "GitHub pagination URL could not be parsed",
        "integrity",
        false,
        null,
        { cause: error },
      );
    }
    if (requestUrl.host !== GITHUB_API_HOST) {
      throw new GitHubError(
        "GitHub pagination URL did not target the expected API host",
        "integrity",
        false,
        null,
      );
    }
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        redirect: "error",
        signal: combinedSignal,
        headers: {
          authorization: `Bearer ${this.accessToken}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
        },
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw error;
      }
      throw new GitHubError("GitHub request failed", "network", true, null, {
        cause: error,
      });
    }
    if (!response.ok) {
      const { kind, retryable } = classifyStatus(
        response.status,
        response.headers,
      );
      const body = await readBoundedBody(
        response,
        Math.min(this.maxResponseBytes, 4_096),
      ).catch(() => "");
      throw new GitHubError(
        `GitHub request failed with ${String(response.status)}: ${body.slice(0, 200)}`,
        kind,
        retryable,
        response.status,
        undefined,
        kind === "rate_limit"
          ? parseRetryAfterMs(response.headers.get("Retry-After"))
          : null,
      );
    }
    return response;
  }

  async getRepository(
    owner: string,
    name: string,
    signal?: AbortSignal,
  ): Promise<GitHubRepository> {
    const response = await this.request(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
      signal,
    );
    return parseJson(response, GitHubRepositorySchema, this.maxResponseBytes);
  }

  /** Bounded single page. GitHub's issues endpoint also returns pull requests
   * (distinguished by the presence of `pull_request`); callers filter those
   * out and rely on listPullRequests instead. */
  async listIssues(
    owner: string,
    name: string,
    options: { page?: number; pageSize?: number; pageUrl?: string } = {},
    signal?: AbortSignal,
  ): Promise<{ issues: readonly GitHubIssue[]; nextPageUrl: string | null }> {
    const path =
      options.pageUrl ??
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues?state=all&sort=updated&direction=desc&per_page=${String(
        Math.min(Math.max(options.pageSize ?? 50, 1), 100),
      )}&page=${String(options.page ?? 1)}`;
    const response = await this.request(path, signal);
    const issues = await parseJson(
      response,
      GitHubIssueListSchema,
      this.maxResponseBytes,
    );
    return {
      issues,
      nextPageUrl: parseNextPageUrl(response.headers.get("Link")),
    };
  }

  async listPullRequests(
    owner: string,
    name: string,
    options: { page?: number; pageSize?: number; pageUrl?: string } = {},
    signal?: AbortSignal,
  ): Promise<{
    pullRequests: readonly GitHubPullRequest[];
    nextPageUrl: string | null;
  }> {
    const path =
      options.pageUrl ??
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls?state=all&sort=updated&direction=desc&per_page=${String(
        Math.min(Math.max(options.pageSize ?? 50, 1), 100),
      )}&page=${String(options.page ?? 1)}`;
    const response = await this.request(path, signal);
    const pullRequests = await parseJson(
      response,
      GitHubPullRequestListSchema,
      this.maxResponseBytes,
    );
    return {
      pullRequests,
      nextPageUrl: parseNextPageUrl(response.headers.get("Link")),
    };
  }

  async listReviews(
    owner: string,
    name: string,
    pullNumber: number,
    options: { page?: number; pageSize?: number; pageUrl?: string } = {},
    signal?: AbortSignal,
  ): Promise<{ reviews: readonly GitHubReview[]; nextPageUrl: string | null }> {
    const path =
      options.pageUrl ??
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls/${String(pullNumber)}/reviews?per_page=${String(
        Math.min(Math.max(options.pageSize ?? 50, 1), 100),
      )}&page=${String(options.page ?? 1)}`;
    const response = await this.request(path, signal);
    const reviews = await parseJson(
      response,
      GitHubReviewListSchema,
      this.maxResponseBytes,
    );
    return {
      reviews,
      nextPageUrl: parseNextPageUrl(response.headers.get("Link")),
    };
  }

  async getCommit(
    owner: string,
    name: string,
    sha: string,
    signal?: AbortSignal,
  ): Promise<GitHubCommit> {
    const response = await this.request(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/commits/${encodeURIComponent(sha)}`,
      signal,
    );
    return parseJson(response, GitHubCommitSchema, this.maxResponseBytes);
  }

  /** All check runs reported for a ref (typically a PR head SHA), one page —
   * GitHub caps this endpoint at 100 per page. `totalCount` lets the caller
   * detect a ref with more check runs than fit on that one page (common with
   * matrix builds) instead of silently treating a partial set as complete. */
  async listCheckRunsForRef(
    owner: string,
    name: string,
    ref: string,
    signal?: AbortSignal,
  ): Promise<{ checkRuns: readonly GitHubCheckRun[]; totalCount: number }> {
    const response = await this.request(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/commits/${encodeURIComponent(ref)}/check-runs?per_page=100`,
      signal,
    );
    const parsed = await parseJson(
      response,
      GitHubCheckRunListSchema,
      this.maxResponseBytes,
    );
    return { checkRuns: parsed.check_runs, totalCount: parsed.total_count };
  }

  /**
   * For GitHub-Actions-authored check runs, the run's `id` doubles as an
   * Actions job id (https://docs.github.com/en/rest/actions/workflow-jobs) —
   * the only endpoint that returns the actual workflow file's name rather
   * than an opaque check-suite id.
   */
  async getWorkflowJob(
    owner: string,
    name: string,
    jobId: number,
    signal?: AbortSignal,
  ): Promise<GitHubWorkflowJob> {
    const response = await this.request(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/actions/jobs/${String(jobId)}`,
      signal,
    );
    return parseJson(response, GitHubWorkflowJobSchema, this.maxResponseBytes);
  }
}
