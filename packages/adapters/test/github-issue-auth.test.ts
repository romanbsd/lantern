import { generateKeyPairSync } from "node:crypto";
import { inspect } from "node:util";
import { jwtVerify } from "jose";
import { describe, expect, it, vi } from "vitest";
import {
  GITHUB_ISSUE_AUTHORIZATION_EXPIRY_MARGIN_MS,
  GitHubIssueAppCredentialsSchema,
  GitHubIssueAuthError,
  GitHubIssueInstallationAuthClient,
} from "../src/github-issue-auth.js";

const NOW = Date.UTC(2026, 9, 19, 12, 0, 0);
const OWNER = "acme";
const NAME = "widgets";
const APP_ID = "12345";
const INSTALLATION_ID = "9876";
const REPOSITORY_ID = "222";
const APPLICATION_ID = "10000000-0000-4000-8000-000000000001";
const BINDING_ID = "10000000-0000-4000-8000-000000000002";
const TOKEN = "ghs_test-installation-token";

const keyPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pkcs8 = keyPair.privateKey.export({ format: "pem", type: "pkcs8" });
const publicKey = keyPair.publicKey;

function scope(overrides: Record<string, unknown> = {}) {
  return {
    applicationId: APPLICATION_ID,
    bindingId: BINDING_ID,
    repositoryIdentity: `github://installations/${INSTALLATION_ID}/repositories/${REPOSITORY_ID}`,
    owner: OWNER,
    name: NAME,
    expectedDefaultBranch: "main",
    ...overrides,
  };
}

function installation(overrides: Record<string, unknown> = {}) {
  return {
    id: Number(INSTALLATION_ID),
    app_id: Number(APP_ID),
    account: { login: OWNER },
    suspended_at: null,
    permissions: { issues: "write", metadata: "read" },
    ...overrides,
  };
}

function repository(overrides: Record<string, unknown> = {}) {
  return {
    id: Number(REPOSITORY_ID),
    owner: { login: OWNER },
    name: NAME,
    full_name: `${OWNER}/${NAME}`,
    default_branch: "main",
    ...overrides,
  };
}

function tokenResponse(overrides: Record<string, unknown> = {}) {
  return {
    token: TOKEN,
    expires_at: new Date(NOW + 60 * 60_000).toISOString(),
    permissions: { issues: "write", metadata: "read" },
    repository_selection: "selected",
    repositories: [repository()],
    ...overrides,
  };
}

