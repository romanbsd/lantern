import { createPrivateKey, type KeyObject } from "node:crypto";
import {
  ApplicationIdSchema,
  GitHubRepositoryIdentitySchema,
  IsoDateTimeSchema,
  RepositoryBindingIdSchema,
  RepositoryBindingInputSchema,
  parseGitHubRepositoryIdentity,
} from "@lantern/contracts";
import { SignJWT } from "jose";
import { z } from "zod";

export const GITHUB_ISSUE_API_ROOT = "https://api.github.com";
export const GITHUB_ISSUE_API_VERSION = "2026-03-10";
const API_ROOT = GITHUB_ISSUE_API_ROOT;
const API_VERSION = GITHUB_ISSUE_API_VERSION;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 65_536;
const MAX_PRIVATE_KEY_BYTES = 32_768;
const MAX_INSTALLATION_TOKEN_BYTES = 16_384;
const MIN_RSA_MODULUS_BITS = 2_048;
const APP_JWT_BACKDATE_SECONDS = 60;
const APP_JWT_LIFETIME_SECONDS = 9 * 60;
const MIN_INSTALLATION_TOKEN_REMAINING_MS = 60_000;

const CanonicalPositiveIdSchema = z
  .string()
  .max(16)
  .regex(/^[1-9][0-9]*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));

export const GitHubIssueAppCredentialsSchema = z
  .object({
    appId: CanonicalPositiveIdSchema,
    privateKey: z.string().min(1).max(MAX_PRIVATE_KEY_BYTES),
  })
  .strict();
export type GitHubIssueAppCredentials = z.infer<
  typeof GitHubIssueAppCredentialsSchema
>;

const GitHubIssueAuthorizationInputSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    bindingId: RepositoryBindingIdSchema,
    repositoryIdentity: GitHubRepositoryIdentitySchema,
    owner: RepositoryBindingInputSchema.shape.owner,
    name: RepositoryBindingInputSchema.shape.name,
    expectedDefaultBranch: z.string().min(1).max(250),
  })
  .strict();
export type GitHubIssueAuthorizationInput = z.infer<
  typeof GitHubIssueAuthorizationInputSchema
>;

export type GitHubIssueAuthorization = {
  applicationId: string;
  bindingId: string;
  repositoryIdentity: string;
  accessToken: string;
  expiresAt: string;
  repository: {
    id: string;
    owner: string;
    name: string;
    defaultBranch: string;
  };
};

export type GitHubIssueAuthErrorCode =
  | "invalid_credentials"
  | "invalid_scope"
  | "invalid_private_key"
  | "invalid_clock"
  | "aborted"
  | "timeout"
  | "network_error"
  | "provider_rejected"
  | "invalid_provider_response";

/** Sanitized auth failure. Provider bodies, credentials, and causes are omitted. */
export class GitHubIssueAuthError extends Error {
  override readonly name = "GitHubIssueAuthError";

  constructor(
    readonly code: GitHubIssueAuthErrorCode,
    readonly statusCode: number | null = null,
  ) {
    super(`GitHub issue authorization failed (${code})`);
  }
}

export type GitHubIssueInstallationAuthOptions = {
  fetchImpl?: typeof fetch;
  now?: () => number;
};

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveSafeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function cancelBody(response: Response): void {
  if (response.body) void response.body.cancel().catch(() => undefined);
}

function abortError(signal: AbortSignal): GitHubIssueAuthError {
  return new GitHubIssueAuthError(
    signal.reason instanceof DOMException &&
      signal.reason.name === "TimeoutError"
      ? "timeout"
      : "aborted",
  );
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError(signal);
}

function readFiniteClock(now: () => number): number {
  const nowMs = now();
  if (!Number.isFinite(nowMs)) throw new GitHubIssueAuthError("invalid_clock");
  return nowMs;
}

function assertTokenRemaining(
  expiresAtMs: number,
  nowMs: number,
  statusCode: number,
): void {
  if (expiresAtMs <= nowMs + MIN_INSTALLATION_TOKEN_REMAINING_MS) {
    throw new GitHubIssueAuthError("invalid_provider_response", statusCode);
  }
}

async function readBoundedJson(
  response: Response,
  signal: AbortSignal,
): Promise<unknown> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    cancelBody(response);
    throw new GitHubIssueAuthError(
      "invalid_provider_response",
      response.status,
    );
  }
  if (!response.body) {
    throw new GitHubIssueAuthError(
      "invalid_provider_response",
      response.status,
    );
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(abortError(signal));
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
        throw new GitHubIssueAuthError(
          "invalid_provider_response",
          response.status,
        );
      }
      chunks.push(next.value);
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    if (error instanceof GitHubIssueAuthError) throw error;
    if (signal.aborted) throw abortError(signal);
    throw new GitHubIssueAuthError(
      "invalid_provider_response",
      response.status,
    );
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }

  try {
    const text = Buffer.concat(chunks).toString("utf8");
    return JSON.parse(text) as unknown;
  } catch {
    throw new GitHubIssueAuthError(
      "invalid_provider_response",
      response.status,
    );
  }
}

