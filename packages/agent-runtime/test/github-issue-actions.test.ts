import { generateKeyPairSync, randomUUID } from "node:crypto";
import type {
  ExternalAction,
  IntegrationConnection,
} from "@lantern/company-model";
import {
  ApplicationIdSchema,
  RepositoryBindingIdSchema,
  RoadmapItemIdSchema,
  githubIssueCreateCapability,
  githubIssueCreateActionKind,
  githubIssueCreateAutonomyProfile,
  githubIssueCreateAdapterRevision,
  githubIssueWriteConnectionManifestRevision,
  githubIssueWriteConnectionProvider,
  githubIssueWriteScope,
  githubProvider,
  repositoryCiEvidenceCollectionCapability,
  type GitHubIssueConfirmedEffect,
} from "@lantern/contracts";
import {
  buildGitHubIssueCreateActionRequest,
  buildGitHubIssueContent,
  canonicalSha256,
  gitHubIssueCreateRequestSha256,
} from "@lantern/core";
import {
  GitHubIssueDispatchStateError,
  type GitHubIssueReceipt,
  type RepositoryBinding,
} from "@lantern/db";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  createGitHubIssueCreateActionAdapter,
  registerGitHubIssueCreateActionAdapter,
} from "../src/github-issue-actions.js";
import {
  ExternalActionAdapterRegistry,
  ExternalActionExecutionError,
} from "../src/external-action-runtime.js";

const applicationId = ApplicationIdSchema.parse(randomUUID());
const companyId = randomUUID();
const bindingId = RepositoryBindingIdSchema.parse(randomUUID());
const readConnectionId = randomUUID();
const writeConnectionId = randomUUID();
const actionId = randomUUID();
const leaseId = randomUUID();
const roadmapItemId = RoadmapItemIdSchema.parse(randomUUID());
const decisionId = randomUUID();
const evidenceId = randomUUID();
const nowMs = Date.UTC(2026, 9, 20, 12, 0, 0);
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" });
const secretRef = "GITHUB_ISSUE_APP_CREDENTIALS";
const repositoryIdentity = "github://installations/71/repositories/1801";
const title = "Activation improvement";

const request = buildGitHubIssueCreateActionRequest({
  schemaVersion: "1.0.0",
  kind: githubIssueCreateActionKind,
  provider: githubProvider,
  adapterRevision: githubIssueCreateAdapterRevision,
  applicationId,
  content: buildGitHubIssueContent({
    applicationId,
    bindingId,
    roadmapItemId,
    title,
    body: "Describe the validated improvement.",
  }),
  repository: {
    bindingId,
    version: 1,
    readConnectionId,
    repositoryIdentity,
    owner: "lantern-test",
    name: "issue-intent",
    baseBranch: "main",
  },
  decision: {
    id: decisionId,
    requestSha256: canonicalSha256({ proposal: "activation" }),
    citedEvidenceId: evidenceId,
    policyVersion: "github-issue-policy.v1",
  },
  writeConnection: {
    id: writeConnectionId,
    version: 1,
    manifestRevision: githubIssueWriteConnectionManifestRevision,
    accountIdentity: repositoryIdentity,
  },
});

const action: ExternalAction = {
  id: actionId,
  type: "external_action",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: new Date(nowMs).toISOString(),
  createdBy: { kind: "human", id: "fixture-operator" },
  traceId: randomUUID(),
  causationId: null,
  correlationId: null,
  provenance: [],
  runId: null,
  capability: githubIssueCreateCapability,
  riskClass: 3,
  status: "executing",
  request: JSON.parse(JSON.stringify(request)) as ExternalAction["request"],
  requestSha256: gitHubIssueCreateRequestSha256(request),
  idempotencyKey: `github-issue:${randomUUID()}`,
  approvalId: randomUUID(),
  providerReference: null,
};

const issue = (changes: Record<string, unknown> = {}) => ({
  id: 9901,
  number: 42,
  title: request.content.title,
  body: request.content.body,
  repository_url: "https://api.github.com/repos/lantern-test/issue-intent",
  repository: { id: 1801 },
  performed_via_github_app: { id: 123 },
  ...changes,
});

const effect: GitHubIssueConfirmedEffect = {
  schemaVersion: "1.0.0",
  applicationId,
  bindingId,
  roadmapItemId,
  repositoryIdentity,
  requestSha256: action.requestSha256,
  contentSha256: request.content.contentSha256,
  issueId: "9901",
  issueNumber: 42,
};