function jsonResponse(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function client(fetchImpl: typeof fetch, now: () => number = () => NOW) {
  return new GitHubIssueInstallationAuthClient(
    { appId: APP_ID, privateKey: pkcs8 },
    { fetchImpl, now },
  );
}

function queuedFetch(...responses: Response[]) {
  const queue = [...responses];
  const fetchImpl = vi.fn(async () => {
    const response = queue.shift();
    if (!response) throw new Error("unexpected extra fetch");
    return response;
  });
  return fetchImpl as unknown as typeof fetch;
}

function expectConstructorError(
  credentials: unknown,
  fetchImpl: typeof fetch,
  code: string,
  now?: () => number,
) {
  let thrown: unknown;
  try {
    new GitHubIssueInstallationAuthClient(credentials, {
      fetchImpl,
      ...(now ? { now } : {}),
    });
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(GitHubIssueAuthError);
  expect(thrown).toMatchObject({ code });
  expect(fetchImpl).not.toHaveBeenCalled();
}

describe("GitHubIssueInstallationAuthClient", () => {
  it("validates the App JWT and mints a one-repository issue-only token before a fresh identity read", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(installation()))
      .mockResolvedValueOnce(jsonResponse(tokenResponse(), 201))
      .mockResolvedValueOnce(jsonResponse(repository()));
    const auth = client(fetchImpl as unknown as typeof fetch);
    expect(auth.appId).toBe(APP_ID);
    expect(GITHUB_ISSUE_AUTHORIZATION_EXPIRY_MARGIN_MS).toBe(60_000);
    const result = await auth.authorize(scope());

    expect(result).toEqual({
      applicationId: APPLICATION_ID,
      bindingId: BINDING_ID,
      repositoryIdentity: `github://installations/${INSTALLATION_ID}/repositories/${REPOSITORY_ID}`,
      accessToken: TOKEN,
      expiresAt: new Date(NOW + 60 * 60_000).toISOString(),
      repository: {
        id: REPOSITORY_ID,
        owner: OWNER,
        name: NAME,
        defaultBranch: "main",
      },
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);

    const appRequest = fetchImpl.mock.calls[0];
    const mintRequest = fetchImpl.mock.calls[1];
    const readbackRequest = fetchImpl.mock.calls[2];
    expect(String(appRequest?.[0])).toBe(
      `https://api.github.com/repos/${OWNER}/${NAME}/installation`,
    );
    expect(appRequest?.[1]).toMatchObject({
      method: "GET",
      redirect: "error",
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2026-03-10",
      },
    });
    expect(String(mintRequest?.[0])).toBe(
      `https://api.github.com/app/installations/${INSTALLATION_ID}/access_tokens`,
    );
    expect(mintRequest?.[1]).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2026-03-10",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        repository_ids: [Number(REPOSITORY_ID)],
        permissions: { issues: "write", metadata: "read" },
      }),
    });
    expect(readbackRequest?.[1]).toMatchObject({
      method: "GET",
      redirect: "error",
    });
    expect(String(readbackRequest?.[0])).toBe(
      `https://api.github.com/repos/${OWNER}/${NAME}`,
    );
    expect(readbackRequest?.[1]?.headers).toMatchObject({
      accept: "application/vnd.github+json",
      "x-github-api-version": "2026-03-10",
    });
    expect(mintRequest?.[1]?.signal).toBe(appRequest?.[1]?.signal);
    expect(readbackRequest?.[1]?.signal).toBe(appRequest?.[1]?.signal);
    const appJwt = (
      appRequest?.[1]?.headers as Record<string, string>
    ).authorization?.replace("Bearer ", "");
    const mintJwt = (
      mintRequest?.[1]?.headers as Record<string, string>
    ).authorization?.replace("Bearer ", "");
    const readbackToken = (
      readbackRequest?.[1]?.headers as Record<string, string>
    ).authorization;
    expect(appJwt).toBe(mintJwt);
    expect(readbackToken).toBe(`Bearer ${TOKEN}`);
    const verified = await jwtVerify(appJwt ?? "", publicKey, {
      issuer: APP_ID,
      algorithms: ["RS256"],
      currentDate: new Date(NOW),
    });
    expect(verified.protectedHeader).toMatchObject({
      alg: "RS256",
      typ: "JWT",
    });
    expect(verified.payload.iat).toBe(Math.floor(NOW / 1_000) - 60);
    expect(verified.payload.exp).toBe(Math.floor(NOW / 1_000) + 9 * 60);
    expect(JSON.stringify(auth)).not.toContain(pkcs8);
    expect(inspect(auth)).not.toContain(pkcs8);
    const ownKeys = Reflect.ownKeys(auth);
    expect(ownKeys).not.toContain("credentials");
    expect(ownKeys).not.toContain("privateKey");
    for (const key of ownKeys) {
      expect(
        JSON.stringify(Object.getOwnPropertyDescriptor(auth, key)),
      ).not.toContain(pkcs8);
    }
  });

  it("preserves auth JSON parsing when providers omit content-type", async () => {
    const fetchImpl = queuedFetch(
      new Response(JSON.stringify(installation())),
      new Response(JSON.stringify(tokenResponse()), { status: 201 }),
      new Response(JSON.stringify(repository())),
    );
    await expect(client(fetchImpl).authorize(scope())).resolves.toMatchObject({
      accessToken: TOKEN,
    });
  });

  it("accepts a PKCS1 RSA key as well as PKCS8", async () => {
    const pkcs1 = keyPair.privateKey.export({ format: "pem", type: "pkcs1" });
    const fetchImpl = queuedFetch(
      jsonResponse(installation()),
      jsonResponse(tokenResponse(), 201),
      jsonResponse(repository()),
    );
    await expect(
      new GitHubIssueInstallationAuthClient(
        { appId: APP_ID, privateKey: pkcs1 },
        { fetchImpl, now: () => NOW },
      ).authorize(scope()),
    ).resolves.toMatchObject({ accessToken: TOKEN });
  });

  it.each([
    [
      "malformed credential object",
      { appId: APP_ID, privateKey: pkcs8, extra: "x" },
    ],
    ["noncanonical app id", { appId: "0123", privateKey: pkcs8 }],
    ["oversized PEM", { appId: APP_ID, privateKey: "x".repeat(32_769) }],
  ])("rejects %s before any network request", (_label, credentials) => {
    const fetchImpl = vi.fn();
    expectConstructorError(
      credentials,
      fetchImpl as unknown as typeof fetch,
      "invalid_credentials",
    );
  });

  it("rejects weak and non-RSA keys before any network request", () => {
    const weak = generateKeyPairSync("rsa", {
      modulusLength: 1024,
    }).privateKey.export({ format: "pem", type: "pkcs8" });
    const ec = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    }).privateKey.export({ format: "pem", type: "pkcs8" });
    for (const privateKey of [weak, ec, "not a key"]) {
      const fetchImpl = vi.fn();
      expectConstructorError(
        { appId: APP_ID, privateKey },
        fetchImpl as unknown as typeof fetch,
        "invalid_private_key",
      );
    }
    let invalidKeyError: unknown;
    try {
      new GitHubIssueInstallationAuthClient(
        { appId: APP_ID, privateKey: "private-key-secret" },
        { fetchImpl: vi.fn() },
      );
    } catch (error) {
      invalidKeyError = error;
    }
    expect((invalidKeyError as Error).message).not.toContain(
      "private-key-secret",
    );
    expect((invalidKeyError as Error).cause).toBeUndefined();
  });

  it("rejects a non-finite injected clock before making any network request", () => {
    for (const invalidNow of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const fetchImpl = vi.fn();
      expectConstructorError(
        { appId: APP_ID, privateKey: pkcs8 },
        fetchImpl as unknown as typeof fetch,
        "invalid_clock",
        () => invalidNow,
      );
    }
  });

  it.each([
    ["after the mint response", [NOW, NOW, Number.NaN], 2],
    [
      "after final repository readback",
      [NOW, NOW, NOW, Number.POSITIVE_INFINITY],
      3,
    ],
  ])(
    "rejects a non-finite clock %s without retrying",
    async (_label, times, calls) => {
      let index = 0;
      const now = vi.fn(() => times[index++] ?? NOW);
      const fetchImpl = queuedFetch(
        jsonResponse(installation()),
        jsonResponse(tokenResponse(), 201),
        jsonResponse(repository()),
      );

      await expect(
        client(fetchImpl, now).authorize(scope()),
      ).rejects.toMatchObject({ code: "invalid_clock" });
      expect(fetchImpl).toHaveBeenCalledTimes(calls);
    },
  );

  it.each([
    [
      "leading-zero installation id",
      {
        repositoryIdentity: `github://installations/09876/repositories/${REPOSITORY_ID}`,
      },
    ],
    [
      "unsafe repository id",
      {
        repositoryIdentity:
          "github://installations/9876/repositories/9007199254740992",
      },
    ],
    ["dot repository name", { name: "." }],
    ["dot-dot repository name", { name: ".." }],
    ["control branch", { expectedDefaultBranch: "main\nbranch" }],
    ["unknown input key", { unexpected: true }],
  ])("rejects %s before any network request", async (_label, value) => {
    const fetchImpl = vi.fn();
    const input =
      "unexpected" in value ? { ...scope(), unexpected: true } : scope(value);
    const auth = client(fetchImpl as unknown as typeof fetch);
    await expect(auth.authorize(input)).rejects.toMatchObject({
      code: "invalid_scope",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses a pre-aborted request without calling GitHub", async () => {
    const fetchImpl = vi.fn();
    const controller = new AbortController();
    controller.abort();
    await expect(
      client(fetchImpl as unknown as typeof fetch).authorize(
        scope(),
        controller.signal,
      ),
    ).rejects.toMatchObject({
      code: "aborted",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ["wrong installation", installation({ id: 7 })],
    ["missing installation id", installation({ id: undefined })],
    ["wrong app", installation({ app_id: 7 })],
    ["missing app id", installation({ app_id: undefined })],
    ["foreign account", installation({ account: { login: "other-org" } })],
    ["missing account", installation({ account: undefined })],
    [
      "suspended installation",
      installation({ suspended_at: "2026-01-01T00:00:00Z" }),
    ],
    [
      "missing issues permission",
      installation({ permissions: { metadata: "read" } }),
    ],
    ["missing permission object", installation({ permissions: undefined })],
  ])("does not mint a token for %s", async (_label, body) => {
    const fetchImpl = queuedFetch(jsonResponse(body));
    await expect(client(fetchImpl).authorize(scope())).rejects.toMatchObject({
      code: "invalid_provider_response",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "broad repository selection",
      tokenResponse({ repository_selection: "all" }),
    ],
    [
      "multiple repositories",
      tokenResponse({ repositories: [repository(), repository({ id: 223 })] }),
    ],
    [
      "foreign repository",
      tokenResponse({ repositories: [repository({ id: 223 })] }),
    ],
    [
      "extra permission",
      tokenResponse({ permissions: { issues: "write", contents: "write" } }),
    ],
    [
      "wrong issue permission",
      tokenResponse({ permissions: { issues: "read" } }),
    ],
    [
      "expired token",
      tokenResponse({ expires_at: new Date(NOW + 59_999).toISOString() }),
    ],
    ["non-ISO expiry", tokenResponse({ expires_at: "1792414800000" })],
    ["missing token", tokenResponse({ token: undefined })],
  ])("does not use a %s token for a repository read", async (_label, body) => {
    const fetchImpl = queuedFetch(
      jsonResponse(installation()),
      jsonResponse(body, 201),
    );
    await expect(client(fetchImpl).authorize(scope())).rejects.toMatchObject({
      code: "invalid_provider_response",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([NOW + 30_000, NOW + 30_001])(
    "rejects a token with 60 seconds or less remaining at mint validation (%s)",
    async (validationNow) => {
      const now = vi
        .fn()
        .mockReturnValueOnce(NOW)
        .mockReturnValueOnce(NOW)
        .mockReturnValueOnce(validationNow);
      const fetchImpl = queuedFetch(
        jsonResponse(installation()),
        jsonResponse(
          tokenResponse({ expires_at: new Date(NOW + 90_000).toISOString() }),
          201,
        ),
      );

      await expect(
        client(fetchImpl, now).authorize(scope()),
      ).rejects.toMatchObject({ code: "invalid_provider_response" });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    },
  );

  it("accepts a token just over 60 seconds remaining at mint validation", async () => {
    const now = vi
      .fn()
      .mockReturnValueOnce(NOW)
      .mockReturnValueOnce(NOW)
      .mockReturnValueOnce(NOW + 29_999)
      .mockReturnValueOnce(NOW + 29_999);
    const fetchImpl = queuedFetch(
      jsonResponse(installation()),
      jsonResponse(
        tokenResponse({ expires_at: new Date(NOW + 90_000).toISOString() }),
        201,
      ),
      jsonResponse(repository()),
    );

    await expect(
      client(fetchImpl, now).authorize(scope()),
    ).resolves.toMatchObject({
      accessToken: TOKEN,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it.each([NOW + 30_000, NOW + 30_001])(
    "rejects a token with 60 seconds or less remaining after final readback (%s)",
    async (readbackNow) => {
      let currentNow = NOW;
      const now = vi.fn(() => currentNow);
      const repositoryBody = JSON.stringify(repository());
      const split = Math.ceil(repositoryBody.length / 2);
      const delayedRepository = new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(repositoryBody.slice(0, split)),
            );
          },
          pull(controller) {
            currentNow = readbackNow;
            controller.enqueue(
              new TextEncoder().encode(repositoryBody.slice(split)),
            );
            controller.close();
          },
        }),
        { status: 200 },
      );
      const fetchImpl = queuedFetch(
        jsonResponse(installation()),
        jsonResponse(
          tokenResponse({ expires_at: new Date(NOW + 90_000).toISOString() }),
          201,
        ),
        delayedRepository,
      );

      await expect(
        client(fetchImpl, now).authorize(scope()),
      ).rejects.toMatchObject({ code: "invalid_provider_response" });
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    },
  );

  it("accepts a token just over 60 seconds remaining after final readback", async () => {
    let currentNow = NOW;
    const now = vi.fn(() => currentNow);
    const repositoryBody = JSON.stringify(repository());
    const split = Math.ceil(repositoryBody.length / 2);
    const delayedRepository = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(repositoryBody.slice(0, split)),
          );
        },
        pull(controller) {
          currentNow = NOW + 29_999;
          controller.enqueue(
            new TextEncoder().encode(repositoryBody.slice(split)),
          );
          controller.close();
        },
      }),
      { status: 200 },
    );
    const fetchImpl = queuedFetch(
      jsonResponse(installation()),
      jsonResponse(
        tokenResponse({ expires_at: new Date(NOW + 90_000).toISOString() }),
        201,
      ),
      delayedRepository,
    );

    await expect(
      client(fetchImpl, now).authorize(scope()),
    ).resolves.toMatchObject({
      accessToken: TOKEN,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["foreign repository identity", repository({ id: 223 })],
    ["default branch drift", repository({ default_branch: "trunk" })],
  ])("returns no token on final %s", async (_label, body) => {
    const fetchImpl = queuedFetch(
      jsonResponse(installation()),
      jsonResponse(tokenResponse(), 201),
      jsonResponse(body),
    );
    await expect(client(fetchImpl).authorize(scope())).rejects.toMatchObject({
      code: "invalid_provider_response",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("rejects an oversized streamed provider body even without content-length and cancels the stream", async () => {
    let cancelled = false;
    const oversized = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(65_537));
        },
        cancel() {
          cancelled = true;
        },
      }),
      { status: 200 },
    );
    const fetchImpl = queuedFetch(oversized);
    await expect(client(fetchImpl).authorize(scope())).rejects.toMatchObject({
      code: "invalid_provider_response",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(cancelled).toBe(true);
  });

  it("sanitizes malformed JSON and stops before token minting", async () => {
    const fetchImpl = queuedFetch(
      new Response("not-json-with-secret", { status: 200 }),
    );
    await expect(client(fetchImpl).authorize(scope())).rejects.toMatchObject({
      code: "invalid_provider_response",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("stops after a midstream abort while reading installation without provider status", async () => {
    const controller = new AbortController();
    let cancelled = false;
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(stream) {
          stream.enqueue(new TextEncoder().encode('{"id":9876'));
        },
        pull() {
          controller.abort();
        },
        cancel() {
          cancelled = true;
        },
      }),
      { status: 200 },
    );
    const fetchImpl = vi.fn(async () => response);
    await expect(
      client(fetchImpl as unknown as typeof fetch).authorize(
        scope(),
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: "aborted", statusCode: null });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(cancelled).toBe(true);
  });

  it("applies the overall deadline to a pending installation response body", async () => {
    const deadline = new AbortController();
    const timeoutSpy = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation(() => deadline.signal);
    let cancelled = false;
    const response = new Response(
      new ReadableStream<Uint8Array>({
        cancel() {
          cancelled = true;
        },
      }),
      { status: 200 },
    );
    const fetchImpl = vi.fn(async () => response);
    try {
      const pending = client(fetchImpl as unknown as typeof fetch).authorize(
        scope(),
      );
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
      expect(timeoutSpy).toHaveBeenCalledTimes(1);
      expect(timeoutSpy).toHaveBeenCalledWith(15_000);
      deadline.abort(new DOMException("secret timeout reason", "TimeoutError"));
      const thrown = await pending.then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(thrown).toMatchObject({ code: "timeout", statusCode: null });
      expect((thrown as Error).message).not.toContain("secret timeout reason");
      expect((thrown as Error).cause).toBeUndefined();
      await vi.waitFor(() => expect(cancelled).toBe(true));
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it.each([401, 403, 404, 500, 302])(
    "sanitizes a provider rejection status %s and never retries",
    async (status) => {
      const fetchImpl = queuedFetch(
        jsonResponse({ message: "secret provider body" }, status),
      );
      let thrown: unknown;
      try {
        await client(fetchImpl).authorize(scope());
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(GitHubIssueAuthError);
      expect(JSON.stringify(thrown)).not.toContain("secret provider body");
      expect((thrown as Error).message).not.toContain("secret provider body");
      expect((thrown as Error).cause).toBeUndefined();
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    },
  );

  it("sanitizes transport errors without retaining the original cause", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error(`secret ${TOKEN}`);
    });
    let thrown: unknown;
    try {
      await client(fetchImpl as unknown as typeof fetch).authorize(scope());
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: "network_error" });
    expect((thrown as Error).cause).toBeUndefined();
    expect(JSON.stringify(thrown)).not.toContain(TOKEN);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("never accepts unexpected scope data in app credentials schema", () => {
    expect(
      GitHubIssueAppCredentialsSchema.safeParse({
        appId: APP_ID,
        privateKey: pkcs8,
      }).success,
    ).toBe(true);
    expect(
      GitHubIssueAppCredentialsSchema.safeParse({
        appId: APP_ID,
        privateKey: pkcs8,
        token: TOKEN,
      }).success,
    ).toBe(false);
  });
});
