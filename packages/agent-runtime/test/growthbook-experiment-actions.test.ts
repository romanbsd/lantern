import type { Evidence } from "@lantern/company-model";
import { describe, expect, it } from "vitest";
import type { ExternalAction } from "@lantern/company-model";
import {
  EvidenceIdSchema,
  GrowthBookExperimentActionRequestSchema,
  GrowthBookFeatureExperimentSnapshotSchema,
  growthBookExperimentActionCapability,
  type GrowthBookExperimentMutation,
  type GrowthBookFeatureExperimentSnapshot,
} from "@lantern/contracts";
import { assignmentDigest, canonicalSha256 } from "@lantern/core";
import { createLogger } from "@lantern/observability";
import type { DatabaseClient } from "@lantern/db";
import type { Sql } from "postgres";
import {
  createGrowthBookExperimentActionAdapter,
  registerGrowthBookExperimentActionAdapter,
} from "../src/growthbook-experiment-actions.js";
import {
  ExternalActionAdapterRegistry,
  ExternalActionExecutionError,
} from "../src/external-action-runtime.js";

const applicationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const companyId = "99999999-9999-4999-8999-999999999999";

const variations = [
  { id: "var_control", key: "control", name: "Control", value: "off" },
  { id: "var_treatment", key: "treatment", name: "Treatment", value: "on" },
];

function phase(overrides: Record<string, unknown> = {}) {
  return {
    coverage: 0.2,
    dateEnded: null,
    dateStarted: "2026-09-01T00:00:00.000Z",
    hashAttribute: "id",
    hashVersion: 2 as const,
    name: "main",
    targetingCondition: '{"country":{"$eq":"US"}}',
    trafficSplit: [
      { variationId: "var_control", weight: 0.5 },
      { variationId: "var_treatment", weight: 0.5 },
    ],
    ...overrides,
  };
}

function snapshot(
  status: "absent" | "draft" | "running" | "stopped" = "running",
  overrides: Record<string, unknown> = {},
): GrowthBookFeatureExperimentSnapshot {
  const active = status === "absent" ? null : phase();
  const base = {
    activePhase: active,
    environmentEnabled: status === "running",
    featureValueType: "string" as const,
    historicalPhases: [],
    identity: {
      applicationId,
      assignmentConfigurationSha256: "0".repeat(64),
      environmentId: "production",
      experimentId: status === "absent" ? null : "exp_1",
      featureId: "checkout",
      integrationConnectionId: connectionId,
      projectId: "prj_1",
      providerRevision: status === "absent" ? 0 : 4,
    },
    observedAt: "2026-09-24T00:00:00.000Z",
    providerResponseDigest: "1".repeat(64),
    rollbackRevisions: [2, 3],
    status,
    variations,
    ...overrides,
  };
  base.identity.assignmentConfigurationSha256 = assignmentDigest({
    experimentId: base.identity.experimentId,
    featureId: base.identity.featureId,
    phase: base.activePhase,
    status: base.status,
    variations: base.variations,
  });
  return GrowthBookFeatureExperimentSnapshotSchema.parse(base);
}

