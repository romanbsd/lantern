import { generateKeyPairSync } from "node:crypto";
import {
  buildGitHubIssueCreateActionRequest,
  buildGitHubIssueContent,
  gitHubIssueCreateRequestSha256,
} from "@lantern/core";
import { describe, expect, it, vi } from "vitest";
import {
  GitHubIssueWriteClient,
  GitHubIssueWriteError,
} from "../src/github-issue-write.js";

const NOW = Date.UTC(2026, 9, 19, 12, 0, 0);
const APP_ID = "12345";
const INSTALLATION_ID = "9876";
const REPOSITORY_ID = "222";
const TOKEN = "ghs_test-installation-token";
const applicationId = "10000000-0000-4000-8000-000000000001";
const bindingId = "10000000-0000-4000-8000-000000000002";
const roadmapItemId = "10000000-0000-4000-8000-000000000003";
const readConnectionId = "10000000-0000-4000-8000-000000000004";
const writeConnectionId = "10000000-0000-4000-8000-000000000005";
const decisionId = "10000000-0000-4000-8000-000000000006";
const evidenceId = "10000000-0000-4000-8000-000000000007";

const keyPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKey = keyPair.privateKey.export({ format: "pem", type: "pkcs8" });
const credentials = { appId: APP_ID, privateKey };
const owner = "Example-Org";
const name = "Lantern_repo";
const repositoryIdentity = `github://installations/${INSTALLATION_ID}/repositories/${REPOSITORY_ID}`;
const content = buildGitHubIssueContent({
  applicationId,
  bindingId,
  roadmapItemId,
  title: "Exact issue title",
  body: "Exact issue body with markdown.",
});
const request = buildGitHubIssueCreateActionRequest({
  schemaVersion: "1.0.0",
  kind: "github_issue_create",
  provider: "github",
  adapterRevision: "github-issue-create.v1",
  applicationId,
  content,
  repository: {
    bindingId,
    version: 3,
    readConnectionId,
    repositoryIdentity,
    owner,
    name,
    baseBranch: "main",
  },
  decision: {
    id: decisionId,
    requestSha256: "a".repeat(64),
    citedEvidenceId: evidenceId,
    policyVersion: "github-issue-policy-v2",
  },
  writeConnection: {
    id: writeConnectionId,
    version: 8,
    manifestRevision: "github-issue-write.v1",
    accountIdentity: repositoryIdentity,
  },
});

function jsonResponse(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function installation() {
  return {
    id: Number(INSTALLATION_ID),
    app_id: Number(APP_ID),
    account: { login: owner },
    suspended_at: null,
    permissions: { issues: "write", metadata: "read" },
  };
}

function repository() {
  return {
    id: Number(REPOSITORY_ID),
    owner: { login: owner },
    name,
    full_name: `${owner}/${name}`,
    default_branch: "main",
  };
}

function tokenResponse() {
  return {
    token: TOKEN,
    expires_at: new Date(NOW + 60 * 60_000).toISOString(),
    permissions: { issues: "write", metadata: "read" },
    repository_selection: "selected",
    repositories: [repository()],
  };
}

function issue(overrides: Record<string, unknown> = {}) {
  return {
    id: 555,
    number: 42,
    title: request.content.title,
    body: request.content.body,
    repository_url: `https://api.github.com/repos/${owner}/${name}`,
    ...overrides,
  };
}

function fetcher(
  postResponse: Response = jsonResponse(issue(), 201),
  readResponse: Response = jsonResponse(issue()),
  repositoryResponse: unknown = repository(),
) {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const actualInit = init ?? {};
      requests.push({ url, init: actualInit });
      if (url.endsWith("/installation")) return jsonResponse(installation());
      if (url.endsWith("/access_tokens"))
        return jsonResponse(tokenResponse(), 201);
      if (url === `https://api.github.com/repos/${owner}/${name}`)
        return jsonResponse(repositoryResponse);
      if (url.endsWith("/issues") && actualInit.method === "POST")
        return postResponse;
      if (url.endsWith("/issues/42") && actualInit.method === "GET")
        return readResponse;
      throw new Error("unexpected mocked URL");
    },
  );
  return {
    fetchImpl: fetchImpl as unknown as typeof fetch,
    requests,
    fetchSpy: fetchImpl,
  };
}

