import type { Sql } from "postgres";
import { describe, expect, it, vi } from "vitest";
import type { IntegrationConnection, Run } from "@lantern/company-model";
import {
  githubProvider,
  githubRepositoryReadScope,
  repositoryCiEvidenceCollectionCapability,
} from "@lantern/contracts";
import {
  ApplicationNotFoundError,
  IntegrationConnectionNotFoundError,
  IntegrationConnectionStateError,
  RepositoryBindingConflictError,
  RepositoryBindingNotFoundError,
  type ApplicationStore,
  type IntegrationConnectionStore,
  type RepositoryBinding,
  type RepositoryCiEvidenceStore,
} from "@lantern/db";
import { CollectionQueueService } from "../src/collection-queue-service.js";
import type { RunControl } from "../src/routes/runs.js";
import { OperatorCommandService } from "../src/operator-command-service.js";
import {
  RepositoryBindingCommandService,
  repositoryBindingConnectionRejection,
} from "../src/repository-binding-command-service.js";
import { testOperatorServices } from "./helpers/command-services.js";

const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "11111111-1111-4111-8111-111111111111";
const otherApplicationId = "22222222-2222-4222-8222-222222222222";
const connectionId = "33333333-3333-4333-8333-333333333333";
const bindingId = "44444444-4444-4444-8444-444444444444";
const requestId = "55555555-5555-4555-8555-555555555555";
const repositoryIdentity = "github://installations/7/repositories/1001";
const secretRef = "LANTERN_GITHUB_INSTALLATION_TOKEN";

const connection: IntegrationConnection = {
  id: connectionId,
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-20T00:00:00.000Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider: githubProvider,
  displayName: "Spore GitHub",
  capabilities: [repositoryCiEvidenceCollectionCapability],
  secretRef,
  grantedScopes: [githubRepositoryReadScope],
  accountIdentity: repositoryIdentity,
  manifestRevision: "github@1.0.0",
  enabled: true,
  health: { status: "healthy", code: null, message: null, retryAt: null },
  lastCheckedAt: "2026-09-20T00:00:00.000Z",
  updatedAt: "2026-09-20T00:00:00.000Z",
};

const binding: RepositoryBinding = {
  id: bindingId,
  companyId,
  applicationId,
  provider: githubProvider,
  connectionId,
  repositoryIdentity,
  repositoryId: "1001",
  owner: "spore",
  name: "app",
  allowedBaseBranches: ["main"],
  allowedWorkflows: [],
  issueProject: null,
  capabilities: [repositoryCiEvidenceCollectionCapability],
  enabled: true,
  version: 1,
  createdBy: "payload-user:1",
  updatedBy: "payload-user:1",
  createdAt: "2026-09-20T00:00:00.000Z",
  updatedAt: "2026-09-20T00:00:00.000Z",
};

const createInput = {
  requestId,
  connectionId,
  repositoryIdentity,
  owner: "spore",
  name: "app",
  allowedBaseBranches: ["release", "main"],
  allowedWorkflows: [],
};

function harness(
  options: {
    connection?: IntegrationConnection | null;
    binding?: RepositoryBinding | null;
    replayed?: boolean;
  } = {},
) {
  const current = options.binding === undefined ? binding : options.binding;
  const result = {
    binding: current ?? binding,
    replayed: options.replayed ?? false,
  };
  // Mirrors the store ledger: a replay skips the policy gate; a new request
  // runs it and only then writes.
  const writes: unknown[] = [];
  const mutate = async (
    input: unknown,
    precondition?: (transaction: Sql) => Promise<void>,
  ) => {
    if (result.replayed) return result;
    await precondition?.({} as Sql);
    writes.push(input);
    return result;
  };
  const store = {
    createBinding: vi.fn(mutate),
    updateBindingPolicy: vi.fn(mutate),
    setBindingEnabled: vi.fn(mutate),
    getBinding: vi.fn(async (scope: string) =>
      scope === applicationId ? current : null,
    ),
  };
  const connections = {
    get: vi.fn(async (scope: string) =>
      scope === applicationId
        ? options.connection === undefined
          ? connection
          : options.connection
        : null,
    ),
  };
  const applications = {
    companyId: vi.fn(async (scope: string) =>
      scope === applicationId ? companyId : null,
    ),
    list: vi.fn(async () => []),
  };
  const audit = vi.fn(async () => undefined);
  const service = new RepositoryBindingCommandService(
    applications,
    () => connections,
    store,
    audit,
  );
  return { service, store, writes, connections, applications, audit };
}

