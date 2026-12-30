import {
  IntegrationConnectionIdSchema,
  EveToolCallIdSchema,
  MoneyMicrosSchema,
} from "@lantern/contracts";
import { AgentRunIdSchema } from "@lantern/contracts";
import {
  ApplicationIdSchema,
  BilledToolCallIdSchema,
} from "@lantern/contracts";
import type { Evidence, Run } from "@lantern/company-model";
import type {
  BilledToolCall,
  EveRunBinding,
  Observation,
} from "@lantern/contracts";
import type { LifecycleSnapshot } from "@lantern/db";
import { createLogger } from "@lantern/observability";
import { describe, expect, it, vi } from "vitest";
import { UnifapiSerpEvidenceProjector } from "../src/unifapi-serp-evidence.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const runId = AgentRunIdSchema.parse("22222222-2222-4222-8222-222222222222");
const callId = BilledToolCallIdSchema.parse(
  "33333333-3333-4333-8333-333333333333",
);

describe("UnifapiSerpEvidenceProjector", () => {
  it("materializes only safe source claims and replays idempotently", async () => {
    const evidence = new Map<string, Evidence>();
    const observations = new Map<string, Observation>();
    const record = vi.fn(async (value: Evidence) => {
      const existing = evidence.get(value.id);
      if (existing) return existing;
      evidence.set(value.id, value);
      return value;
    });
    const createObservation = vi.fn(async (value: Observation) => {
      observations.set(value.id, value);
      return value;
    });
    const call = billedCall();
    const receiptRecord = vi.fn();
    const projector = new UnifapiSerpEvidenceProjector(
      { requireSuccessful: vi.fn(async () => call) },
      { get: vi.fn(async () => run()) },
      { record },
      {
        snapshot: vi.fn(
          async () =>
            ({
              opportunities: [],
              hypotheses: [],
              experiments: [],
              observations: [...observations.values()],
            }) as LifecycleSnapshot,
        ),
        createObservation,
      },
      createLogger({ service: "unifapi-evidence-test", level: "silent" }),
      { record: receiptRecord },
    );

    const first = await projector.project(session(), "eve-tool-call-1");
    const second = await projector.project(session(), "eve-tool-call-1");

    expect(first).toEqual(second);
    expect(first.evidenceIds).toHaveLength(1);
    expect(first.observationIds).toHaveLength(1);
    expect(first.skippedResultCount).toBe(1);
    expect(receiptRecord).toHaveBeenCalledTimes(2);
    expect(receiptRecord.mock.calls[0]?.[0]).toMatchObject({
      applicationId,
      billedToolCallId: callId,
      skippedResultCount: 1,
      links: [
        {
          evidenceId: first.evidenceIds[0],
          observationId: first.observationIds[0],
        },
      ],
    });
    expect(receiptRecord.mock.calls[1]).toEqual(receiptRecord.mock.calls[0]);
    expect(createObservation).toHaveBeenCalledOnce();
    const stored = [...evidence.values()][0];
    expect(stored).toMatchObject({
      applicationId,
      causationId: callId,
      createdBy: { kind: "agent", id: "researcher" },
      source: "market_claim:unifapi:seo_serp",
      confidence: 0.7,
      sensitivity: "public",
      content: {
        kind: "market_claim",
        epistemicStatus: "source_claim",
        captureMethod: "unifapi_seo_serp",
        sourceUrl: "https://example.com/grow",
        untrusted: true,
      },
    });
    expect(stored?.provenance[0]).toMatchObject({
      kind: "tool",
      source: "https://api.unifapi.com/seo/serp",
      revision: "provider-request-1",
    });

    const observationId = first.observationIds[0];
    const storedObservation = observationId
      ? observations.get(observationId)
      : undefined;
    if (!observationId || !storedObservation)
      throw new Error("missing fixture observation");
    observations.set(observationId, {
      ...storedObservation,
      statement: "conflicting statement",
    });
    await expect(
      projector.project(session(), "eve-tool-call-1"),
    ).rejects.toThrow("conflicting content");
  });

  it("rejects a different billed tool and an unresolved run", async () => {
    const logger = createLogger({
      service: "unifapi-evidence-test",
      level: "silent",
    });
    const wrongTool = new UnifapiSerpEvidenceProjector(
      {
        requireSuccessful: async () => ({
          ...billedCall(),
          toolId: "another.tool",
        }),
      },
      { get: vi.fn(async () => run()) },
      { record: vi.fn() },
      {
        snapshot: vi.fn(),
        createObservation: vi.fn(),
      },
      logger,
      { record: vi.fn() },
    );
    await expect(
      wrongTool.project(session(), "eve-tool-call-1"),
    ).rejects.toThrow("not UnifAPI public data");

    const missingRun = new UnifapiSerpEvidenceProjector(
      { requireSuccessful: async () => billedCall() },
      { get: async () => null },
      { record: vi.fn() },
      {
        snapshot: vi.fn(),
        createObservation: vi.fn(),
      },
      logger,
      { record: vi.fn() },
    );
    await expect(
      missingRun.project(session(), "eve-tool-call-1"),
    ).rejects.toThrow("scope could not be resolved");
  });

  it("retains a receipt attempt for zero usable results and propagates persistence failure", async () => {
    const call = billedCall();
    if (
      call.outcome?.kind !== "success" ||
      typeof call.outcome.result !== "object" ||
      !call.outcome.result ||
      Array.isArray(call.outcome.result)
    )
      throw new Error("Invalid fixture");
    call.outcome.result.results = [];
    const record = vi
      .fn()
      .mockRejectedValueOnce(new Error("receipt persistence failed"))
      .mockResolvedValueOnce({});
    const evidence = { record: vi.fn() };
    const lifecycle = {
      snapshot: vi.fn(
        async () => ({ observations: [] }) as unknown as LifecycleSnapshot,
      ),
      createObservation: vi.fn(),
    };
    const projector = new UnifapiSerpEvidenceProjector(
      { requireSuccessful: async () => call },
      { get: async () => run() },
      evidence,
      lifecycle,
      createLogger({ service: "unifapi-evidence-test", level: "silent" }),
      { record },
    );
    await expect(
      projector.project(session(), "eve-tool-call-1"),
    ).rejects.toThrow("receipt persistence failed");
    expect(evidence.record).not.toHaveBeenCalled();
    expect(lifecycle.createObservation).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith({
      applicationId,
      billedToolCallId: callId,
      links: [],
      skippedResultCount: 0,
    });
    await expect(
      projector.project(session(), "eve-tool-call-1"),
    ).resolves.toEqual({
      evidenceIds: [],
      observationIds: [],
      skippedResultCount: 0,
    });
  });
});