function parseCredentials(value: unknown): GitHubIssueAppCredentials {
  const parsed = GitHubIssueAppCredentialsSchema.safeParse(value);
  if (!parsed.success) throw new GitHubIssueAuthError("invalid_credentials");
  if (
    Buffer.byteLength(parsed.data.privateKey, "utf8") > MAX_PRIVATE_KEY_BYTES
  ) {
    throw new GitHubIssueAuthError("invalid_credentials");
  }
  return parsed.data;
}

function parsePrivateKey(pem: string): KeyObject {
  let key: KeyObject;
  try {
    key = createPrivateKey(pem);
  } catch {
    throw new GitHubIssueAuthError("invalid_private_key");
  }
  if (
    key.asymmetricKeyType !== "rsa" ||
    (key.asymmetricKeyDetails?.modulusLength ?? 0) < MIN_RSA_MODULUS_BITS
  ) {
    throw new GitHubIssueAuthError("invalid_private_key");
  }
  return key;
}

function parseInput(value: unknown): {
  input: GitHubIssueAuthorizationInput;
  installationId: string;
  repositoryId: string;
  repositoryIdNumber: number;
} {
  const parsed = GitHubIssueAuthorizationInputSchema.safeParse(value);
  if (!parsed.success) throw new GitHubIssueAuthError("invalid_scope");
  const identity = parseGitHubRepositoryIdentity(
    parsed.data.repositoryIdentity,
  );
  const installationId = CanonicalPositiveIdSchema.safeParse(
    identity.installationId,
  );
  const repositoryId = CanonicalPositiveIdSchema.safeParse(
    identity.repositoryId,
  );
  const branchPolicy =
    RepositoryBindingInputSchema.shape.allowedBaseBranches.safeParse([
      parsed.data.expectedDefaultBranch,
    ]);
  if (
    !installationId.success ||
    !repositoryId.success ||
    !branchPolicy.success ||
    parsed.data.name === "." ||
    parsed.data.name === ".."
  ) {
    throw new GitHubIssueAuthError("invalid_scope");
  }
  return {
    input: parsed.data,
    installationId: installationId.data,
    repositoryId: repositoryId.data,
    repositoryIdNumber: Number(repositoryId.data),
  };
}

function matchesRepo(
  value: unknown,
  repositoryId: number,
  owner: string,
  name: string,
): boolean {
  if (
    !isRecord(value) ||
    !positiveSafeNumber(value.id) ||
    value.id !== repositoryId
  ) {
    return false;
  }
  if (
    typeof value.name !== "string" ||
    value.name.toLowerCase() !== name.toLowerCase()
  ) {
    return false;
  }
  if (
    typeof value.full_name !== "string" ||
    value.full_name.toLowerCase() !== `${owner}/${name}`.toLowerCase()
  ) {
    return false;
  }
  return (
    isRecord(value.owner) &&
    typeof value.owner.login === "string" &&
    value.owner.login.toLowerCase() === owner.toLowerCase()
  );
}

function requireObject(value: unknown, status: number): JsonRecord {
  if (!isRecord(value)) {
    throw new GitHubIssueAuthError("invalid_provider_response", status);
  }
  return value;
}

export class GitHubIssueInstallationAuthClient {
  readonly #appId: string;
  readonly #privateKey: KeyObject;

  constructor(
    credentials: unknown,
    private readonly options: GitHubIssueInstallationAuthOptions = {},
  ) {
    const parsedCredentials = parseCredentials(credentials);
    this.#appId = parsedCredentials.appId;
    this.#privateKey = parsePrivateKey(parsedCredentials.privateKey);
    readFiniteClock(this.options.now ?? Date.now);
  }