describe("repositoryBindingConnectionRejection", () => {
  it("accepts only an exact, enabled, credentialed, read-granted GitHub connection", () => {
    expect(
      repositoryBindingConnectionRejection(
        connection,
        applicationId,
        repositoryIdentity,
      ),
    ).toBeNull();
    const cases: [Partial<IntegrationConnection>, string, RegExp][] = [
      [{ applicationId: otherApplicationId }, repositoryIdentity, /belong/],
      [
        { scope: "portfolio", applicationId: null },
        repositoryIdentity,
        /belong/,
      ],
      [{ provider: "gitlab" }, repositoryIdentity, /GitHub connection/],
      [{ enabled: false }, repositoryIdentity, /disabled/],
      [{}, "github://installations/8/repositories/1001", /identity/],
      [{ capabilities: [] }, repositoryIdentity, /evidence collection/],
      [{ grantedScopes: ["repo:write"] }, repositoryIdentity, /read scope/],
      [{ secretRef: null }, repositoryIdentity, /secret reference/],
    ];
    for (const [overrides, identity, reason] of cases)
      expect(
        repositoryBindingConnectionRejection(
          { ...connection, ...overrides } as IntegrationConnection,
          applicationId,
          identity,
        ),
      ).toMatch(reason);
  });
});

describe("RepositoryBindingCommandService", () => {
  it("creates from the connection's pinned identity and audits without secrets", async () => {
    const { service, store, audit } = harness();
    await expect(
      service.createBinding(applicationId, createInput, "payload-user:1"),
    ).resolves.toEqual({ binding, replayed: false });

    expect(store.createBinding).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        companyId,
        requestId,
        actorId: "payload-user:1",
        provider: githubProvider,
        connectionId,
        repositoryIdentity,
        repositoryId: "1001",
        allowedBaseBranches: ["main", "release"],
        capabilities: [repositoryCiEvidenceCollectionCapability],
        requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
      expect.any(Function),
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "repository_ci.binding.created",
        applicationId,
        metadata: expect.objectContaining({
          bindingId,
          repositoryIdentity,
          requestId,
          replayed: false,
        }),
      }),
    );
    expect(JSON.stringify(audit.mock.calls)).not.toContain(secretRef);
  });

  it("digests normalized content so only a true content change alters the request", async () => {
    const { service, store } = harness();
    await service.createBinding(applicationId, createInput, "payload-user:1");
    await service.createBinding(
      applicationId,
      { ...createInput, allowedBaseBranches: ["main", "release"] },
      "payload-user:1",
    );
    await service.createBinding(
      applicationId,
      { ...createInput, name: "renamed" },
      "payload-user:1",
    );
    const digests = store.createBinding.mock.calls.map(
      ([input]) => (input as { requestSha256: string }).requestSha256,
    );
    expect(digests[0]).toBe(digests[1]);
    expect(digests[2]).not.toBe(digests[0]);
  });

  it("audits a replay as a replay", async () => {
    const { service, audit } = harness({ replayed: true });
    await service.createBinding(applicationId, createInput, "payload-user:1");
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Repository binding mutation replayed",
        metadata: expect.objectContaining({ replayed: true }),
      }),
    );
  });

  it("refuses unknown applications, foreign connections, and ineligible connections before writing", async () => {
    const missingApp = harness();
    await expect(
      missingApp.service.createBinding(
        otherApplicationId,
        createInput,
        "payload-user:1",
      ),
    ).rejects.toBeInstanceOf(ApplicationNotFoundError);

    const foreign = harness({ connection: null });
    await expect(
      foreign.service.createBinding(
        applicationId,
        createInput,
        "payload-user:1",
      ),
    ).rejects.toBeInstanceOf(IntegrationConnectionNotFoundError);

    const mismatched = harness();
    await expect(
      mismatched.service.createBinding(
        applicationId,
        {
          ...createInput,
          repositoryIdentity: "github://installations/7/repositories/2002",
        },
        "payload-user:1",
      ),
    ).rejects.toBeInstanceOf(IntegrationConnectionStateError);

    const uncredentialed = harness({
      connection: { ...connection, secretRef: null },
    });
    await expect(
      uncredentialed.service.createBinding(
        applicationId,
        createInput,
        "payload-user:1",
      ),
    ).rejects.toBeInstanceOf(IntegrationConnectionStateError);

    for (const { writes, audit } of [
      missingApp,
      foreign,
      mismatched,
      uncredentialed,
    ]) {
      expect(writes).toEqual([]);
      expect(audit).not.toHaveBeenCalled();
    }
  });

  it("rejects owner/name-only or secret-bearing create requests", async () => {
    const { service, store } = harness();
    await expect(
      service.createBinding(
        applicationId,
        { ...createInput, repositoryIdentity: undefined } as never,
        "payload-user:1",
      ),
    ).rejects.toThrow();
    await expect(
      service.createBinding(
        applicationId,
        { ...createInput, secretRef } as typeof createInput,
        "payload-user:1",
      ),
    ).rejects.toThrow();
    expect(store.createBinding).not.toHaveBeenCalled();
  });

  it("updates policy with the expected version and never forwards identity", async () => {
    const { service, store, audit } = harness();
    await service.updateBinding(
      applicationId,
      bindingId,
      {
        requestId,
        expectedVersion: 4,
        owner: "spore",
        name: "app",
        allowedBaseBranches: ["main"],
        allowedWorkflows: ["ci", "build"],
        issueProject: null,
      },
      "payload-user:1",
    );
    const [input] = store.updateBindingPolicy.mock.calls[0] as unknown as [
      Record<string, unknown>,
    ];
    expect(input).toMatchObject({
      applicationId,
      bindingId,
      expectedVersion: 4,
      policy: {
        allowedWorkflows: ["build", "ci"],
        issueProject: null,
      },
    });
    expect(input).not.toHaveProperty("connectionId");
    expect(input).not.toHaveProperty("repositoryIdentity");
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "repository_ci.binding.updated" }),
    );
  });

  it("replays a recorded create or enable even after the connection lost eligibility", async () => {
    const replay = harness({
      connection: { ...connection, enabled: false },
      replayed: true,
    });
    await expect(
      replay.service.createBinding(
        applicationId,
        createInput,
        "payload-user:1",
      ),
    ).resolves.toEqual({ binding, replayed: true });
    await expect(
      replay.service.setBindingEnabled(
        applicationId,
        bindingId,
        { requestId, expectedVersion: 1, enabled: true },
        "payload-user:1",
      ),
    ).resolves.toEqual({ binding, replayed: true });
    expect(replay.writes).toEqual([]);
    expect(replay.audit).toHaveBeenCalledTimes(2);
  });

  it("re-checks the connection only when enabling", async () => {
    const revoked = harness({ connection: { ...connection, enabled: false } });
    await expect(
      revoked.service.setBindingEnabled(
        applicationId,
        bindingId,
        { requestId, expectedVersion: 1, enabled: true },
        "payload-user:1",
      ),
    ).rejects.toBeInstanceOf(IntegrationConnectionStateError);
    expect(revoked.writes).toEqual([]);

    await revoked.service.setBindingEnabled(
      applicationId,
      bindingId,
      { requestId, expectedVersion: 1, enabled: false },
      "payload-user:1",
    );
    expect(revoked.store.setBindingEnabled).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false, expectedVersion: 1 }),
      undefined,
    );
    expect(revoked.audit).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "repository_ci.binding.disabled" }),
    );
  });
});