function client(fetchImpl: typeof fetch, now: () => number = () => NOW) {
  return new GitHubIssueWriteClient(credentials, { fetchImpl, now });
}

describe("GitHubIssueWriteClient", () => {
  it("uses real App authorization, waits for durable admission, and confirms only exact 201 content", async () => {
    const http = fetcher();
    const writer = client(http.fetchImpl);
    const prepared = await writer.prepareCreate(request);
    expect(http.fetchSpy).toHaveBeenCalledTimes(3);
    expect(
      http.requests.every(({ url }) =>
        url.startsWith("https://api.github.com/"),
      ),
    ).toBe(true);
    let admissionSignal: AbortSignal | undefined;
    const guard = vi.fn(async (signal: AbortSignal) => {
      admissionSignal = signal;
    });
    const effect = await prepared.create(guard);

    expect(guard).toHaveBeenCalledTimes(1);
    expect(effect).toEqual({
      schemaVersion: "1.0.0",
      applicationId,
      bindingId,
      roadmapItemId,
      repositoryIdentity,
      requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      contentSha256: request.content.contentSha256,
      issueId: "555",
      issueNumber: 42,
    });
    expect(http.fetchSpy).toHaveBeenCalledTimes(4);
    const post = http.requests[3]!;
    expect(post.url).toBe(
      `https://api.github.com/repos/${owner}/${name}/issues`,
    );
    expect(post.init).toMatchObject({ method: "POST", redirect: "error" });
    expect(post.init.headers).toMatchObject({
      accept: "application/vnd.github.raw+json",
      authorization: `Bearer ${TOKEN}`,
      "x-github-api-version": "2026-03-10",
      "content-type": "application/json",
    });
    expect(post.init.body).toBe(
      JSON.stringify({
        title: request.content.title,
        body: request.content.body,
      }),
    );
    expect(post.init.signal).toBe(admissionSignal);
    expect(JSON.stringify(effect)).not.toContain(TOKEN);
  });

  it("does not create after authorization body abort and preserves null provider status", async () => {
    const controller = new AbortController();
    const http = fetcher();
    const fetchImpl: typeof fetch = async (input, init) => {
      if (String(input) === `https://api.github.com/repos/${owner}/${name}`) {
        const body = new Response(
          new ReadableStream<Uint8Array>({
            start(stream) {
              stream.enqueue(new TextEncoder().encode('{"id":222'));
            },
            pull() {
              controller.abort();
            },
          }),
          { status: 200 },
        );
        return body;
      }
      return http.fetchImpl(input, init);
    };

    await expect(
      client(fetchImpl).prepareCreate(request, controller.signal),
    ).rejects.toMatchObject({ code: "aborted", statusCode: null });
    expect(
      http.requests.filter(
        ({ url, init }) => url.endsWith("/issues") && init.method === "POST",
      ),
    ).toHaveLength(0);
  });

  it("accepts GitHub's canonical target casing without changing approved content or digests", async () => {
    const canonicalOwner = owner.toLowerCase();
    const canonicalName = name.toLowerCase();
    const canonicalUrl = `https://api.github.com/repos/${canonicalOwner}/${canonicalName}`;
    const canonicalRepository = {
      ...repository(),
      owner: { login: canonicalOwner },
      name: canonicalName,
      full_name: `${canonicalOwner}/${canonicalName}`,
    };
    const canonicalIssue = () => issue({ repository_url: canonicalUrl });

    const createHttp = fetcher(
      jsonResponse(canonicalIssue(), 201),
      undefined,
      canonicalRepository,
    );
    const prepared = await client(createHttp.fetchImpl).prepareCreate(request);
    const effect = await prepared.create(async () => undefined);
    expect(effect.requestSha256).toBe(gitHubIssueCreateRequestSha256(request));
    expect(createHttp.requests[3]?.init.body).toBe(
      JSON.stringify({
        title: request.content.title,
        body: request.content.body,
      }),
    );

    const readHttp = fetcher(
      undefined,
      jsonResponse(canonicalIssue()),
      canonicalRepository,
    );
    const readEffect = await client(readHttp.fetchImpl).readIssue(request, {
      issueId: "555",
      issueNumber: 42,
    });
    expect(readEffect.requestSha256).toBe(
      gitHubIssueCreateRequestSha256(request),
    );
    expect(readHttp.requests.at(-1)?.url).toBe(
      `https://api.github.com/repos/${owner}/${name}/issues/42`,
    );
  });

  it("snapshots the validated request before callers mutate their original", async () => {
    const http = fetcher();
    const mutable = structuredClone(request);
    const prepared = await client(http.fetchImpl).prepareCreate(mutable);
    mutable.content.title = "tampered";
    mutable.content.body = "tampered";
    await prepared.create(async () => undefined);
    expect(http.requests[3]?.init.body).toBe(
      JSON.stringify({
        title: request.content.title,
        body: request.content.body,
      }),
    );
  });

  it("refuses a failed guard without POST and keeps the prepared capability consumed", async () => {
    const http = fetcher();
    const prepared = await client(http.fetchImpl).prepareCreate(request);
    await expect(
      prepared.create(async () => {
        throw new Error("admission refused");
      }),
    ).rejects.toThrow("admission refused");
    await expect(prepared.create(async () => undefined)).rejects.toMatchObject({
      code: "already_dispatched",
    });
    expect(http.fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("keeps the one-shot capability consumed after an invalid callback invocation", async () => {
    const http = fetcher();
    const prepared = await client(http.fetchImpl).prepareCreate(request);
    await expect(prepared.create(undefined as never)).rejects.toMatchObject({
      code: "invalid_request",
    });
    await expect(prepared.create(async () => undefined)).rejects.toMatchObject({
      code: "already_dispatched",
    });
    expect(
      http.requests.filter(({ url }) => url.endsWith("/issues")),
    ).toHaveLength(0);
  });

  it("allows only one concurrent use of a prepared create capability", async () => {
    const http = fetcher();
    const prepared = await client(http.fetchImpl).prepareCreate(request);
    let release!: () => void;
    const admission = new Promise<void>((resolve) => {
      release = resolve;
    });
    const guard = vi.fn(async () => admission);
    const first = prepared.create(guard);
    const second = prepared.create(guard);
    release();
    const results = await Promise.allSettled([first, second]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    expect(guard).toHaveBeenCalledTimes(1);
    expect(
      http.requests.filter(
        ({ url, init }) => url.endsWith("/issues") && init.method === "POST",
      ),
    ).toHaveLength(1);
  });

  it.each(["resolve", "reject"] as const)(
    "races caller abort against an admission callback that later %s without POST",
    async (lateOutcome) => {
      const http = fetcher();
      const controller = new AbortController();
      const prepared = await client(http.fetchImpl).prepareCreate(
        request,
        controller.signal,
      );
      let resolve!: () => void;
      let reject!: (error: Error) => void;
      const admission = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      const createPromise = prepared.create(() => admission);
      await Promise.resolve();
      controller.abort();
      await expect(createPromise).rejects.toMatchObject({ code: "aborted" });
      if (lateOutcome === "resolve") resolve();
      else reject(new Error("late admission failure"));
      await Promise.resolve();
      expect(
        http.requests.filter(
          ({ url, init }) => url.endsWith("/issues") && init.method === "POST",
        ),
      ).toHaveLength(0);
    },
  );

  it("bounds an admission callback by the shared fifteen-second operation signal", async () => {
    const http = fetcher();
    const timeoutController = new AbortController();
    const timeoutSpy = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(timeoutController.signal);
    try {
      const prepared = await client(http.fetchImpl).prepareCreate(request);
      let resolveAdmission!: () => void;
      const admission = new Promise<void>((resolve) => {
        resolveAdmission = resolve;
      });
      const guard = vi.fn(() => admission);
      const createPromise = prepared.create(guard);
      await Promise.resolve();
      expect(guard).toHaveBeenCalledTimes(1);
      timeoutController.abort(new DOMException("timed out", "TimeoutError"));
      await expect(createPromise).rejects.toMatchObject({ code: "timeout" });
      resolveAdmission();
      await Promise.resolve();
      expect(
        http.requests.filter(
          ({ url, init }) => url.endsWith("/issues") && init.method === "POST",
        ),
      ).toHaveLength(0);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it.each([
    ["aborted after admission", "abort"],
    ["invalid clock after admission", "clock"],
    ["expired authorization after admission", "expired"],
    ["authorization at the safety margin after admission", "margin"],
  ])("does not POST when %s", async (_label, condition) => {
    const http = fetcher();
    let now = NOW;
    const controller = new AbortController();
    const prepared = await client(http.fetchImpl, () => now).prepareCreate(
      request,
      controller.signal,
    );
    await expect(
      prepared.create(async () => {
        if (condition === "abort") controller.abort();
        if (condition === "clock") now = Number.NaN;
        if (condition === "expired") now = NOW + 60 * 60_000;
        if (condition === "margin") now = NOW + 60 * 60_000 - 60_000;
      }),
    ).rejects.toBeInstanceOf(GitHubIssueWriteError);
    expect(
      http.requests.filter(
        ({ url, init }) => url.endsWith("/issues") && init.method === "POST",
      ),
    ).toHaveLength(0);
  });

  it("checks abort and authorization expiry before calling the admission guard", async () => {
    for (const condition of ["abort", "expired", "margin"] as const) {
      const http = fetcher();
      let now = NOW;
      const controller = new AbortController();
      const prepared = await client(http.fetchImpl, () => now).prepareCreate(
        request,
        controller.signal,
      );
      const guard = vi.fn(async () => undefined);
      if (condition === "abort") controller.abort();
      else now = NOW + 60 * 60_000;
      if (condition === "margin") now = NOW + 60 * 60_000 - 60_000;
      await expect(prepared.create(guard)).rejects.toBeInstanceOf(
        GitHubIssueWriteError,
      );
      expect(guard).not.toHaveBeenCalled();
      expect(
        http.requests.filter(
          ({ url, init }) => url.endsWith("/issues") && init.method === "POST",
        ),
      ).toHaveLength(0);
    }
  });

  it("performs a fresh authorization and exactly one known-number GET for receipt recovery", async () => {
    const http = fetcher(
      undefined,
      jsonResponse(
        issue({
          repository: { id: Number(REPOSITORY_ID) },
          performed_via_github_app: { id: Number(APP_ID) },
        }),
      ),
    );
    const effect = await client(http.fetchImpl).readIssue(request, {
      issueId: "555",
      issueNumber: 42,
    });
    expect(effect.issueId).toBe("555");
    expect(http.fetchSpy).toHaveBeenCalledTimes(4);
    expect(http.requests[3]).toMatchObject({
      url: `https://api.github.com/repos/${owner}/${name}/issues/42`,
      init: { method: "GET", redirect: "error" },
    });
    expect(
      http.requests.filter(
        ({ url, init }) => url.endsWith("/issues") && init.method === "POST",
      ),
    ).toHaveLength(0);
  });

  it("refuses a known-number GET at the sixty-second token margin", async () => {
    const http = fetcher();
    let clockReads = 0;
    const now = () => {
      clockReads += 1;
      return clockReads <= 4 ? NOW : NOW + 60 * 60_000 - 60_000;
    };
    await expect(
      client(http.fetchImpl, now).readIssue(request, {
        issueId: "555",
        issueNumber: 42,
      }),
    ).rejects.toMatchObject({ code: "authorization_failed" });
    expect(http.requests.some(({ url }) => url.endsWith("/issues/42"))).toBe(
      false,
    );
  });

  it.each([
    ["unsafe issue ID", { id: Number.MAX_SAFE_INTEGER + 1 }],
    ["nonpositive issue ID", { id: 0 }],
    ["unsafe issue number", { number: Number.MAX_SAFE_INTEGER + 1 }],
    ["missing body", { body: undefined }],
    ["null body", { body: null }],
    ["wrong title", { title: "other" }],
    ["wrong marker body", { body: "body without the canonical marker" }],
    [
      "wrong repo URL",
      { repository_url: "https://api.github.com/repos/other/repo" },
    ],
    [
      "foreign origin",
      { repository_url: "https://evil.example/repos/Example-Org/Lantern_repo" },
    ],
    [
      "foreign port",
      {
        repository_url:
          "https://api.github.com:444/repos/Example-Org/Lantern_repo",
      },
    ],
    [
      "userinfo",
      {
        repository_url:
          "https://user@api.github.com/repos/Example-Org/Lantern_repo",
      },
    ],
    [
      "query string",
      {
        repository_url:
          "https://api.github.com/repos/Example-Org/Lantern_repo?x=1",
      },
    ],
    [
      "fragment",
      {
        repository_url:
          "https://api.github.com/repos/Example-Org/Lantern_repo#issue",
      },
    ],
    [
      "extra path segment",
      {
        repository_url:
          "https://api.github.com/repos/Example-Org/Lantern_repo/issues",
      },
    ],
    [
      "dot segment path normalization",
      {
        repository_url:
          "https://api.github.com/repos/Example-Org/other/../Lantern_repo",
      },
    ],
    ["pull request shape", { pull_request: {} }],
    ["wrong nested repository ID", { repository: { id: 999 } }],
    ["wrong app attribution", { performed_via_github_app: { id: 999 } }],
  ])("does not confirm a %s response", async (_label, override) => {
    const http = fetcher(jsonResponse(issue(override), 201));
    const prepared = await client(http.fetchImpl).prepareCreate(request);
    await expect(prepared.create(async () => undefined)).rejects.toMatchObject({
      code: "invalid_provider_response",
    });
    expect(
      http.requests.filter(
        ({ url, init }) => url.endsWith("/issues") && init.method === "POST",
      ),
    ).toHaveLength(1);
  });

  it("does not retry non-201 responses or expose provider body content", async () => {
    const secretBody = "provider-private-body-token";
    const http = fetcher(
      new Response(secretBody, {
        status: 429,
        headers: { "content-type": "application/json" },
      }),
    );
    const prepared = await client(http.fetchImpl).prepareCreate(request);
    let thrown: unknown;
    try {
      await prepared.create(async () => undefined);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      code: "provider_rejected",
      statusCode: 429,
    });
    expect(String(thrown)).not.toContain(secretBody);
    expect(
      http.requests.filter(
        ({ url, init }) => url.endsWith("/issues") && init.method === "POST",
      ),
    ).toHaveLength(1);
  });

  it.each([301, 404, 410, 429, 500, 503])(
    "does not treat create status %i as confirmation or retry it",
    async (status) => {
      const http = fetcher(
        new Response("untrusted provider details", {
          status,
          headers: { "content-type": "application/json" },
        }),
      );
      const prepared = await client(http.fetchImpl).prepareCreate(request);
      await expect(
        prepared.create(async () => undefined),
      ).rejects.toMatchObject({
        code: "provider_rejected",
        statusCode: status,
      });
      expect(
        http.requests.filter(
          ({ url, init }) => url.endsWith("/issues") && init.method === "POST",
        ),
      ).toHaveLength(1);
    },
  );

  it("sanitizes uncertain network failures and never retries the POST", async () => {
    const base = fetcher();
    const fetchImpl: typeof fetch = async (input, init) => {
      if (String(input).endsWith("/issues") && init?.method === "POST") {
        base.requests.push({ url: String(input), init });
        throw new Error("network leaked this-provider-secret");
      }
      return base.fetchImpl(input, init);
    };
    const prepared = await client(fetchImpl).prepareCreate(request);
    let thrown: unknown;
    try {
      await prepared.create(async () => undefined);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: "network_error" });
    expect(String(thrown)).not.toContain("this-provider-secret");
    expect(
      base.requests.filter(
        ({ url, init }) => url.endsWith("/issues") && init.method === "POST",
      ),
    ).toHaveLength(1);
  });

  it("rejects malformed and oversized create response bodies", async () => {
    const responses = [
      new Response("not-json", {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
      new Response("x".repeat(256 * 1024 + 1), {
        status: 201,
        headers: {
          "content-type": "application/json",
          "content-length": String(256 * 1024 + 1),
        },
      }),
      new Response(
        new ReadableStream<Uint8Array>({
          start(stream) {
            stream.enqueue(new Uint8Array(256 * 1024));
            stream.enqueue(new Uint8Array(1));
            stream.close();
          },
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      ),
      new Response("{}", {
        status: 201,
        headers: { "content-type": "text/plain" },
      }),
    ];
    for (const response of responses) {
      const http = fetcher(response);
      const prepared = await client(http.fetchImpl).prepareCreate(request);
      await expect(
        prepared.create(async () => undefined),
      ).rejects.toMatchObject({
        code: "invalid_provider_response",
      });
    }
  });

  it("cancels a partially read response when the caller aborts without provider status", async () => {
    const controller = new AbortController();
    const http = fetcher();
    let bodyCancelled = false;
    const fetchImpl: typeof fetch = async (input, init) => {
      if (String(input).endsWith("/issues") && init?.method === "POST") {
        http.requests.push({ url: String(input), init });
        const body = new ReadableStream<Uint8Array>({
          start(stream) {
            stream.enqueue(new TextEncoder().encode('{"id":555'));
          },
          pull() {
            controller.abort();
          },
          cancel() {
            bodyCancelled = true;
          },
        });
        return new Response(body, {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      return http.fetchImpl(input, init);
    };
    const prepared = await client(fetchImpl).prepareCreate(
      request,
      controller.signal,
    );
    await expect(prepared.create(async () => undefined)).rejects.toMatchObject({
      code: "aborted",
      statusCode: null,
    });
    expect(
      http.requests.filter(
        ({ url, init }) => url.endsWith("/issues") && init.method === "POST",
      ),
    ).toHaveLength(1);
    await vi.waitFor(() => expect(bodyCancelled).toBe(true));
  });

  it("reports a body deadline without provider status and consumes the create capability", async () => {
    const deadline = new AbortController();
    const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
    let timeoutCalls = 0;
    const timeoutSpy = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((milliseconds) => {
        timeoutCalls += 1;
        return timeoutCalls === 1
          ? nativeTimeout(milliseconds)
          : deadline.signal;
      });
    let bodyCancelled = false;
    const http = fetcher(
      new Response(
        new ReadableStream<Uint8Array>({
          start(stream) {
            stream.enqueue(new TextEncoder().encode('{"id":555'));
          },
          cancel() {
            bodyCancelled = true;
          },
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      ),
    );
    try {
      const prepared = await client(http.fetchImpl).prepareCreate(request);
      const pending = prepared.create(async () => undefined);
      await vi.waitFor(() =>
        expect(
          http.requests.filter(
            ({ url, init }) =>
              url.endsWith("/issues") && init.method === "POST",
          ),
        ).toHaveLength(1),
      );
      deadline.abort(
        new DOMException("private timeout reason", "TimeoutError"),
      );
      await expect(pending).rejects.toMatchObject({
        code: "timeout",
        statusCode: null,
      });
      await vi.waitFor(() => expect(bodyCancelled).toBe(true));
      await expect(
        prepared.create(async () => undefined),
      ).rejects.toMatchObject({
        code: "already_dispatched",
      });
      expect(
        http.requests.filter(
          ({ url, init }) => url.endsWith("/issues") && init.method === "POST",
        ),
      ).toHaveLength(1);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it("rejects a known-issue read mismatch without any create request", async () => {
    const http = fetcher(undefined, jsonResponse(issue({ id: 556 })));
    await expect(
      client(http.fetchImpl).readIssue(request, {
        issueId: "555",
        issueNumber: 42,
      }),
    ).rejects.toMatchObject({ code: "invalid_provider_response" });
    expect(
      http.requests.filter(
        ({ url, init }) => url.endsWith("/issues") && init.method === "POST",
      ),
    ).toHaveLength(0);
    expect(http.requests.at(-1)?.init.method).toBe("GET");
  });

  it.each([404, 410, 301])(
    "does not turn a known-issue GET status %i into create authority",
    async (status) => {
      const http = fetcher(
        undefined,
        new Response("private resource", { status }),
      );
      await expect(
        client(http.fetchImpl).readIssue(request, {
          issueId: "555",
          issueNumber: 42,
        }),
      ).rejects.toMatchObject({
        code: "provider_rejected",
        statusCode: status,
      });
      expect(
        http.requests.filter(
          ({ url, init }) => url.endsWith("/issues") && init.method === "POST",
        ),
      ).toHaveLength(0);
      expect(http.requests.at(-1)?.init.method).toBe("GET");
    },
  );
});