const writeConnection: IntegrationConnection = {
  id: writeConnectionId,
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: new Date(nowMs).toISOString(),
  createdBy: { kind: "service", id: "test" },
  traceId: randomUUID(),
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider: githubIssueWriteConnectionProvider,
  displayName: "GitHub issue write",
  capabilities: [githubIssueCreateCapability],
  secretRef,
  grantedScopes: [githubIssueWriteScope],
  accountIdentity: repositoryIdentity,
  manifestRevision: githubIssueWriteConnectionManifestRevision,
  enabled: true,
  health: {
    status: "healthy",
    code: null,
    message: null,
    retryAt: null,
  },
  lastCheckedAt: new Date(nowMs).toISOString(),
  updatedAt: new Date(nowMs).toISOString(),
};

const broadenedWriteConnectionCases: readonly {
  name: string;
  override: Partial<IntegrationConnection>;
}[] = [
  {
    name: "an extra capability",
    override: {
      capabilities: [githubIssueCreateCapability, "repository:admin"],
    },
  },
  {
    name: "a duplicate capability",
    override: {
      capabilities: [githubIssueCreateCapability, githubIssueCreateCapability],
    },
  },
  {
    name: "an extra scope",
    override: { grantedScopes: [githubIssueWriteScope, "issues:read"] },
  },
  {
    name: "a duplicate scope",
    override: {
      grantedScopes: [githubIssueWriteScope, githubIssueWriteScope],
    },
  },
];

const readConnection: IntegrationConnection = {
  ...writeConnection,
  id: readConnectionId,
  provider: githubProvider,
  displayName: "GitHub repository read",
  capabilities: [repositoryCiEvidenceCollectionCapability],
  secretRef: "GITHUB_READ_TOKEN",
  grantedScopes: ["repo:read"],
  manifestRevision: "github@1.0.0",
};

const binding: RepositoryBinding = {
  id: bindingId,
  companyId,
  applicationId,
  provider: githubProvider,
  connectionId: readConnectionId,
  repositoryIdentity,
  repositoryId: "1801",
  owner: "lantern-test",
  name: "issue-intent",
  allowedBaseBranches: ["main"],
  allowedWorkflows: [],
  issueProject: null,
  capabilities: [repositoryCiEvidenceCollectionCapability],
  enabled: true,
  version: 1,
  createdBy: "fixture",
  updatedBy: "fixture",
  createdAt: new Date(nowMs).toISOString(),
  updatedAt: new Date(nowMs).toISOString(),
};

const historicalReceipt = (
  savedEffect: GitHubIssueConfirmedEffect,
): GitHubIssueReceipt => ({
  applicationId,
  actionId,
  dispatchLeaseId: leaseId,
  requestSha256: action.requestSha256,
  effect: savedEffect,
  evidenceId: randomUUID(),
  recordedAt: new Date(nowMs).toISOString(),
});

type FixtureOptions = {
  existingReceipt?: GitHubIssueReceipt | null;
  failDispatch?: Error;
  failReceipt?: boolean;
  failPost?: boolean;
  mismatchReadback?: boolean;
  abortOnReceipt?: AbortController;
  bindingOverride?: Partial<RepositoryBinding>;
  connectionOverride?: Partial<IntegrationConnection>;
  readbackConnectionOverride?: Partial<IntegrationConnection>;
  readConnectionOverride?: Partial<IntegrationConnection>;
  onReceiptLookup?: () => void;
  onReceipt?: () => Promise<void>;
  postStatus?: number;
  invalidPost?: boolean;
  credentialJson?: string;
  authFailureStatus?: number;
  missingSecret?: boolean;
  rejectDispatchWithUnknownError?: boolean;
  mutatePreparedSecretRefDuringAuthorization?: boolean;
  abortOnReadbackVerified?: AbortController;
  holdDispatch?: {
    promise: Promise<void>;
    resolve(): void;
  };
};

