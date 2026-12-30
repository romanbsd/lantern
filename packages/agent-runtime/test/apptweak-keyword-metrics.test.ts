import type {
  Evidence,
  IntegrationConnection,
  JsonValue,
  Run,
} from "@lantern/company-model";
import { AppTweakError } from "@lantern/adapters";
import {
  appTweakKeywordMetricsCapability,
  appTweakKeywordMetricsReadScope,
  appTweakProvider,
  type Observation,
  type AppTweakCreditCall,
} from "@lantern/contracts";
import { canonicalSha256, type LifecycleSnapshot } from "@lantern/db";
import { describe, expect, it, vi } from "vitest";

import {
  createAppTweakKeywordMetricsHandler,
  type AppTweakKeywordMetricsEvidenceStore,
  type AppTweakKeywordMetricsLifecycleStore,
} from "../src/apptweak-keyword-metrics.js";
import { isNonRetryableAgentError } from "../src/execution-error.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = "55555555-5555-4555-8555-555555555555";
const input = {
  connectionId,
  idempotencyKey: "keywords-2026-09-08",
  accountIdentity: "accounts/lantern",
  keywords: ["microdosing", "mushroom growing"],
  country: "us",
  language: "en",
  device: "iphone",
  maxCreditCost: 100,
  freshnessDays: 14,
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
  provider: appTweakProvider,
  displayName: "Lantern AppTweak",
  capabilities: [appTweakKeywordMetricsCapability],
  secretRef: "LANTERN_APPTWEAK_API_KEY",
  grantedScopes: [appTweakKeywordMetricsReadScope],
  accountIdentity: input.accountIdentity,
  manifestRevision: "apptweak-keyword-metrics-v1",
  enabled: true,
  health: { status: "healthy", code: null, message: null, retryAt: null },
  lastCheckedAt: "2026-09-08T10:00:00Z",
  updatedAt: "2026-09-08T10:00:00Z",
};
const run: Run = {
  type: "run",
  schemaVersion: "1.0.0",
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
  capability: appTweakKeywordMetricsCapability,
  status: "running",
  input: input as JsonValue,
  output: null,
  error: null,
  parentRunId: null,
  startedAt: "2026-09-08T10:00:00Z",
  completedAt: null,
};

function emptySnapshot(observations: Observation[]): LifecycleSnapshot {
  return { observations, opportunities: [], hypotheses: [], experiments: [] };
}

function harness(connectionPatch: Partial<IntegrationConnection> = {}) {
  const evidence: Evidence[] = [];
  const observations: Observation[] = [];
  const record = vi.fn<AppTweakKeywordMetricsEvidenceStore["record"]>(
    async (value) => {
      const existing = evidence.find((item) => item.id === value.id);
      if (existing) return existing;
      evidence.push(value);
      return value;
    },
  );
  const createObservation = vi.fn<
    AppTweakKeywordMetricsLifecycleStore["createObservation"]
  >(async (value) => {
    observations.push(value);
    return value;
  });
  const collect = vi.fn(async () => ({
    provider: "apptweak" as const,
    observedAt: "2026-09-08T10:01:00.000Z",
    country: "us",
    language: "en",
    device: "iphone" as const,
    metrics: [
      {
        keyword: "microdosing",
        volume: { value: 42, date: "2026-09-08" },
        searchPopularity: { value: 37, date: "2026-09-08" },
        difficulty: { value: 61, date: "2026-09-08" },
        results: { value: 1540, date: "2026-09-08" },
      },
      {
        keyword: "mushroom growing",
        volume: { value: null, date: "2026-09-08" },
        searchPopularity: null,
        difficulty: { value: 28, date: "2026-09-08" },
        results: null,
      },
    ],
    creditsCharged: 61,
    maximumCredits: 81,
  }));
  const handler = createAppTweakKeywordMetricsHandler({
    timeoutMs: 30_000,
    credits: {
      admit: async () => ({
        replayed: false,
        call: {
          companyId,
          reservedCredits: "100",
          outcome: null,
        } as AppTweakCreditCall,
      }),
      recordOutcome: async (_app, _run, outcome) =>
        ({ outcome }) as AppTweakCreditCall,
      settle: async () => undefined,
    },
    connections: {
      get: async () => ({ ...connection, ...connectionPatch }),
    },
    evidence: { record },
    lifecycle: {
      snapshot: async () => emptySnapshot(observations),
      createObservation,
    },
    collect,
    now: () => new Date("2026-09-08T10:02:00.000Z"),
  });
  return {
    handler,
    evidence,
    observations,
    record,
    createObservation,
    collect,
  };
}