describe("repository CI collection queue", () => {
  function queue(
    current: RepositoryBinding | null,
    liveConnection = connection,
  ) {
    const run = { id: "66666666-6666-4666-8666-666666666666" } as Run;
    const create = vi.fn(async () => run);
    const runControl = { create } as unknown as RunControl;
    const audit = vi.fn(async () => undefined);
    const bindings = {
      getBinding: vi.fn(async (scope: string) =>
        scope === applicationId ? current : null,
      ),
    } as unknown as Pick<RepositoryCiEvidenceStore, "getBinding">;
    const service = new CollectionQueueService(
      { list: async () => [] } as unknown as ApplicationStore,
      {
        get: vi.fn(async (scope: string) =>
          scope === applicationId ? liveConnection : null,
        ),
      } as unknown as IntegrationConnectionStore,
      runControl,
      audit,
      bindings,
    );
    return { service, create, audit, run };
  }

  it("queues the normal run with the authoritative binding identity and bounds", async () => {
    const { service, create, audit, run } = queue(binding);
    await expect(
      service.queueRepositoryCiCollection(
        applicationId,
        bindingId,
        { requestId, itemLimit: 50 },
        "payload-user:1",
      ),
    ).resolves.toBe(run);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        companyId,
        role: "researcher",
        capability: repositoryCiEvidenceCollectionCapability,
        idempotencyKey: `repository-ci:${applicationId}:${requestId}`,
        input: {
          provider: githubProvider,
          bindingId,
          expectedRepositoryIdentity: repositoryIdentity,
          pageSize: 50,
          pageLimit: 5,
          itemLimit: 50,
          freshnessHours: 24,
        },
      }),
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "repository_ci.collection.queued",
        runId: run.id,
      }),
    );
    expect(JSON.stringify(audit.mock.calls)).not.toContain(secretRef);
  });

  it("refuses disabled, missing, foreign, and drifted bindings without queueing", async () => {
    const disabled = queue({ ...binding, enabled: false });
    await expect(
      disabled.service.queueRepositoryCiCollection(
        applicationId,
        bindingId,
        { requestId },
        "payload-user:1",
      ),
    ).rejects.toBeInstanceOf(RepositoryBindingConflictError);

    const foreign = queue(binding);
    await expect(
      foreign.service.queueRepositoryCiCollection(
        otherApplicationId,
        bindingId,
        { requestId },
        "payload-user:1",
      ),
    ).rejects.toBeInstanceOf(RepositoryBindingNotFoundError);

    const drifted = queue(binding, {
      ...connection,
      accountIdentity: "github://installations/7/repositories/2002",
    });
    await expect(
      drifted.service.queueRepositoryCiCollection(
        applicationId,
        bindingId,
        { requestId },
        "payload-user:1",
      ),
    ).rejects.toBeInstanceOf(IntegrationConnectionStateError);

    for (const { create, audit } of [disabled, foreign, drifted]) {
      expect(create).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
    }
  });
});