function fixture(options: FixtureOptions = {}) {
  const events: string[] = [];
  const calls: {
    url: string;
    method: string;
    signal?: AbortSignal | undefined;
    body?: string | undefined;
  }[] = [];
  const logs: Record<string, unknown>[] = [];
  let admissionSignal: AbortSignal | undefined;
  let storedReceipt: GitHubIssueReceipt | null = null;
  const privateEnvironment = options.missingSecret
    ? {}
    : {
        [secretRef]:
          options.credentialJson ??
          JSON.stringify({ appId: "123", privateKey: privateKeyPem }),
        ...(options.mutatePreparedSecretRefDuringAuthorization
          ? {
              GITHUB_ROTATED_APP_CREDENTIALS: JSON.stringify({
                appId: "123",
                privateKey: privateKeyPem,
              }),
            }
          : {}),
      };
  let initiallyPreparedConnection: IntegrationConnection | undefined;
  const dispatch = {
    async beginDispatch(input: {
      applicationId: string;
      actionId: string;
      requestSha256: string;
      dispatchLeaseId: string;
      attempt: number;
      preparedWriteSecretRef: string;
      beforeDispatch: AbortSignal;
    }) {
      events.push("dispatch");
      expect(input).toMatchObject({
        applicationId,
        actionId,
        requestSha256: action.requestSha256,
        dispatchLeaseId: leaseId,
        attempt: 1,
        preparedWriteSecretRef: secretRef,
      });
      admissionSignal = input.beforeDispatch;
      if (options.holdDispatch) await options.holdDispatch.promise;
      if (options.failDispatch) throw options.failDispatch;
      if (options.rejectDispatchWithUnknownError)
        throw new Error("private SQL callback detail");
      return { ...input, dispatchStartedAt: new Date().toISOString() };
    },
  };
  const receipts = {
    async get(receivedApplicationId: string, receivedActionId: string) {
      events.push("receipt_lookup");
      options.onReceiptLookup?.();
      expect(receivedApplicationId).toBe(applicationId);
      expect(receivedActionId).toBe(actionId);
      return options.existingReceipt ?? null;
    },
    async recordConfirmedEffect(input: {
      applicationId: string;
      actionId: string;
      dispatchLeaseId: string;
      effect: unknown;
    }) {
      events.push("receipt");
      if (options.failReceipt) throw new Error("private database detail");
      expect(input).toMatchObject({
        applicationId,
        actionId,
        dispatchLeaseId: leaseId,
      });
      await options.onReceipt?.();
      storedReceipt = historicalReceipt(
        input.effect as GitHubIssueConfirmedEffect,
      );
      options.abortOnReceipt?.abort();
      return storedReceipt;
    },
  };
  const connections = {
    async get(receivedApplicationId: string, connectionId: string) {
      events.push(`connection:${connectionId}`);
      expect(receivedApplicationId).toBe(applicationId);
      if (connectionId === writeConnectionId)
        return (initiallyPreparedConnection = {
          ...writeConnection,
          ...(events.includes("receipt")
            ? options.readbackConnectionOverride
            : options.connectionOverride),
        });
      if (connectionId === readConnectionId)
        return { ...readConnection, ...options.readConnectionOverride };
      return null;
    },
  };
  const bindings = {
    async getBinding(receivedApplicationId: string, receivedBindingId: string) {
      events.push("binding");
      expect(receivedApplicationId).toBe(applicationId);
      expect(receivedBindingId).toBe(bindingId);
      return { ...binding, ...options.bindingOverride };
    },
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    calls.push({
      url,
      method,
      signal: init?.signal as AbortSignal | undefined,
      ...(body === undefined ? {} : { body }),
    });
    const parsedUrl = new URL(url);
    expect(parsedUrl.origin).toBe("https://api.github.com");
    const pathname = parsedUrl.pathname;
    if (
      pathname === "/repos/lantern-test/issue-intent/installation" &&
      method === "GET"
    ) {
      events.push("auth_installation");
      if (
        options.mutatePreparedSecretRefDuringAuthorization &&
        initiallyPreparedConnection
      )
        initiallyPreparedConnection.secretRef =
          "GITHUB_ROTATED_APP_CREDENTIALS";
      return jsonResponse(
        {
          id: 71,
          app_id: 123,
          suspended_at: null,
          account: { login: "lantern-test" },
          permissions: { issues: "write", metadata: "read" },
        },
        options.authFailureStatus ?? 200,
      );
    }
    if (
      pathname === "/app/installations/71/access_tokens" &&
      method === "POST"
    ) {
      events.push("auth_token");
      return jsonResponse(
        {
          token: "fixture-installation-token",
          expires_at: new Date(nowMs + 60 * 60_000).toISOString(),
          repository_selection: "selected",
          permissions: { issues: "write", metadata: "read" },
          repositories: [
            {
              id: 1801,
              name: "issue-intent",
              full_name: "lantern-test/issue-intent",
              owner: { login: "lantern-test" },
            },
          ],
        },
        201,
      );
    }
    if (pathname === "/repos/lantern-test/issue-intent" && method === "GET") {
      events.push("auth_repository");
      return jsonResponse({
        id: 1801,
        name: "issue-intent",
        full_name: "lantern-test/issue-intent",
        owner: { login: "lantern-test" },
        default_branch: "main",
      });
    }
    if (
      pathname === "/repos/lantern-test/issue-intent/issues" &&
      method === "POST"
    ) {
      events.push("issue_post");
      expect(init?.signal).toBe(admissionSignal);
      expect(JSON.parse(body ?? "{}")).toEqual({
        title: request.content.title,
        body: request.content.body,
      });
      if (options.failPost)
        throw new Error("private provider transport detail");
      if (options.invalidPost) return jsonResponse({ id: "not-an-issue" }, 201);
      return jsonResponse(issue(), options.postStatus ?? 201);
    }
    if (
      pathname === "/repos/lantern-test/issue-intent/issues/42" &&
      method === "GET"
    ) {
      events.push("issue_get");
      return jsonResponse(
        options.mismatchReadback ? issue({ body: "different body" }) : issue(),
      );
    }
    throw new Error(`Unexpected closed-fixture request: ${method} ${pathname}`);
  };
  const adapter = createGitHubIssueCreateActionAdapter({
    bindings,
    connections,
    dispatch,
    environment: privateEnvironment,
    fetchImpl,
    logger: {
      info(fields: unknown) {
        const safeFields = fields as Record<string, unknown>;
        logs.push(safeFields);
        if (safeFields.eventType === "github_issue.readback_verified")
          options.abortOnReadbackVerified?.abort();
      },
      warn(fields: unknown) {
        logs.push(fields as Record<string, unknown>);
      },
      error(fields: unknown) {
        logs.push(fields as Record<string, unknown>);
      },
      debug(fields: unknown) {
        logs.push(fields as Record<string, unknown>);
      },
    } as never,
    now: () => nowMs,
    receipts,
  });
  const context = (
    overrides: Partial<Parameters<typeof adapter.execute>[0]> = {},
    claim: Parameters<typeof adapter.execute>[0]["executionClaim"] | null = {
      leaseId,
      attempt: 1,
    },
  ) => ({
    action,
    idempotencyKey: action.idempotencyKey,
    signal: new AbortController().signal,
    ...(claim ? { executionClaim: claim } : {}),
    ...overrides,
  });
  return {
    adapter,
    calls,
    context,
    events,
    logs,
    get admissionSignal() {
      return admissionSignal;
    },
    get storedReceipt() {
      return storedReceipt;
    },
  };
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function expectExecutionError(error: unknown, outcomeUnknown: boolean): void {
  expect(error).toBeInstanceOf(ExternalActionExecutionError);
  expect(error).toMatchObject({ retryable: false, outcomeUnknown });
  expect((error as Error).message).not.toContain("private");
}

afterAll(() => {
  vi.restoreAllMocks();
});

describe("GitHub issue worker adapter", () => {
  it("prepares with the real App client, fences once, stores the receipt before exact-ID readback", async () => {
    const f = fixture();
    const result = await f.adapter.execute(f.context());

    expect(
      f.calls.filter(
        (call) => call.method === "POST" && call.url.endsWith("/issues"),
      ),
    ).toHaveLength(1);
    expect(
      f.calls.filter(
        (call) => call.method === "GET" && call.url.endsWith("/issues/42"),
      ),
    ).toHaveLength(1);
    expect(f.events.indexOf("dispatch")).toBeLessThan(
      f.events.indexOf("issue_post"),
    );
    expect(f.events.indexOf("issue_post")).toBeLessThan(
      f.events.indexOf("receipt"),
    );
    expect(f.events.indexOf("receipt")).toBeLessThan(
      f.events.indexOf("issue_get"),
    );
    expect(f.admissionSignal).toBe(
      f.calls.find((call) => call.url.endsWith("/issues"))?.signal,
    );
    const tokenRequest = f.calls.find((call) =>
      call.url.endsWith("/access_tokens"),
    );
    expect(JSON.parse(tokenRequest?.body ?? "{}")).toEqual({
      repository_ids: [1801],
      permissions: { issues: "write", metadata: "read" },
    });
    expect(result).toMatchObject({
      providerReference:
        "https://github.com/lantern-test/issue-intent/issues/42",
      response: {
        confirmedEffect: effect,
        receipt: {
          evidenceId: expect.any(String),
          recordedAt: expect.any(String),
        },
      },
    });
  });

  it("refuses malformed action scope before looking up a receipt or authorizing", async () => {
    const f = fixture();
    await expect(
      f.adapter.execute(
        f.context({
          action: {
            ...action,
            requestSha256: canonicalSha256({ wrong: true }),
          },
        }),
      ),
    ).rejects.toMatchObject({ retryable: false, outcomeUnknown: false });
    expect(f.events).toEqual([]);
    expect(f.calls).toEqual([]);
  });

  it("refuses an action whose application scope differs from the immutable request", async () => {
    const f = fixture();
    await expect(
      f.adapter.execute(
        f.context({ action: { ...action, applicationId: randomUUID() } }),
      ),
    ).rejects.toMatchObject({
      retryable: false,
      outcomeUnknown: false,
    });
    expect(f.events).toEqual([]);
    expect(f.calls).toEqual([]);
  });

  it("registers unconditionally without reading secrets or making startup requests", () => {
    const registry = new ExternalActionAdapterRegistry();
    let envReads = 0;
    const environment = new Proxy(
      {},
      {
        get() {
          envReads += 1;
          throw new Error("startup secret read");
        },
      },
    ) as NodeJS.ProcessEnv;
    registerGitHubIssueCreateActionAdapter(
      registry,
      { sql: {} } as never,
      environment,
      { warn() {}, info() {}, error() {}, debug() {} } as never,
    );
    expect(registry.capabilities()).toContain(githubIssueCreateCapability);
    expect(registry.admissionCoverage()).toContainEqual({
      capability: githubIssueCreateCapability,
      policyAdmission: githubIssueCreateAutonomyProfile,
    });
    expect(registry.retryAfterExpiredLeaseCapabilities()).not.toContain(
      githubIssueCreateCapability,
    );
    expect(registry.shutdownSafeCapabilities()).not.toContain(
      githubIssueCreateCapability,
    );
    expect(envReads).toBe(0);
  });

  it("refuses missing, foreign, or incomplete execution claims before receipt lookup", async () => {
    const f = fixture();
    for (const claim of [null, { leaseId, attempt: 0 }]) {
      await expect(
        f.adapter.execute(f.context({}, claim)),
      ).rejects.toMatchObject({
        retryable: false,
        outcomeUnknown: false,
      });
    }
    expect(f.events).toEqual([]);
    expect(f.calls).toEqual([]);
  });

  it("refuses foreign connection scope before dispatch", async () => {
    const f = fixture({ connectionOverride: { applicationId: randomUUID() } });
    await expect(f.adapter.execute(f.context())).rejects.toMatchObject({
      code: "write_connection_unauthorized",
      outcomeUnknown: false,
      retryable: false,
    });
    expect(f.calls).toEqual([]);
    expect(f.events).not.toContain("dispatch");
  });

  it.each(broadenedWriteConnectionCases)(
    "refuses the current write connection with $name before dispatch",
    async ({ override }) => {
      const f = fixture({ connectionOverride: override });
      await expect(f.adapter.execute(f.context())).rejects.toMatchObject({
        code: "write_connection_unauthorized",
        outcomeUnknown: false,
        retryable: false,
      });
      expect(f.calls).toEqual([]);
      expect(f.events).not.toContain("dispatch");
      expect(f.events).not.toContain("receipt");
      expect(f.logs).toContainEqual(
        expect.objectContaining({
          eventType: "github_issue.execution_refused",
          applicationId,
          companyId,
          actionId,
          errorCode: "write_connection_unauthorized",
        }),
      );
      expect(JSON.stringify(f.logs)).not.toContain(privateKeyPem);
    },
  );

  it("refuses missing current write credentials before dispatch", async () => {
    const f = fixture({ missingSecret: true });
    await expect(f.adapter.execute(f.context())).rejects.toMatchObject({
      code: "write_secret_unavailable",
      outcomeUnknown: false,
      retryable: false,
    });
    expect(f.calls).toEqual([]);
    expect(f.events).not.toContain("dispatch");
  });

  it("maps malformed and schema-invalid credential JSON to static safe refusals", async () => {
    const cases = [
      '{"privateKey":"PRIVATE_CREDENTIAL_CANARY"',
      JSON.stringify({
        appId: "INVALID_APP_ID_CANARY",
        privateKey: "PRIVATE_KEY_CANARY",
      }),
    ];
    for (const credentialJson of cases) {
      const f = fixture({ credentialJson });
      let failure: unknown;
      try {
        await f.adapter.execute(f.context());
      } catch (error) {
        failure = error;
      }
      expect(failure).toMatchObject({
        code: "write_secret_invalid",
        outcomeUnknown: false,
        retryable: false,
      });
      expect((failure as Error).message).toBe(
        "GitHub issue execution was refused",
      );
      expect((failure as Error & { cause?: unknown }).cause).toBeUndefined();
      expect(f.calls).toEqual([]);
      expect(f.events).not.toContain("dispatch");
      expect(f.events).not.toContain("receipt");
      const serializedDiagnostics = JSON.stringify({ failure, logs: f.logs });
      expect(serializedDiagnostics).not.toContain("PRIVATE_CREDENTIAL_CANARY");
      expect(serializedDiagnostics).not.toContain("INVALID_APP_ID_CANARY");
      expect(serializedDiagnostics).not.toContain("PRIVATE_KEY_CANARY");
      expect(serializedDiagnostics).not.toContain(privateKeyPem);
      expect(f.logs).toContainEqual(
        expect.objectContaining({
          eventType: "github_issue.execution_refused",
          errorCode: "write_secret_invalid",
          applicationId,
          companyId,
          actionId,
        }),
      );
    }
  });

  it("preserves the typed authorization failure code before dispatch", async () => {
    const f = fixture({ authFailureStatus: 401 });
    await expect(f.adapter.execute(f.context())).rejects.toMatchObject({
      code: "github_write_authorization_failed",
      outcomeUnknown: false,
      retryable: false,
    });
    expect(f.calls.some((call) => call.url.endsWith("/installation"))).toBe(
      true,
    );
    expect(
      f.calls.some(
        (call) => call.method === "POST" && call.url.endsWith("/issues"),
      ),
    ).toBe(false);
    expect(f.events).not.toContain("dispatch");
    expect(f.events).not.toContain("receipt");
  });

  it("never creates again when a historical receipt already exists", async () => {
    const f = fixture({ existingReceipt: historicalReceipt(effect) });
    await expect(f.adapter.execute(f.context())).rejects.toMatchObject({
      code: "existing_receipt",
      outcomeUnknown: true,
      retryable: false,
    });
    expect(f.events).toEqual(["receipt_lookup"]);
    expect(f.calls).toEqual([]);
  });

  it("maps a definitive transactional dispatch refusal without claiming a remote effect", async () => {
    const f = fixture({ failDispatch: new GitHubIssueDispatchStateError() });
    await expect(f.adapter.execute(f.context())).rejects.toMatchObject({
      code: "dispatch_not_authorized",
      outcomeUnknown: false,
      retryable: false,
    });
    expect(
      f.calls.some(
        (call) => call.method === "POST" && call.url.endsWith("/issues"),
      ),
    ).toBe(false);
    expect(f.events).not.toContain("receipt");
  });

  it("maps unknown SQL callback failures after entry to ambiguous and nonretryable", async () => {
    const f = fixture({ rejectDispatchWithUnknownError: true });
    await expect(f.adapter.execute(f.context())).rejects.toMatchObject({
      code: "dispatch_outcome_unknown",
      outcomeUnknown: true,
      retryable: false,
    });
    expect(
      f.calls.some(
        (call) => call.method === "POST" && call.url.endsWith("/issues"),
      ),
    ).toBe(false);
  });

  it("retains the returned effect if cancellation arrives while receipt storage completes", async () => {
    const controller = new AbortController();
    const f = fixture({ abortOnReceipt: controller });
    await expect(
      f.adapter.execute(f.context({ signal: controller.signal })),
    ).rejects.toMatchObject({
      code: "execution_aborted",
      outcomeUnknown: true,
      retryable: false,
    });
    expect(f.storedReceipt).toMatchObject({ effect });
    expect(f.events).not.toContain("issue_get");
    expect(
      f.calls.filter(
        (call) => call.method === "POST" && call.url.endsWith("/issues"),
      ),
    ).toHaveLength(1);
  });

  it("does not read back or report success when immutable receipt storage fails", async () => {
    const f = fixture({ failReceipt: true });
    await expect(f.adapter.execute(f.context())).rejects.toMatchObject({
      code: "effect_receipt_failed",
      outcomeUnknown: true,
      retryable: false,
    });
    expect(f.events).not.toContain("issue_get");
    expect(
      f.calls.filter(
        (call) => call.method === "POST" && call.url.endsWith("/issues"),
      ),
    ).toHaveLength(1);
  });

  it("reconciles a lost create response without retrying", async () => {
    const f = fixture({ failPost: true });
    await expect(f.adapter.execute(f.context())).rejects.toMatchObject({
      code: "github_write_network_error",
      outcomeUnknown: true,
      retryable: false,
    });
    expect(
      f.calls.filter(
        (call) => call.method === "POST" && call.url.endsWith("/issues"),
      ),
    ).toHaveLength(1);
    expect(f.events).not.toContain("receipt");
    expect(f.events).not.toContain("issue_get");
  });

  it("retains the receipt and reconciles when the current binding no longer authorizes readback", async () => {
    const f = fixture({ bindingOverride: { enabled: false } });
    await expect(f.adapter.execute(f.context())).rejects.toMatchObject({
      code: "readback_authorization_failed",
      outcomeUnknown: true,
      retryable: false,
    });
    expect(f.storedReceipt).toMatchObject({ effect });
    expect(f.events).toContain("receipt");
    expect(f.events).not.toContain("issue_get");
    expect(
      f.calls.filter(
        (call) => call.method === "POST" && call.url.endsWith("/issues"),
      ),
    ).toHaveLength(1);
  });

  it("reconciles readback content mismatches after preserving the receipt", async () => {
    const f = fixture({ mismatchReadback: true });
    await expect(f.adapter.execute(f.context())).rejects.toMatchObject({
      outcomeUnknown: true,
      retryable: false,
    });
    expect(f.storedReceipt).toMatchObject({ effect });
    expect(f.events).toContain("issue_get");
    expect(
      f.calls.filter(
        (call) => call.method === "POST" && call.url.endsWith("/issues"),
      ),
    ).toHaveLength(1);
  });

  it("returns sanitized failures with no dependency cause", async () => {
    const f = fixture({ failPost: true });
    let failure: unknown;
    try {
      await f.adapter.execute(f.context());
    } catch (error) {
      failure = error;
    }
    expectExecutionError(failure, true);
    expect((failure as Error & { cause?: unknown }).cause).toBeUndefined();
    expect((failure as Error).message).not.toContain(
      "provider transport detail",
    );
  });

  it("does not POST after an admission callback is released following cancellation", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const controller = new AbortController();
    const f = fixture({ holdDispatch: { promise: held, resolve: release } });
    const pending = f.adapter.execute(f.context({ signal: controller.signal }));
    while (!f.events.includes("dispatch"))
      await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    release();
    await expect(pending).rejects.toMatchObject({
      outcomeUnknown: true,
      retryable: false,
    });
    expect(
      f.calls.some(
        (call) => call.method === "POST" && call.url.endsWith("/issues"),
      ),
    ).toBe(false);
    expect(f.events).not.toContain("receipt");
  });

  it("uses captured action and claim values when caller objects mutate during receipt lookup", async () => {
    const mutableAction = structuredClone(action);
    const claim = { leaseId, attempt: 1 };
    const f = fixture({
      onReceiptLookup: () => {
        mutableAction.id = randomUUID();
        mutableAction.request = {};
        claim.leaseId = randomUUID();
        claim.attempt = 99;
      },
    });
    const result = await f.adapter.execute(
      f.context({ action: mutableAction, executionClaim: claim }),
    );
    expect(result.providerReference).toContain("/issues/42");
    expect(f.events).toContain("issue_get");
    expect(
      f.calls.filter(
        (call) => call.method === "POST" && call.url.endsWith("/issues"),
      ),
    ).toHaveLength(1);
  });

  it("fences with the prepared secret reference captured before authorization awaits", async () => {
    const f = fixture({ mutatePreparedSecretRefDuringAuthorization: true });
    await f.adapter.execute(f.context());
    expect(f.events).toContain("dispatch");
    expect(f.events).toContain("issue_get");
  });

  it("waits for the database receipt write before known-ID readback", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = fixture({ onReceipt: () => held });
    const pending = f.adapter.execute(f.context());
    while (!f.events.includes("receipt"))
      await new Promise((resolve) => setTimeout(resolve, 0));
    expect(f.events).not.toContain("issue_get");
    release();
    await pending;
    expect(f.events.indexOf("receipt")).toBeLessThan(
      f.events.indexOf("issue_get"),
    );
  });

  it("records provider rejection and invalid returned effects as ambiguous without retry", async () => {
    for (const options of [{ postStatus: 502 }, { invalidPost: true }]) {
      const f = fixture(options);
      await expect(f.adapter.execute(f.context())).rejects.toMatchObject({
        outcomeUnknown: true,
        retryable: false,
      });
      expect(
        f.calls.filter(
          (call) => call.method === "POST" && call.url.endsWith("/issues"),
        ),
      ).toHaveLength(1);
      expect(f.events).not.toContain("receipt");
      expect(f.events).not.toContain("issue_get");
    }
  });

  it("keeps the receipt and reconciles after readback write-connection rotation", async () => {
    const f = fixture({ readbackConnectionOverride: { enabled: false } });
    await expect(f.adapter.execute(f.context())).rejects.toMatchObject({
      code: "readback_authorization_failed",
      outcomeUnknown: true,
      retryable: false,
    });
    expect(f.storedReceipt).toMatchObject({ effect });
    expect(f.events).not.toContain("issue_get");
  });

  it.each(broadenedWriteConnectionCases)(
    "retains the receipt but refuses readback after $name",
    async ({ override }) => {
      const f = fixture({ readbackConnectionOverride: override });
      let failure: unknown;
      try {
        await f.adapter.execute(f.context());
      } catch (error) {
        failure = error;
      }
      expect(failure).toMatchObject({
        code: "readback_authorization_failed",
        outcomeUnknown: true,
        retryable: false,
        message: "GitHub issue outcome requires reconciliation",
      });
      expect((failure as Error & { cause?: unknown }).cause).toBeUndefined();
      expect(f.storedReceipt).toMatchObject({ effect });
      expect(f.events.filter((event) => event === "dispatch")).toHaveLength(1);
      expect(f.events.filter((event) => event === "receipt")).toHaveLength(1);
      expect(f.events).not.toContain("issue_get");
      expect(
        f.calls.filter((call) => call.url.endsWith("/access_tokens")),
      ).toHaveLength(1);
      expect(
        f.calls.filter(
          (call) => call.method === "POST" && call.url.endsWith("/issues"),
        ),
      ).toHaveLength(1);
      expect(f.calls.some((call) => call.url.endsWith("/issues/42"))).toBe(
        false,
      );
      expect(f.logs).toContainEqual(
        expect.objectContaining({
          eventType: "github_issue.reconciliation_required",
          applicationId,
          companyId,
          actionId,
          errorCode: "readback_authorization_failed",
        }),
      );
      const diagnostics = JSON.stringify({ error: failure, logs: f.logs });
      expect(diagnostics).not.toContain(privateKeyPem);
      expect(diagnostics).not.toContain("private provider transport detail");
    },
  );

  it("keeps the receipt and refuses readback when the current read connection is unauthorized", async () => {
    const f = fixture({
      readConnectionOverride: { companyId: randomUUID(), enabled: false },
    });
    await expect(f.adapter.execute(f.context())).rejects.toMatchObject({
      code: "readback_authorization_failed",
      outcomeUnknown: true,
      retryable: false,
    });
    expect(f.storedReceipt).toMatchObject({ effect });
    expect(
      f.calls.filter(
        (call) => call.method === "POST" && call.url.endsWith("/issues"),
      ),
    ).toHaveLength(1);
    expect(f.calls.some((call) => call.url.endsWith("/issues/42"))).toBe(false);
  });

  it("maps a fresh readback credential failure to unknown and preserves the receipt", async () => {
    const f = fixture({
      readbackConnectionOverride: { secretRef: "ROTATED_GITHUB_APP_SECRET" },
    });
    await expect(f.adapter.execute(f.context())).rejects.toMatchObject({
      code: "write_secret_unavailable",
      outcomeUnknown: true,
      retryable: false,
    });
    expect(f.storedReceipt).toMatchObject({ effect });
    expect(f.events).not.toContain("issue_get");
  });

  it("returns completed output when cancellation arrives after verified readback", async () => {
    const controller = new AbortController();
    const f = fixture({ abortOnReadbackVerified: controller });
    const result = await f.adapter.execute(
      f.context({ signal: controller.signal }),
    );
    expect(controller.signal.aborted).toBe(true);
    expect(result).toMatchObject({
      providerReference:
        "https://github.com/lantern-test/issue-intent/issues/42",
      response: { confirmedEffect: effect },
    });
    expect(f.storedReceipt).toMatchObject({ effect });
    expect(f.events).toContain("issue_get");
  });
});