  async authorize(
    value: unknown,
    signal?: AbortSignal,
  ): Promise<GitHubIssueAuthorization> {
    const { input, installationId, repositoryIdNumber } = parseInput(value);
    const now = this.options.now ?? Date.now;
    const nowMs = readFiniteClock(now);
    if (signal?.aborted) throw abortError(signal);

    const timeoutSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const requestSignal = signal
      ? AbortSignal.any([signal, timeoutSignal])
      : timeoutSignal;
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const request = async (
      url: string,
      method: "GET" | "POST",
      credential: string,
      body?: string,
    ): Promise<Response> => {
      throwIfAborted(requestSignal);
      try {
        return await fetchImpl(url, {
          method,
          redirect: "error",
          signal: requestSignal,
          headers: {
            accept: "application/vnd.github+json",
            "x-github-api-version": API_VERSION,
            authorization: `Bearer ${credential}`,
            ...(body === undefined
              ? {}
              : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body }),
        });
      } catch {
        throwIfAborted(requestSignal);
        throw new GitHubIssueAuthError("network_error");
      }
    };
    const appJwt = await this.createAppJwt(nowMs);

    const installationUrl = `${API_ROOT}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.name)}/installation`;
    const installationResponse = await request(installationUrl, "GET", appJwt);
    if (installationResponse.status !== 200) {
      cancelBody(installationResponse);
      throw new GitHubIssueAuthError(
        "provider_rejected",
        installationResponse.status,
      );
    }
    const installation = requireObject(
      await readBoundedJson(installationResponse, requestSignal),
      installationResponse.status,
    );
    const account = installation.account;
    const permissions = installation.permissions;
    if (
      installation.id !== Number(installationId) ||
      installation.app_id !== Number(this.#appId) ||
      installation.suspended_at !== null ||
      !isRecord(account) ||
      typeof account.login !== "string" ||
      account.login.toLowerCase() !== input.owner.toLowerCase() ||
      !isRecord(permissions) ||
      permissions.issues !== "write"
    ) {
      throw new GitHubIssueAuthError(
        "invalid_provider_response",
        installationResponse.status,
      );
    }

    const tokenResponse = await request(
      `${API_ROOT}/app/installations/${installationId}/access_tokens`,
      "POST",
      appJwt,
      JSON.stringify({
        repository_ids: [repositoryIdNumber],
        permissions: { issues: "write", metadata: "read" },
      }),
    );
    if (tokenResponse.status !== 201) {
      cancelBody(tokenResponse);
      throw new GitHubIssueAuthError("provider_rejected", tokenResponse.status);
    }
    const token = requireObject(
      await readBoundedJson(tokenResponse, requestSignal),
      tokenResponse.status,
    );
    const expiresAt =
      typeof token.expires_at === "string" ? token.expires_at : "";
    const expiresAtMs = Date.parse(expiresAt);
    const parsedExpiresAt = IsoDateTimeSchema.safeParse(expiresAt);
    const tokenPermissions = token.permissions;
    const repositories = token.repositories;
    const tokenValidationNowMs = readFiniteClock(now);
    if (
      typeof token.token !== "string" ||
      token.token.trim().length === 0 ||
      Buffer.byteLength(token.token, "utf8") > MAX_INSTALLATION_TOKEN_BYTES ||
      !Number.isFinite(expiresAtMs) ||
      !parsedExpiresAt.success ||
      token.repository_selection !== "selected" ||
      !isRecord(tokenPermissions) ||
      tokenPermissions.issues !== "write" ||
      Object.keys(tokenPermissions).some(
        (key) => key !== "issues" && key !== "metadata",
      ) ||
      (tokenPermissions.metadata !== undefined &&
        tokenPermissions.metadata !== "read") ||
      !Array.isArray(repositories) ||
      repositories.length !== 1 ||
      !matchesRepo(repositories[0], repositoryIdNumber, input.owner, input.name)
    ) {
      throw new GitHubIssueAuthError(
        "invalid_provider_response",
        tokenResponse.status,
      );
    }
    assertTokenRemaining(
      expiresAtMs,
      tokenValidationNowMs,
      tokenResponse.status,
    );

    const repositoryResponse = await request(
      `${API_ROOT}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.name)}`,
      "GET",
      token.token,
    );
    if (repositoryResponse.status !== 200) {
      cancelBody(repositoryResponse);
      throw new GitHubIssueAuthError(
        "provider_rejected",
        repositoryResponse.status,
      );
    }
    const repository = requireObject(
      await readBoundedJson(repositoryResponse, requestSignal),
      repositoryResponse.status,
    );
    if (
      !matchesRepo(repository, repositoryIdNumber, input.owner, input.name) ||
      repository.default_branch !== input.expectedDefaultBranch
    ) {
      throw new GitHubIssueAuthError(
        "invalid_provider_response",
        repositoryResponse.status,
      );
    }
    const returnValidationNowMs = readFiniteClock(now);
    // The final repository readback consumed time from the token's lifetime.
    assertTokenRemaining(
      expiresAtMs,
      returnValidationNowMs,
      repositoryResponse.status,
    );

    return {
      applicationId: input.applicationId,
      bindingId: input.bindingId,
      repositoryIdentity: input.repositoryIdentity,
      accessToken: token.token,
      expiresAt,
      repository: {
        id: String(repositoryIdNumber),
        owner: input.owner,
        name: input.name,
        defaultBranch: input.expectedDefaultBranch,
      },
    };
  }

  private async createAppJwt(nowMs: number): Promise<string> {
    const now = Math.floor(nowMs / 1_000);
    try {
      return await new SignJWT({})
        .setProtectedHeader({ alg: "RS256", typ: "JWT" })
        .setIssuer(this.#appId)
        .setIssuedAt(now - APP_JWT_BACKDATE_SECONDS)
        .setExpirationTime(now + APP_JWT_LIFETIME_SECONDS)
        .sign(this.#privateKey);
    } catch {
      throw new GitHubIssueAuthError("invalid_private_key");
    }
  }
}