function safety(current: GrowthBookFeatureExperimentSnapshot) {
  return {
    beforeSnapshotEvidenceId: EvidenceIdSchema.parse(
      "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    ),
    expectedAssignmentDigest: current.identity.assignmentConfigurationSha256,
    expectedProviderRevision: current.identity.providerRevision,
    guardrailMetrics: ["refund_rate"],
    hypothesis: "Treatment increases purchase rate",
    idempotencyKey: "idem-key-001-okay",
    killCriteria: "Stop if refund rate rises",
    measurementPlanId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    plannedEnd: "2026-10-01T00:00:00.000Z",
    plannedStart: "2026-09-24T00:00:00.000Z",
    primaryMetric: "purchase_rate",
    rationale: "Bounded canary",
    requestId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    rollbackCriteria: "Revert if guardrail trips",
    rollbackOwner: "operator-1",
  };
}

function actionFor(
  mutation: GrowthBookExperimentMutation,
  current: GrowthBookFeatureExperimentSnapshot,
  requestOverrides: Record<string, unknown> = {},
): ExternalAction {
  const request = GrowthBookExperimentActionRequestSchema.parse({
    applicationId,
    approvalDigest: "a".repeat(64),
    environmentId: "production",
    expectedAssignmentDigest: current.identity.assignmentConfigurationSha256,
    expectedProviderRevision: current.identity.providerRevision,
    experimentId: current.identity.experimentId,
    featureId: "checkout",
    idempotencyKey: "idem-key-001-okay",
    integrationConnectionId: connectionId,
    measurementPlanId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    mutation,
    operation: mutation.operation,
    previewDigest: "b".repeat(64),
    projectId: "prj_1",
    proposalId: "12121212-1212-4212-8212-121212121212",
    proposalRevision: 1,
    rollbackCriteria: "Revert if guardrail trips",
    rollbackOwner: "operator-1",
    ...requestOverrides,
  });
  return {
    applicationId,
    approvalId: "77777777-7777-4777-8777-777777777777",
    capability: growthBookExperimentActionCapability,
    causationId: "88888888-8888-4888-8888-888888888888",
    companyId,
    correlationId: null,
    createdAt: "2026-09-24T00:00:00.000Z",
    createdBy: { id: "operator-1", kind: "human" },
    id: "55555555-5555-4555-8555-555555555555",
    idempotencyKey: "idem-key-001-okay",
    provenance: [],
    providerReference: null,
    request,
    requestSha256: canonicalSha256(request),
    riskClass: 2,
    runId: null,
    schemaVersion: "1.0.0",
    status: "approved",
    traceId: "66666666-6666-4666-8666-666666666666",
    type: "external_action",
  };
}

function connection(
  capabilities = [
    "growthbook.experiments.read",
    "growthbook.experiments.write",
    "growthbook.features.read",
    "growthbook.features.write",
    "growthbook.features.rollback",
  ],
) {
  return {
    accountIdentity: "prj_1/production",
    capabilities,
    enabled: true,
    health: { status: "healthy" as const },
    id: connectionId,
    provider: "growthbook",
    secretRef: "GROWTHBOOK_WRITE_SECRET",
  };
}

function adapter(options?: {
  capabilities?: string[];
  fetchImplementation?: typeof fetch;
  loadApplication?: () => Promise<{
    status: string;
    externalActionsEnabled: boolean;
  } | null>;
  readSnapshot?: (
    ...args: never[]
  ) => Promise<GrowthBookFeatureExperimentSnapshot>;
}) {
  const recorded: Array<{
    method: string;
    url: string;
    body: string | undefined;
  }> = [];
  const evidence: unknown[] = [];
  const results: unknown[] = [];
  const createSteps: { providerResponseDigest: string | null }[] = [];
  const bindings: unknown[] = [];
  const execute = createGrowthBookExperimentActionAdapter({
    allowedHosts: ["api.growthbook.io"],
    connections: {
      get: async () => connection(options?.capabilities) as never,
    },
    evidence: {
      record: async (value: unknown) => {
        evidence.push(value);
        return value as Evidence;
      },
    },
    fetchImplementation:
      options?.fetchImplementation ??
      (async (url, init) => {
        const path = new URL(String(url)).pathname;
        recorded.push({
          body: typeof init?.body === "string" ? init.body : undefined,
          method: init?.method ?? "GET",
          url: String(url),
        });
        if (path.endsWith("/revisions/2")) {
          return new Response(
            JSON.stringify({
              revision: {
                defaultValue: "off",
                environmentsEnabled: { production: false },
                featureId: "checkout",
                rules: [],
                version: 2,
              },
            }),
            { status: 200 },
          );
        }
        if (path.endsWith("/revisions/5")) {
          return new Response(
            JSON.stringify({
              revision: {
                defaultValue: "off",
                environmentsEnabled: { production: false },
                featureId: "checkout",
                rules: [],
                version: 5,
              },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    loadApplication:
      options?.loadApplication ??
      (async () => ({ externalActionsEnabled: true, status: "active" })),
    loadSecret: () =>
      JSON.stringify({
        apiKey: "secret-key-value",
        baseUrl: "https://api.growthbook.io",
      }),
    logger: createLogger({ level: "silent", service: "test" }),
    readSnapshot: options?.readSnapshot as never,
    results: {
      insertResult: async (value: unknown) => {
        results.push(value);
      },
      recordCreateStep: async (value: {
        providerResponseDigest: string | null;
      }) => {
        createSteps.push(value);
      },
      insertBinding: async (value: unknown) => {
        bindings.push(value);
      },
    },
    timeoutMs: 15_000,
  });
  return { evidence, execute, recorded, results, createSteps, bindings };
}

describe("GrowthBook experiment action runtime", () => {
  it("does not replay an expired lease", () => {
    const registry = new ExternalActionAdapterRegistry();
    const sql = (async () => []) as unknown as Sql;
    registerGrowthBookExperimentActionAdapter(
      registry,
      { sql } as DatabaseClient,
      {},
      { allowedHosts: ["api.growthbook.io"], timeoutMs: 15_000 },
      createLogger({ level: "silent", service: "test" }),
    );
    expect(registry.capabilities()).toContain(
      growthBookExperimentActionCapability,
    );
    expect(registry.retryAfterExpiredLeaseCapabilities()).not.toContain(
      growthBookExperimentActionCapability,
    );
  });

  it("stops once, persists resulting evidence, and refuses a drifted revision before any write", async () => {
    const current = snapshot();
    const stopped = snapshot("stopped", { activePhase: null });
    const reads = [current, stopped];
    const { execute, recorded, evidence, results } = adapter({
      readSnapshot: async () => {
        const next = reads.shift();
        if (!next) throw new Error("unexpected read");
        return next;
      },
    });
    const mutation: GrowthBookExperimentMutation = {
      ...safety(current),
      operation: "stop_experiment",
      reason: "Guardrail tripped",
      results: "lost",
    };
    const completed = await execute.execute({
      action: actionFor(mutation, current),
      idempotencyKey: "idem-key-001-okay",
      signal: new AbortController().signal,
    });
    expect(recorded).toEqual([
      {
        body: JSON.stringify({
          reason: "Guardrail tripped",
          results: "lost",
        }),
        method: "POST",
        url: "https://api.growthbook.io/api/v1/experiments/exp_1/stop",
      },
    ]);
    expect(completed.response).toMatchObject({ status: "stopped" });
    expect(evidence).toHaveLength(1);
    const recordedEvidence = evidence[0] as {
      content: unknown;
      contentSha256: string;
    };
    expect(recordedEvidence.contentSha256).toBe(
      canonicalSha256(recordedEvidence.content),
    );
    expect(results).toHaveLength(1);

    const drifted = adapter({
      readSnapshot: async () =>
        snapshot("running", {
          identity: { ...current.identity, providerRevision: 9 },
        }),
    });
    await expect(
      drifted.execute.execute({
        action: actionFor(mutation, current),
        idempotencyKey: "idem-key-001-okay",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      code: "conflict",
      outcomeUnknown: false,
      retryable: false,
    });
    expect(drifted.recorded).toHaveLength(0);
  });

  it("posts one phase body for allocation and targeting, and one revert for rollback", async () => {
    const current = snapshot("draft");
    const cases: Array<{
      mutation: GrowthBookExperimentMutation;
      path: string;
      after: GrowthBookFeatureExperimentSnapshot;
    }> = [
      {
        after: snapshot("draft", {
          activePhase: phase({
            coverage: 0.5,
            dateStarted: "2026-09-24T00:00:00.000Z",
            name: "canary",
            trafficSplit: [
              { variationId: "var_control", weight: 0.25 },
              { variationId: "var_treatment", weight: 0.75 },
            ],
          }),
        }),
        mutation: {
          ...safety(current),
          coverage: 0.5,
          operation: "change_allocation",
          phaseChange: "update_current",
          phaseName: "canary",
          phaseStartedAt: "2026-09-24T00:00:00.000Z",
          trafficSplit: [
            { variationId: "var_control", weight: 0.25 },
            { variationId: "var_treatment", weight: 0.75 },
          ],
        },
        path: "/api/v1/experiments/exp_1",
      },
      {
        after: snapshot("running", {
          activePhase: phase({
            dateStarted: "2026-09-24T00:00:00.000Z",
            name: "next",
            targetingCondition: '{"country":{"$eq":"CA"}}',
          }),
          historicalPhases: [phase({ dateEnded: "2026-09-24T00:00:00.000Z" })],
        }),
        mutation: {
          ...safety(snapshot()),
          operation: "change_targeting",
          phaseChange: "add_phase",
          phaseName: "next",
          phaseStartedAt: "2026-09-24T00:00:00.000Z",
          targetingCondition: '{"country":{"$eq":"CA"}}',
        },
        path: "/api/v1/experiments/exp_1",
      },
      {
        after: snapshot("running", {
          identity: {
            ...snapshot().identity,
            providerRevision: 5,
          },
        }),
        mutation: {
          ...safety(snapshot()),
          comment: "Revert the canary",
          operation: "rollback_feature_revision",
          revision: 2,
        },
        path: "/api/v2/features/checkout/revert",
      },
    ];
    for (const item of cases) {
      const before =
        item.mutation.operation === "change_allocation" ? current : snapshot();
      const reads = [before, item.after];
      const { execute, recorded } = adapter({
        readSnapshot: async () => {
          const next = reads.shift();
          if (!next) throw new Error("unexpected read");
          return next;
        },
      });
      await execute.execute({
        action: actionFor(item.mutation, before),
        idempotencyKey: "idem-key-001-okay",
        signal: new AbortController().signal,
      });
      const posts = recorded.filter((call) => call.method === "POST");
      expect(posts).toHaveLength(1);
      expect(posts[0]?.url).toBe(`https://api.growthbook.io${item.path}`);
      const body = JSON.parse(posts[0]?.body ?? "{}") as Record<
        string,
        unknown
      >;
      expect(body).not.toHaveProperty("variations");
      if (item.mutation.operation === "rollback_feature_revision") {
        expect(body).toEqual({ comment: "Revert the canary", revision: 2 });
      } else {
        expect(Object.keys(body)).toEqual(["phases"]);
      }
    }
  });

  it("creates a standalone experiment and linked feature with durable step evidence", async () => {
    const absent = snapshot("absent");
    const created = snapshot("draft", {
      activePhase: phase({
        coverage: 0.1,
        dateStarted: "2026-09-24T00:00:00.000Z",
        name: "initial",
        targetingCondition: "{}",
      }),
      identity: {
        ...absent.identity,
        experimentId: "exp_created",
        providerRevision: 1,
      },
    });
    const calls: Array<{ method: string; path: string; body: unknown }> = [];
    const reads = [absent, created];
    const { execute, createSteps, bindings, results } = adapter({
      readSnapshot: async () => reads.shift()!,
      fetchImplementation: async (input, init) => {
        const path = new URL(String(input)).pathname;
        calls.push({
          method: String(init?.method),
          path,
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        if (path === "/api/v1/experiments" && init?.method === "POST") {
          return new Response(
            JSON.stringify({ experiment: { id: "exp_created" } }),
          );
        }
        if (path === "/api/v1/experiments/exp_created") {
          return new Response(
            JSON.stringify({
              experiment: {
                id: "exp_created",
                project: "prj_1",
                trackingKey: "checkout_canary",
                status: "draft",
                hashAttribute: "id",
                hashVersion: 2,
                variations: variations.map(({ id, key, name }) => ({
                  id,
                  key,
                  name,
                })),
                phases: [
                  {
                    name: "initial",
                    dateStarted: "2026-09-24T00:00:00.000Z",
                    coverage: 0.1,
                    targetingCondition: "{}",
                    trafficSplit: [
                      { variationId: "var_control", weight: 0.5 },
                      { variationId: "var_treatment", weight: 0.5 },
                    ],
                  },
                ],
              },
            }),
          );
        }
        return new Response(JSON.stringify({ feature: { id: "checkout" } }));
      },
    });
    const mutation: GrowthBookExperimentMutation = {
      ...safety(absent),
      coverage: 0.1,
      defaultValue: "off",
      hashAttribute: "id",
      hashVersion: 2,
      operation: "create_experiment",
      lanternExperimentId: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa" as never,
      targetingCondition: "{}",
      trackingKey: "checkout_canary",
      valueType: "string",
      variations,
    };
    await execute.execute({
      action: actionFor(mutation, absent, { experimentId: null }),
      idempotencyKey: "idem-key-001-okay",
      signal: new AbortController().signal,
    });
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /api/v1/experiments",
      "GET /api/v1/experiments/exp_created",
      "POST /api/v2/features",
    ]);
    expect(calls[2]?.body).toMatchObject({
      environments: { production: { enabled: false } },
      rules: [{ type: "experiment-ref", experimentId: "exp_created" }],
    });
    expect(createSteps).toMatchObject([
      { step: "experiment", eventType: "intent" },
      { step: "experiment", eventType: "response" },
      { step: "experiment", eventType: "confirmed" },
      { step: "feature", eventType: "intent" },
      { step: "feature", eventType: "response" },
      { step: "feature", eventType: "confirmed" },
    ]);
    expect(createSteps[1]?.providerResponseDigest).not.toBe(
      createSteps[2]?.providerResponseDigest,
    );
    expect(createSteps[4]?.providerResponseDigest).not.toBe(
      createSteps[5]?.providerResponseDigest,
    );
    expect(bindings).toMatchObject([
      {
        lanternExperimentId: mutation.lanternExperimentId,
        providerExperimentId: "exp_created",
        featureId: "checkout",
      },
    ]);
    expect(results).toHaveLength(1);
  });

  it("retains the confirmed experiment and feature intent when the second write is ambiguous", async () => {
    const absent = snapshot("absent");
    const calls: string[] = [];
    const fixture = adapter({
      readSnapshot: async () => absent,
      fetchImplementation: async (input, init) => {
        const path = new URL(String(input)).pathname;
        calls.push(`${String(init?.method)} ${path}`);
        if (path === "/api/v1/experiments" && init?.method === "POST") {
          return new Response(
            JSON.stringify({ experiment: { id: "exp_created" } }),
          );
        }
        if (path === "/api/v1/experiments/exp_created") {
          return new Response(
            JSON.stringify({
              experiment: {
                id: "exp_created",
                project: "prj_1",
                trackingKey: "checkout_canary",
                status: "draft",
                hashAttribute: "id",
                hashVersion: 2,
                variations: variations.map(({ id, key, name }) => ({
                  variationId: id,
                  key,
                  name,
                })),
                phases: [
                  {
                    name: "initial",
                    dateStarted: "2026-09-24T00:00:00.000Z",
                    coverage: 0.1,
                    targetingCondition: "{}",
                    trafficSplit: [
                      { variationId: "var_control", weight: 0.5 },
                      { variationId: "var_treatment", weight: 0.5 },
                    ],
                  },
                ],
              },
            }),
          );
        }
        throw new Error("feature create response lost");
      },
    });
    const mutation: GrowthBookExperimentMutation = {
      ...safety(absent),
      coverage: 0.1,
      defaultValue: "off",
      hashAttribute: "id",
      hashVersion: 2,
      lanternExperimentId: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa" as never,
      operation: "create_experiment",
      targetingCondition: "{}",
      trackingKey: "checkout_canary",
      valueType: "string",
      variations,
    };
    await expect(
      fixture.execute.execute({
        action: actionFor(mutation, absent),
        idempotencyKey: "idem-key-001-okay",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ outcomeUnknown: true, retryable: false });
    expect(calls).toEqual([
      "POST /api/v1/experiments",
      "GET /api/v1/experiments/exp_created",
      "POST /api/v2/features",
    ]);
    expect(fixture.createSteps).toMatchObject([
      { step: "experiment", eventType: "intent" },
      { step: "experiment", eventType: "response" },
      { step: "experiment", eventType: "confirmed" },
      { step: "feature", eventType: "intent" },
    ]);
    expect(fixture.bindings).toHaveLength(0);
    expect(fixture.results).toHaveLength(0);
  });

  it("does not retry a create after its first intent, even when the provider returns 429", async () => {
    const absent = snapshot("absent");
    let writes = 0;
    const fixture = adapter({
      readSnapshot: async () => absent,
      fetchImplementation: async () => {
        writes += 1;
        return new Response("rate limited", { status: 429 });
      },
    });
    const mutation: GrowthBookExperimentMutation = {
      ...safety(absent),
      coverage: 0.1,
      defaultValue: "off",
      hashAttribute: "id",
      hashVersion: 2,
      lanternExperimentId: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa" as never,
      operation: "create_experiment",
      targetingCondition: "{}",
      trackingKey: "checkout_canary",
      valueType: "string",
      variations,
    };
    await expect(
      fixture.execute.execute({
        action: actionFor(mutation, absent),
        idempotencyKey: "idem-key-001-okay",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ outcomeUnknown: true, retryable: false });
    expect(writes).toBe(1);
    expect(fixture.createSteps).toMatchObject([
      { step: "experiment", eventType: "intent" },
    ]);
    expect(fixture.bindings).toHaveLength(0);
  });

  it("accepts a feature-only rollback request without an experiment id", () => {
    const absent = snapshot("absent");
    expect(() =>
      actionFor(
        {
          ...safety(absent),
          comment: "Restore previous feature revision",
          operation: "rollback_feature_revision",
          revision: 2,
        },
        absent,
      ),
    ).not.toThrow();
  });

  it("treats a post-dispatch outage as unknown", async () => {
    const outage = adapter({
      fetchImplementation: async () => new Response("no", { status: 500 }),
      readSnapshot: async () => snapshot(),
    });
    await expect(
      outage.execute.execute({
        action: actionFor(
          {
            ...safety(snapshot()),
            operation: "stop_experiment",
            reason: "Guardrail tripped",
            results: "lost",
          },
          snapshot(),
        ),
        idempotencyKey: "idem-key-001-okay",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      outcomeUnknown: true,
      retryable: false,
    });
  });

  it("refuses a missing capability, a bad digest, and a readback mismatch", async () => {
    const current = snapshot();
    const mutation: GrowthBookExperimentMutation = {
      ...safety(current),
      operation: "stop_experiment",
      reason: "Guardrail tripped",
      results: "lost",
    };
    const denied = adapter({ capabilities: ["growthbook.experiments.read"] });
    await expect(
      denied.execute.execute({
        action: actionFor(mutation, current),
        idempotencyKey: "idem-key-001-okay",
        signal: new AbortController().signal,
      }),
    ).rejects.toBeInstanceOf(ExternalActionExecutionError);

    const broken = actionFor(mutation, current);
    broken.request = {};
    broken.requestSha256 = canonicalSha256({});
    const invalid = adapter();
    await expect(
      invalid.execute.execute({
        action: broken,
        idempotencyKey: "idem-key-001-okay",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "malformed" });

    const mismatched = adapter({
      readSnapshot: async () => current,
    });
    await expect(
      mismatched.execute.execute({
        action: actionFor(mutation, current),
        idempotencyKey: "idem-key-001-okay",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      code: "verification_failed",
      outcomeUnknown: true,
    });
  });

  it("keeps an action reconciling when readback shows the wrong rollback revision", async () => {
    const current = snapshot();
    const mutation: GrowthBookExperimentMutation = {
      ...safety(current),
      comment: "Revert the canary",
      operation: "rollback_feature_revision",
      revision: 2,
    };
    const reads = [
      current,
      snapshot("running", {
        identity: { ...current.identity, providerRevision: 3 },
      }),
    ];
    const fixture = adapter({ readSnapshot: async () => reads.shift()! });
    await expect(
      fixture.execute.execute({
        action: actionFor(mutation, current),
        idempotencyKey: "idem-key-001-okay",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      code: "verification_failed",
      outcomeUnknown: true,
    });
    expect(
      fixture.recorded.filter((call) => call.method === "POST"),
    ).toHaveLength(1);
    expect(fixture.results).toHaveLength(0);
  });

  it("treats a readback outage after a write as an uncertain outcome", async () => {
    const current = snapshot();
    const mutation: GrowthBookExperimentMutation = {
      ...safety(current),
      operation: "stop_experiment",
      reason: "Guardrail tripped",
      results: "lost",
    };
    let reads = 0;
    const fixture = adapter({
      readSnapshot: async () => {
        reads += 1;
        if (reads === 1) return current;
        throw new Error("readback unavailable");
      },
    });
    await expect(
      fixture.execute.execute({
        action: actionFor(mutation, current),
        idempotencyKey: "idem-key-001-okay",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      code: "verification_failed",
      outcomeUnknown: true,
      retryable: false,
    });
    expect(
      fixture.recorded.filter((call) => call.method === "POST"),
    ).toHaveLength(1);
    expect(fixture.results).toHaveLength(0);
  });

  it("refuses rollback success when the new revision has different rules", async () => {
    const current = snapshot();
    const mutation: GrowthBookExperimentMutation = {
      ...safety(current),
      comment: "Revert the canary",
      operation: "rollback_feature_revision",
      revision: 2,
    };
    const reads = [
      current,
      snapshot("running", {
        identity: { ...current.identity, providerRevision: 5 },
      }),
    ];
    const fixture = adapter({
      fetchImplementation: async (url) => {
        const path = new URL(String(url)).pathname;
        if (path.endsWith("/revisions/2")) {
          return new Response(
            JSON.stringify({
              revision: {
                defaultValue: "off",
                environmentsEnabled: { production: false },
                featureId: "checkout",
                rules: [{ type: "force", value: "off" }],
                version: 2,
              },
            }),
          );
        }
        if (path.endsWith("/revisions/5")) {
          return new Response(
            JSON.stringify({
              revision: {
                defaultValue: "off",
                environmentsEnabled: { production: false },
                featureId: "checkout",
                rules: [{ type: "force", value: "on" }],
                version: 5,
              },
            }),
          );
        }
        return new Response("{}");
      },
      readSnapshot: async () => reads.shift()!,
    });
    await expect(
      fixture.execute.execute({
        action: actionFor(mutation, current),
        idempotencyKey: "idem-key-001-okay",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      code: "verification_failed",
      outcomeUnknown: true,
    });
    expect(fixture.results).toHaveLength(0);
  });
});
