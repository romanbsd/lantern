import {
  GitHubIssueConfirmedEffectSchema,
  type GitHubIssueConfirmedEffect,
} from "@lantern/contracts";
import {
  gitHubIssueCreateRequestSha256,
  parseGitHubIssueCreateActionRequest,
} from "@lantern/core";
import {
  GitHubIssueAppCredentialsSchema,
  GitHubIssueAuthError,
  GitHubIssueInstallationAuthClient,
  GITHUB_ISSUE_API_ROOT,
  GITHUB_ISSUE_API_VERSION,
  type GitHubIssueInstallationAuthOptions,
} from "./github-issue-auth.js";

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const POSITIVE_CANONICAL_ID = /^[1-9][0-9]*$/;

export type GitHubIssueWriteErrorCode =
  | "invalid_request"
  | "invalid_clock"
  | "authorization_failed"
  | "already_dispatched"
  | "aborted"
  | "timeout"
  | "network_error"
  | "provider_rejected"
  | "invalid_provider_response";

/** Sanitized write failure. Provider bodies, credentials, and causes are omitted. */
export class GitHubIssueWriteError extends Error {
  override readonly name = "GitHubIssueWriteError";

  constructor(
    readonly code: GitHubIssueWriteErrorCode,
    readonly statusCode: number | null = null,
  ) {
    super(`GitHub issue write failed (${code})`);
  }
}

export type GitHubIssueWriteOptions = GitHubIssueInstallationAuthOptions;
export type GitHubIssuePreparedCreate = {
  create(
    beforeDispatch: () => Promise<void>,
  ): Promise<GitHubIssueConfirmedEffect>;
};

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveSafeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function abortCode(signal: AbortSignal): "aborted" | "timeout" {
  return signal.reason instanceof DOMException &&
    signal.reason.name === "TimeoutError"
    ? "timeout"
    : "aborted";
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new GitHubIssueWriteError(abortCode(signal));
}

function finiteNow(now: () => number): number {
  const value = now();
  if (!Number.isFinite(value)) throw new GitHubIssueWriteError("invalid_clock");
  return value;
}

function assertAuthorizationLive(
  authorization: { expiresAt: string },
  now: () => number,
): void {
  const nowMs = finiteNow(now);
  const expiresAtMs = Date.parse(authorization.expiresAt);
  if (!Number.isFinite(expiresAtMs) || nowMs >= expiresAtMs)
    throw new GitHubIssueWriteError("authorization_failed");
}

function mapAuthorizationError(error: unknown): never {
  if (error instanceof GitHubIssueAuthError) {
    if (error.code === "aborted" || error.code === "timeout")
      throw new GitHubIssueWriteError(error.code, error.statusCode);
    if (error.code === "invalid_clock")
      throw new GitHubIssueWriteError("invalid_clock");
    throw new GitHubIssueWriteError("authorization_failed", error.statusCode);
  }
  throw new GitHubIssueWriteError("authorization_failed");
}

function parseRequest(raw: unknown) {
  try {
    return parseGitHubIssueCreateActionRequest(raw);
  } catch {
    throw new GitHubIssueWriteError("invalid_request");
  }
}

function writeSignal(signal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
}

function cancelBody(response: Response): void {
  if (response.body) void response.body.cancel().catch(() => undefined);
}

async function readBoundedJson(
  response: Response,
  signal: AbortSignal,
): Promise<unknown> {
  const contentType = response.headers
    .get("content-type")
    ?.split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  if (contentType !== "application/json" && !contentType?.endsWith("+json")) {
    cancelBody(response);
    throw new GitHubIssueWriteError(
      "invalid_provider_response",
      response.status,
    );
  }
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
    cancelBody(response);
    throw new GitHubIssueWriteError(
      "invalid_provider_response",
      response.status,
    );
  }
  if (!response.body)
    throw new GitHubIssueWriteError(
      "invalid_provider_response",
      response.status,
    );

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new GitHubIssueWriteError(abortCode(signal)));
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), aborted]);
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new GitHubIssueWriteError(
          "invalid_provider_response",
          response.status,
        );
      }
      chunks.push(next.value);
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    if (error instanceof GitHubIssueWriteError) throw error;
    if (signal.aborted) throw new GitHubIssueWriteError(abortCode(signal));
    throw new GitHubIssueWriteError(
      "invalid_provider_response",
      response.status,
    );
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new GitHubIssueWriteError(
      "invalid_provider_response",
      response.status,
    );
  }
}