describe("operator relay", () => {
  it("routes every repository binding command to its authoritative service", async () => {
    const updateBinding = vi.fn(async () => "updated");
    const queueRepositoryCiCollection = vi.fn(async () => "queued");
    const repositoryBindings = {
      createBinding: vi.fn(async () => "created"),
      updateBinding,
      setBindingEnabled: vi.fn(async () => "toggled"),
    } as unknown as RepositoryBindingCommandService;
    const collectionQueues = {
      queueRepositoryCiCollection,
    } as unknown as CollectionQueueService;
    const operator = new OperatorCommandService(
      testOperatorServices({ repositoryBindings, collectionQueues }),
    );
    const policy = {
      requestId,
      expectedVersion: 2,
      owner: "spore",
      name: "app",
      allowedBaseBranches: ["main"],
      allowedWorkflows: [],
      issueProject: null,
    };

    await expect(
      operator.execute(
        {
          type: "repository_ci.binding.create",
          applicationId,
          input: createInput,
        } as never,
        "payload-user:1",
      ),
    ).resolves.toBe("created");
    await expect(
      operator.execute(
        {
          type: "repository_ci.binding.update",
          applicationId,
          bindingId,
          input: policy,
        } as never,
        "payload-user:1",
      ),
    ).resolves.toBe("updated");
    await expect(
      operator.execute(
        {
          type: "repository_ci.binding.enabled",
          applicationId,
          bindingId,
          input: { requestId, expectedVersion: 2, enabled: false },
        } as never,
        "payload-user:1",
      ),
    ).resolves.toBe("toggled");
    await expect(
      operator.execute(
        {
          type: "repository_ci.collection.queue",
          applicationId,
          bindingId,
          input: { requestId },
        } as never,
        "payload-user:1",
      ),
    ).resolves.toBe("queued");

    expect(updateBinding).toHaveBeenCalledWith(
      applicationId,
      bindingId,
      expect.objectContaining({ expectedVersion: 2 }),
      "payload-user:1",
    );
    expect(queueRepositoryCiCollection).toHaveBeenCalledWith(
      applicationId,
      bindingId,
      expect.objectContaining({ requestId, pageSize: 50 }),
      "payload-user:1",
    );
  });

  it("fails closed when the binding service is not wired", async () => {
    const operator = new OperatorCommandService(testOperatorServices());
    await expect(
      operator.execute(
        {
          type: "repository_ci.binding.create",
          applicationId,
          input: createInput,
        } as never,
        "payload-user:1",
      ),
    ).rejects.toThrow("Repository binding service is unavailable");
  });
});