async function execute(
  handler: ReturnType<typeof createAppTweakKeywordMetricsHandler>,
) {
  const progress: unknown[] = [];
  const output = await handler({
    run,
    progress: async (value) => void progress.push(value),
    isCancellationRequested: async () => false,
  });
  return { output, progress };
}

describe("AppTweak keyword metrics capability", () => {
  it("records one structured source claim and evidence-linked observations", async () => {
    const state = harness();
    const { output, progress } = await execute(state.handler);

    expect(state.evidence).toHaveLength(1);
    expect(state.evidence[0]).toMatchObject({
      companyId,
      applicationId,
      source: "aso:apptweak:keyword_metrics",
      confidence: 0.7,
      causationId: run.id,
      expiresAt: "2026-09-22T10:01:00.000Z",
      content: {
        kind: "aso_keyword_metrics",
        epistemicStatus: "source_claim",
        untrusted: true,
        creditsCharged: 61,
        maximumCredits: 81,
      },
    });
    expect(state.evidence[0]?.contentSha256).toBe(
      canonicalSha256(state.evidence[0]?.content),
    );
    expect(state.observations).toHaveLength(2);
    expect(state.observations[0]).toMatchObject({
      applicationId,
      evidenceIds: [state.evidence[0]?.id],
      statement: expect.stringContaining("volume 42"),
    });
    expect(state.observations[1]?.statement).toContain("volume no_data");
    expect(output).toMatchObject({
      evidenceId: state.evidence[0]?.id,
      observationIds: state.observations.map((item) => item.id),
      creditsCharged: 61,
      maximumCredits: 81,
    });
    expect(progress).toHaveLength(2);
  });

  it("recovers idempotently after evidence was already recorded", async () => {
    const state = harness();
    await execute(state.handler);
    await execute(state.handler);
    expect(state.evidence).toHaveLength(1);
    expect(state.observations).toHaveLength(2);
    expect(state.record).toHaveBeenCalledTimes(2);
    expect(state.createObservation).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["wrong provider", { provider: "other" }],
    ["portfolio scope", { scope: "portfolio" }],
    [
      "cross application",
      { applicationId: "99999999-9999-4999-8999-999999999999" },
    ],
    ["cross company", { companyId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }],
    ["disabled", { enabled: false }],
    ["unhealthy", { health: { ...connection.health, status: "unchecked" } }],
    ["missing capability", { capabilities: [] }],
    ["missing scope", { grantedScopes: [] }],
    ["wrong account", { accountIdentity: "accounts/other" }],
  ])("refuses %s before provider access", async (_name, patch) => {
    const state = harness(patch as Partial<IntegrationConnection>);
    await expect(execute(state.handler)).rejects.toSatisfy(
      isNonRetryableAgentError,
    );
    expect(state.collect).not.toHaveBeenCalled();
    expect(state.record).not.toHaveBeenCalled();
  });

  it.each([
    [false, true],
    [true, true],
  ])(
    "never retries a dispatched billed failure (provider retryable=%s)",
    async (retryable, permanent) => {
      const state = harness();
      const providerError = new AppTweakError(
        "provider failure",
        "provider",
        retryable,
        true,
      );
      state.collect.mockRejectedValueOnce(providerError);
      const error = await execute(state.handler).catch(
        (caught: unknown) => caught,
      );
      expect(isNonRetryableAgentError(error)).toBe(permanent);
      expect(error).toHaveProperty("cause", providerError);
      expect(state.record).not.toHaveBeenCalled();
    },
  );
  it("classifies a malformed normalized result without losing its validation cause", async () => {
    const state = harness();
    const valid = await state.collect();
    state.collect.mockClear();
    state.collect.mockResolvedValueOnce({ ...valid, country: "invalid" });
    const error: unknown = await execute(state.handler).catch(
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({
      message: "apptweak.invalid_response",
      cause: { name: "ZodError" },
    });
    expect(state.record).not.toHaveBeenCalled();
    expect(state.collect).toHaveBeenCalledTimes(1);
  });
});