function expectedRepositoryUrl(
  request: ReturnType<typeof parseRequest>,
): string {
  return `${GITHUB_ISSUE_API_ROOT}/repos/${encodeURIComponent(request.repository.owner)}/${encodeURIComponent(request.repository.name)}`;
}

function expectedRepositoryId(
  request: ReturnType<typeof parseRequest>,
): number {
  const match = /\/repositories\/([1-9][0-9]*)$/.exec(
    request.repository.repositoryIdentity,
  );
  return match ? Number(match[1]) : Number.NaN;
}

function normalizeIssue(
  raw: unknown,
  request: ReturnType<typeof parseRequest>,
  appId: string,
): GitHubIssueConfirmedEffect {
  if (!isRecord(raw))
    throw new GitHubIssueWriteError("invalid_provider_response");
  const issueId = raw.id;
  const issueNumber = raw.number;
  if (
    !isPositiveSafeNumber(issueId) ||
    !isPositiveSafeNumber(issueNumber) ||
    raw.title !== request.content.title ||
    raw.body !== request.content.body ||
    raw.repository_url !== expectedRepositoryUrl(request) ||
    Object.hasOwn(raw, "pull_request")
  ) {
    throw new GitHubIssueWriteError("invalid_provider_response");
  }
  if (
    raw.repository !== undefined &&
    (!isRecord(raw.repository) ||
      !isPositiveSafeNumber(raw.repository.id) ||
      raw.repository.id !== expectedRepositoryId(request))
  ) {
    throw new GitHubIssueWriteError("invalid_provider_response");
  }
  if (
    raw.performed_via_github_app !== undefined &&
    raw.performed_via_github_app !== null &&
    (!isRecord(raw.performed_via_github_app) ||
      !isPositiveSafeNumber(raw.performed_via_github_app.id) ||
      raw.performed_via_github_app.id !== Number(appId))
  ) {
    throw new GitHubIssueWriteError("invalid_provider_response");
  }

  try {
    return GitHubIssueConfirmedEffectSchema.parse({
      schemaVersion: "1.0.0",
      applicationId: request.applicationId,
      bindingId: request.repository.bindingId,
      roadmapItemId: request.content.roadmapItemId,
      repositoryIdentity: request.repository.repositoryIdentity,
      requestSha256: gitHubIssueCreateRequestSha256(request),
      contentSha256: request.content.contentSha256,
      issueId: String(issueId),
      issueNumber,
    });
  } catch {
    throw new GitHubIssueWriteError("invalid_provider_response");
  }
}

/** One-shot GitHub issue creation with a trusted durable-dispatch admission guard. */
export class GitHubIssueWriteClient {
  readonly #auth: GitHubIssueInstallationAuthClient;
  readonly #credentials: { appId: string };
  readonly #options: GitHubIssueWriteOptions;

  constructor(credentials: unknown, options: GitHubIssueWriteOptions = {}) {
    const parsed = GitHubIssueAppCredentialsSchema.safeParse(credentials);
    try {
      this.#auth = new GitHubIssueInstallationAuthClient(credentials, options);
    } catch (error) {
      mapAuthorizationError(error);
    }
    if (!parsed.success)
      throw new GitHubIssueWriteError("authorization_failed");
    this.#credentials = { appId: parsed.data.appId };
    this.#options = options;
  }

  async prepareCreate(
    rawRequest: unknown,
    signal?: AbortSignal,
  ): Promise<GitHubIssuePreparedCreate> {
    const request = parseRequest(rawRequest);
    let authorization;
    try {
      authorization = await this.#auth.authorize(
        {
          applicationId: request.applicationId,
          bindingId: request.repository.bindingId,
          repositoryIdentity: request.repository.repositoryIdentity,
          owner: request.repository.owner,
          name: request.repository.name,
          expectedDefaultBranch: request.repository.baseBranch,
        },
        signal,
      );
    } catch (error) {
      mapAuthorizationError(error);
    }
    const body = JSON.stringify({
      title: request.content.title,
      body: request.content.body,
    });
    let consumed = false;