function run(): Run {
  return {
    id: runId,
    type: "run",
    schemaVersion: "1.0.0",
    companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    applicationId,
    createdAt: "2026-09-08T08:00:00.000Z",
    createdBy: { kind: "human", id: "operator" },
    traceId: "44444444-4444-4444-8444-444444444444",
    causationId: null,
    correlationId: null,
    provenance: [],
    parentRunId: null,
    role: "researcher",
    roleRevision: "revision-1",
    capability: "marketing.research",
    status: "running",
    input: {},
    output: null,
    error: null,
    startedAt: "2026-09-08T08:00:01.000Z",
    completedAt: null,
  } as Run;
}

function billedCall(): BilledToolCall {
  return {
    id: callId,
    applicationId,
    runId,
    sessionId: "session-1",
    callId: EveToolCallIdSchema.parse("eve-tool-call-1"),
    toolId: "unifapi.public_data",
    connectionId: IntegrationConnectionIdSchema.parse(
      "55555555-5555-4555-8555-555555555555",
    ),
    requestSha256: "a".repeat(64),
    estimatedCostMicros: MoneyMicrosSchema.parse("20000"),
    budgetReservationId: "66666666-6666-4666-8666-666666666666",
    state: "succeeded",
    outcomeSha256: "b".repeat(64),
    outcome: {
      kind: "success",
      actualCostMicros: MoneyMicrosSchema.parse("10000"),
      providerRequestId: "provider-request-1",
      result: {
        provider: "unifapi",
        operation: "seo.serp",
        providerRequestId: "provider-request-1",
        query: "mushroom grow app",
        location: "United States",
        language: "en",
        device: "mobile",
        observedAt: "2026-09-08T08:00:00.000Z",
        totalResults: 2,
        serpFeatures: [],
        questions: [],
        results: [
          {
            rank: 1,
            type: "organic",
            title: "Grow mushrooms",
            url: "https://example.com/grow?tracking=1#fragment",
            domain: null,
            snippet: "Provider supplied excerpt",
            paid: false,
          },
          {
            rank: 2,
            type: "organic",
            title: "Unsafe transport",
            url: "http://unsafe.example/path",
            domain: "unsafe.example",
            snippet: null,
            paid: false,
          },
        ],
        creditsCharged: 10,
        recordsCharged: 2,
        truncatedDueToBalance: false,
      },
    },
    ambiguityReason: null,
    createdAt: "2026-09-08T08:00:00.000Z",
    updatedAt: "2026-09-08T08:00:03.000Z",
  } satisfies BilledToolCall;
}

function session() {
  return {
    sessionId: "session-1",
    binding: {
      applicationId,
      runId,
      agentRevision: "v1",
      requestSha256: "a".repeat(64),
      sessionId: "session-1",
      turnId: null,
      modelClass: "default",
      connectionGrants: [],
      streamIndex: 0,
      pendingInputRequests: [],
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costMicros: 0,
      },
      output: null,
      completedMessage: null,
      error: null,
      createdAt: "2026-09-08T08:00:00Z",
      updatedAt: "2026-09-08T08:00:00Z",
      agentId: "researcher",
      status: "active",
      toolGrants: ["unifapi.public_data"],
    } as EveRunBinding,
  };
}
