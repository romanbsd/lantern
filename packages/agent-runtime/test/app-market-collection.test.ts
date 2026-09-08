import type {
  Evidence,
  IntegrationConnection,
  JsonValue,
  Run,
} from "@lantern/company-model";
import {
  appMarketAccountIdentity,
  appMarketAdapterRevision,
  appMarketCollectionCapability,
  appMarketReadScope,
  type AppMarketResult,
  type Observation,
} from "@lantern/contracts";
import { canonicalSha256, type LifecycleSnapshot } from "@lantern/db";
import { describe, expect, it, vi } from "vitest";
import {
  createAppMarketCollectionHandler,
  type AppMarketEvidenceStore,
  type AppMarketLifecycleStore,
} from "../src/app-market-collection.js";
import { isNonRetryableAgentError } from "../src/execution-error.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = "55555555-5555-4555-8555-555555555555";
const input = {
  connectionId,
  idempotencyKey: "market-2026-09-08",
  country: "US",
  freshnessDays: 14,
  operation: { kind: "market_map", keyword: "mushroom growing" },
} as const;
const connection: IntegrationConnection = {
  id: connectionId,
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-08T10:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider: "app-market-mcp",
  displayName: "Apple public market",
  capabilities: [appMarketCollectionCapability],
  secretRef: null,
  grantedScopes: [appMarketReadScope],
  accountIdentity: appMarketAccountIdentity,
  manifestRevision: appMarketAdapterRevision,
  enabled: true,
  health: { status: "healthy", code: null, message: null, retryAt: null },
  lastCheckedAt: "2026-09-08T10:00:00Z",
  updatedAt: "2026-09-08T10:00:00Z",
};
const run: Run = {
  id: "22222222-2222-4222-8222-222222222222",
  companyId,
  applicationId,
  createdAt: "2026-09-08T10:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
  role: "aso-release-manager",
  capability: appMarketCollectionCapability,
  status: "running",
  input: input as JsonValue,
  output: null,
  error: null,
  attempt: 1,
  parentRunId: null,
  deadline: null,
  startedAt: "2026-09-08T10:00:00Z",
  completedAt: null,
};
const result: AppMarketResult = {
  provider: "app-market-mcp",
  adapterRevision: appMarketAdapterRevision,
  observedAt: "2026-09-08T10:01:00.000Z",
  country: "US",
  kind: "app_store_market_map",
  coverageLimit: 200,
  query: { kind: "market_map", keyword: "mushroom growing" },
  data: {
    resultCount: 73,
    topApps: [{ rank: 1, appId: "456", name: "Grow App" }],
  },
};

function snapshot(observations: Observation[]): LifecycleSnapshot {
  return { observations, opportunities: [], hypotheses: [], experiments: [] };
}
function harness(patch: Partial<IntegrationConnection> = {}) {
  const evidence: Evidence[] = [];
  const observations: Observation[] = [];
  const record = vi.fn<AppMarketEvidenceStore["record"]>(async (value) => {
    const old = evidence.find((item) => item.id === value.id);
    if (old) return old;
    evidence.push(value);
    return value;
  });
  const createObservation = vi.fn<AppMarketLifecycleStore["createObservation"]>(
    async (value) => {
      observations.push(value);
      return value;
    },
  );
  const collect = vi.fn(async () => result);
  return {
    evidence,
    observations,
    record,
    createObservation,
    collect,
    handler: createAppMarketCollectionHandler({
      connections: { get: async () => ({ ...connection, ...patch }) },
      evidence: { record },
      lifecycle: {
        snapshot: async () => snapshot(observations),
        createObservation,
      },
      collect,
      now: () => new Date("2026-09-08T10:02:00Z"),
    }),
  };
}
async function execute(
  handler: ReturnType<typeof createAppMarketCollectionHandler>,
) {
  const progress: JsonValue[] = [];
  const output = await handler({
    run,
    progress: async (value) => void progress.push(value),
    isCancellationRequested: async () => false,
  });
  return { output, progress };
}

describe("app-market collection capability", () => {
  it("records one immutable source claim and linked bounded observation", async () => {
    const state = harness();
    const { output, progress } = await execute(state.handler);
    expect(state.evidence).toHaveLength(1);
    expect(state.evidence[0]).toMatchObject({
      companyId,
      applicationId,
      source: "aso:app_market:app_store_market_map",
      confidence: 0.65,
      expiresAt: "2026-09-22T10:01:00.000Z",
      content: {
        epistemicStatus: "source_claim",
        untrusted: true,
        coverageLimit: 200,
        data: { resultCount: 73 },
      },
    });
    expect(state.evidence[0]?.contentSha256).toBe(
      canonicalSha256(state.evidence[0]?.content),
    );
    expect(state.observations[0]).toMatchObject({
      applicationId,
      evidenceIds: [state.evidence[0]?.id],
      statement: expect.stringContaining("bounded to 200"),
    });
    expect(output).toMatchObject({
      evidenceId: state.evidence[0]?.id,
      observationIds: [state.observations[0]?.id],
    });
    expect(progress).toHaveLength(2);
    await execute(state.handler);
    expect(state.evidence).toHaveLength(1);
    expect(state.observations).toHaveLength(1);
  });

  it.each([
    [
      "cross application",
      { applicationId: "99999999-9999-4999-8999-999999999999" },
    ],
    ["secret-bearing", { secretRef: "SHOULD_NOT_EXIST" }],
    ["wrong revision", { manifestRevision: "latest" }],
    ["missing scope", { grantedScopes: [] }],
    [
      "unhealthy",
      { health: { ...connection.health, status: "unchecked" as const } },
    ],
  ])("refuses %s connection before provider access", async (_name, patch) => {
    const state = harness(patch as Partial<IntegrationConnection>);
    await expect(execute(state.handler)).rejects.toSatisfy(
      isNonRetryableAgentError,
    );
    expect(state.collect).not.toHaveBeenCalled();
    expect(state.record).not.toHaveBeenCalled();
  });
});