    return {
      create: async (beforeDispatch) => {
        if (consumed) throw new GitHubIssueWriteError("already_dispatched");
        consumed = true;
        if (typeof beforeDispatch !== "function")
          throw new GitHubIssueWriteError("invalid_request");
        throwIfAborted(signal);
        assertAuthorizationLive(authorization, this.#options.now ?? Date.now);
        await beforeDispatch();
        throwIfAborted(signal);
        assertAuthorizationLive(authorization, this.#options.now ?? Date.now);

        const requestSignal = writeSignal(signal);
        throwIfAborted(requestSignal);
        let response: Response;
        try {
          response = await (this.#options.fetchImpl ?? fetch)(
            `${expectedRepositoryUrl(request)}/issues`,
            {
              method: "POST",
              redirect: "error",
              signal: requestSignal,
              headers: {
                accept: "application/vnd.github.raw+json",
                authorization: `Bearer ${authorization.accessToken}`,
                "x-github-api-version": GITHUB_ISSUE_API_VERSION,
                "content-type": "application/json",
              },
              body,
            },
          );
        } catch {
          throwIfAborted(requestSignal);
          throw new GitHubIssueWriteError("network_error");
        }
        if (response.status !== 201) {
          cancelBody(response);
          throw new GitHubIssueWriteError("provider_rejected", response.status);
        }
        const raw = await readBoundedJson(response, requestSignal);
        return normalizeIssue(raw, request, this.#credentials.appId);
      },
    };
  }

  async readIssue(
    rawRequest: unknown,
    expected: { issueId: string; issueNumber: number },
    signal?: AbortSignal,
  ): Promise<GitHubIssueConfirmedEffect> {
    const request = parseRequest(rawRequest);
    const rawExpected: unknown = expected;
    if (
      !isRecord(rawExpected) ||
      typeof rawExpected.issueId !== "string" ||
      !POSITIVE_CANONICAL_ID.test(rawExpected.issueId) ||
      rawExpected.issueId.length > 16 ||
      !Number.isSafeInteger(Number(rawExpected.issueId)) ||
      !isPositiveSafeNumber(rawExpected.issueNumber) ||
      Object.keys(rawExpected).some(
        (key) => key !== "issueId" && key !== "issueNumber",
      )
    ) {
      throw new GitHubIssueWriteError("invalid_request");
    }
    const issueNumber = rawExpected.issueNumber;
    const issueId = rawExpected.issueId;
    throwIfAborted(signal);
    let authorization;
    try {
      authorization = await this.#auth.authorize(
        {
          applicationId: request.applicationId,
          bindingId: request.repository.bindingId,
          repositoryIdentity: request.repository.repositoryIdentity,
          owner: request.repository.owner,
          name: request.repository.name,
          expectedDefaultBranch: request.repository.baseBranch,
        },
        signal,
      );
    } catch (error) {
      mapAuthorizationError(error);
    }
    const requestSignal = writeSignal(signal);
    throwIfAborted(requestSignal);
    assertAuthorizationLive(authorization, this.#options.now ?? Date.now);
    let response: Response;
    try {
      response = await (this.#options.fetchImpl ?? fetch)(
        `${expectedRepositoryUrl(request)}/issues/${String(issueNumber)}`,
        {
          method: "GET",
          redirect: "error",
          signal: requestSignal,
          headers: {
            accept: "application/vnd.github.raw+json",
            authorization: `Bearer ${authorization.accessToken}`,
            "x-github-api-version": GITHUB_ISSUE_API_VERSION,
          },
        },
      );
    } catch {
      throwIfAborted(requestSignal);
      throw new GitHubIssueWriteError("network_error");
    }
    if (response.status !== 200) {
      cancelBody(response);
      throw new GitHubIssueWriteError("provider_rejected", response.status);
    }
    const raw = await readBoundedJson(response, requestSignal);
    const effect = normalizeIssue(raw, request, this.#credentials.appId);
    if (effect.issueId !== issueId || effect.issueNumber !== issueNumber) {
      throw new GitHubIssueWriteError("invalid_provider_response", 200);
    }
    return effect;
  }
}
