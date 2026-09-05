import { describe, expect, it, vi } from "vitest";
import type { Evidence, JsonValue, Run } from "@lantern/company-model";
import type { Observation } from "@lantern/contracts";
import { canonicalSha256, type LifecycleSnapshot } from "@lantern/db";
import {
  createMarketClaimHandler,
  type MarketClaimEvidenceStore,
  type MarketClaimLifecycleStore,
} from "../src/market-claim.js";
import { isNonRetryableAgentError } from "../src/execution-error.js";

const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "11111111-1111-4111-8111-111111111111";
const marketClaimInput = {
  competitorName: "Cap Club",
  productName: "Daily Dose",
  claim: "The source says users can track daily microdoses.",
  sourceUrl: "https://competitor.example/features",
  sourceTitle: "Features",
  observedAt: "2026-09-05T08:00:00.000Z",
  sourcePublishedAt: "2026-09-04T08:00:00.000Z",
  confidence: 0.7,
  freshnessDays: 30,
} satisfies JsonValue;
const run: Run = {
  id: "22222222-2222-4222-8222-222222222222",
  type: "run",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-05T08:00:00.000Z",
  createdBy: { kind: "human", id: "operator-1" },
  traceId: "33333333-3333-4333-8333-333333333333",
  causationId: null,
  correlationId: null,
  provenance: [],
  role: "customer-researcher",
  capability: "evidence.record.market_claim",
  status: "queued",
  input: marketClaimInput,
  parentRunId: null,
  startedAt: null,
  completedAt: null,
  output: null,
  error: null,
};

function emptySnapshot(observations: Observation[] = []): LifecycleSnapshot {
  return { observations, opportunities: [], hypotheses: [], experiments: [] };
}

function harness(options: { failObservationOnce?: boolean } = {}) {
  const evidence: Evidence[] = [];
  const observations: Observation[] = [];
  let failObservation = options.failObservationOnce ?? false;
  const recordEvidence = vi.fn<MarketClaimEvidenceStore["record"]>(
    async (value) => {
      const existing = evidence.find((candidate) => candidate.id === value.id);
      if (existing) return existing;
      evidence.push(value);
      return value;
    },
  );
  const snapshot = vi.fn<MarketClaimLifecycleStore["snapshot"]>(async () =>
    emptySnapshot(observations),
  );
  const createObservation = vi.fn<
    MarketClaimLifecycleStore["createObservation"]
  >(async (value) => {
    if (failObservation) {
      failObservation = false;
      throw new Error("temporary lifecycle failure");
    }
    observations.push(value);
    return value;
  });
  const evidenceStore: MarketClaimEvidenceStore = {
    record: recordEvidence,
  };
  const lifecycleStore: MarketClaimLifecycleStore = {
    snapshot,
    createObservation,
  };
  const handler = createMarketClaimHandler({
    evidenceStore,
    lifecycleStore,
    loadCompanyId: async () => companyId,
    now: () => new Date("2026-09-05T08:01:00.000Z"),
  });
  return {
    evidence,
    observations,
    evidenceStore,
    lifecycleStore,
    recordEvidence,
    snapshot,
    createObservation,
    handler,
  };
}

async function execute(
  handler: ReturnType<typeof createMarketClaimHandler>,
  value: Run = run,
) {
  const progress: unknown[] = [];
  const output = await handler({
    run: value,
    progress: async (event) => void progress.push(event),
    isCancellationRequested: async () => false,
  });
  return { output, progress };
}

describe("market claim capability", () => {
  it("records an immutable source claim and linked expiring observation", async () => {
    const state = harness();
    const { output, progress } = await execute(state.handler);

    expect(state.evidence).toHaveLength(1);
    expect(state.evidence[0]).toMatchObject({
      companyId,
      applicationId,
      source: "market_claim:web",
      sensitivity: "public",
      confidence: 0.7,
      createdBy: run.createdBy,
      causationId: run.id,
      expiresAt: "2026-10-05T08:00:00.000Z",
      content: {
        kind: "market_claim",
        epistemicStatus: "source_claim",
        captureMethod: "submitted_reference",
        untrusted: true,
      },
    });
    expect(state.evidence[0]?.contentSha256).toBe(
      canonicalSha256(state.evidence[0]?.content),
    );
    expect(state.observations[0]).toMatchObject({
      applicationId,
      sourceType: "web",
      evidenceIds: [state.evidence[0]?.id],
      statement:
        "Source claim from Cap Club Daily Dose: The source says users can track daily microdoses.",
      expiresAt: "2026-10-05T08:00:00.000Z",
    });
    expect(output).toMatchObject({
      evidenceId: state.evidence[0]?.id,
      observationId: state.observations[0]?.id,
      reused: false,
    });
    expect(progress).toHaveLength(2);
  });

  it("recovers idempotently when evidence committed before observation failed", async () => {
    const state = harness({ failObservationOnce: true });
    await expect(execute(state.handler)).rejects.toThrow(
      "temporary lifecycle failure",
    );

    const second = await execute(state.handler);

    expect(state.evidence).toHaveLength(1);
    expect(state.observations).toHaveLength(1);
    expect(state.recordEvidence).toHaveBeenCalledTimes(2);
    expect(second.output).toMatchObject({ reused: false });

    const third = await execute(state.handler);
    expect(state.observations).toHaveLength(1);
    expect(third.output).toMatchObject({ reused: true });
  });

  it("does not create an observation when evidence persistence fails", async () => {
    const state = harness();
    state.recordEvidence.mockRejectedValueOnce(
      new Error("evidence unavailable"),
    );

    await expect(execute(state.handler)).rejects.toThrow(
      "evidence unavailable",
    );
    expect(state.snapshot).not.toHaveBeenCalled();
    expect(state.createObservation).not.toHaveBeenCalled();
  });

  it("refuses future observations and mismatched project scope", async () => {
    const futureState = harness();
    const futureRun: Run = {
      ...run,
      input: {
        ...marketClaimInput,
        observedAt: "2026-09-05T09:00:00.000Z",
      },
    };
    await expect(execute(futureState.handler, futureRun)).rejects.toSatisfy(
      isNonRetryableAgentError,
    );
    expect(futureState.recordEvidence).not.toHaveBeenCalled();

    const scopedState = harness();
    const handler = createMarketClaimHandler({
      evidenceStore: scopedState.evidenceStore,
      lifecycleStore: scopedState.lifecycleStore,
      loadCompanyId: async () => "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      now: () => new Date("2026-09-05T08:01:00.000Z"),
    });
    await expect(execute(handler)).rejects.toSatisfy(isNonRetryableAgentError);
    expect(scopedState.recordEvidence).not.toHaveBeenCalled();
  });

  it("classifies malformed direct-run input as non-retryable", async () => {
    const state = harness();
    await expect(
      execute(state.handler, { ...run, input: { competitorName: "Cap Club" } }),
    ).rejects.toSatisfy(isNonRetryableAgentError);
    expect(state.recordEvidence).not.toHaveBeenCalled();
  });
});
