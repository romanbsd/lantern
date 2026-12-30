import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { JsonValue, Run } from "@lantern/company-model";
import {
  LearningPromotionSchema,
  type LearningPromotion,
} from "@lantern/contracts";
import type {
  DatabaseClient,
  LearningPromotionReevaluationCandidate,
  LearningPromotionReevaluationStore,
} from "@lantern/db";
import { isNonRetryableAgentError } from "../src/execution-error.js";
import {
  createLearningPromotionReevaluationHandler,
  registerLearningPromotionReevaluationCapability,
} from "../src/learning-promotion-reevaluation.js";
import type { AgentWorkerRuntime } from "../src/worker-runtime.js";

const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "11111111-1111-4111-8111-111111111111";
const memoryId = "88888888-8888-4888-8888-888888888888";
const promotionId = "66666666-6666-4666-8666-666666666666";

const run = {
  type: "run",
  schemaVersion: "1.0.0",
  traceId: randomUUID(),
  createdAt: "2026-09-01T00:00:00Z",
  causationId: null,
  correlationId: null,
  provenance: [],
  status: "running",
  startedAt: null,
  completedAt: null,
  role: "analyst",
  parentRunId: null,
  id: "22222222-2222-4222-8222-222222222222",
  companyId,
  applicationId,
  capability: "memory.reevaluate.learning_promotions",
  input: { limit: 20 } satisfies JsonValue,
  createdBy: { kind: "service", id: "lantern-scheduler" },
} as Run;

function promotion(patch: Partial<LearningPromotion> = {}): LearningPromotion {
  return LearningPromotionSchema.parse({
    id: promotionId,
    applicationId,
    experimentId: "33333333-3333-4333-8333-333333333333",
    requestId: "77777777-7777-4777-8777-777777777777",
    requestSha256: "a".repeat(64),
    policyRevision: "learning-promotion/v1",
    status: "promoted",
    reasonCodes: [],
    applicability: "New users",
    validUntil: "2026-09-19T00:00:00.000Z",
    supersedesMemoryId: null,
    memoryId,
    learning: "Short onboarding improved activation",
    confidence: 0.82,
    evidenceIds: ["55555555-5555-4555-8555-555555555555"],
    createdBy: "operator-1",
    createdAt: "2026-09-01T00:00:00.000Z",
    decidedAt: "2026-09-01T00:01:00.000Z",
    ...patch,
  });
}

function harness(candidate: LearningPromotionReevaluationCandidate) {
  let current = candidate.promotion;
  const beginInvalidation = vi.fn(
    async (
      _applicationId: string,
      _promotionId: string,
      reasonCodes: LearningPromotion["invalidationReasonCodes"],
      startedAt: string,
    ) => {
      current = LearningPromotionSchema.parse({
        ...current,
        status: "invalidation_pending",
        invalidationReasonCodes: reasonCodes,
        invalidationStartedAt: startedAt,
      });
      return current;
    },
  );
  const completeInvalidation = vi.fn(
    async (
      _applicationId: string,
      _promotionId: string,
      invalidatedAt: string,
    ) => {
      current = LearningPromotionSchema.parse({
        ...current,
        status: "invalidated",
        invalidatedAt,
      });
      return current;
    },
  );
  const promotions = {
    reevaluationCandidates: vi.fn(async () => [candidate]),
    beginInvalidation,
    completeInvalidation,
  } satisfies LearningPromotionReevaluationStore;
  const invalidate = vi.fn(async () => undefined);
  const audit = vi.fn(async () => undefined);
  const handler = createLearningPromotionReevaluationHandler({
    promotions,
    memory: { invalidate },
    audit,
    now: () => new Date("2026-09-20T00:00:00.000Z"),
  });
  return {
    audit,
    beginInvalidation,
    completeInvalidation,
    handler,
    invalidate,
  };
}

async function execute(
  handler: ReturnType<typeof createLearningPromotionReevaluationHandler>,
) {
  const progress: unknown[] = [];
  const output = await handler({
    run,
    progress: async (event) => void progress.push(event),
    isCancellationRequested: async () => false,
  });
  return { output, progress };
}

describe("learning-promotion reevaluation capability", () => {
  it("registers the deterministic worker capability", () => {
    const register = vi.fn();
    registerLearningPromotionReevaluationCapability(
      { register } as unknown as AgentWorkerRuntime,
      { sql: {} } as DatabaseClient,
      { invalidate: vi.fn() },
      vi.fn(),
    );
    expect(register).toHaveBeenCalledWith(
      "memory.reevaluate.learning_promotions",
      expect.any(Function),
    );
  });

  it("invalidates expired learning with unavailable evidence and audits lineage", async () => {
    const state = harness({
      promotion: promotion(),
      memoryState: "expired",
      unavailableEvidenceIds: ["55555555-5555-4555-8555-555555555555"],
    });

    const result = await execute(state.handler);

    expect(state.beginInvalidation).toHaveBeenCalledWith(
      applicationId,
      promotionId,
      ["validity_expired", "supporting_evidence_unavailable"],
      "2026-09-20T00:00:00.000Z",
    );
    expect(state.invalidate).toHaveBeenCalledWith(
      memoryId,
      `learning-promotion:${promotionId}:validity_expired,supporting_evidence_unavailable`,
    );
    expect(state.completeInvalidation).toHaveBeenCalledOnce();
    expect(state.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "learning.promotion.invalidated",
        companyId,
        applicationId,
        runId: run.id,
      }),
    );
    expect(result.output).toEqual({
      evaluatedCount: 1,
      currentCount: 0,
      invalidatedCount: 1,
      invalidatedPromotionIds: [promotionId],
    });
    expect(result.progress).toHaveLength(1);
  });

  it("finishes reconciliation when canonical memory was already invalidated", async () => {
    const state = harness({
      promotion: promotion({ validUntil: null }),
      memoryState: "invalidated",
      unavailableEvidenceIds: [],
    });

    await execute(state.handler);

    expect(state.invalidate).not.toHaveBeenCalled();
    expect(state.beginInvalidation).toHaveBeenCalledWith(
      applicationId,
      promotionId,
      ["memory_already_invalidated"],
      "2026-09-20T00:00:00.000Z",
    );
    expect(state.completeInvalidation).toHaveBeenCalledOnce();
  });

  it("fails closed when a promoted record has lost canonical memory", async () => {
    const state = harness({
      promotion: promotion({ validUntil: null }),
      memoryState: "missing",
      unavailableEvidenceIds: [],
    });

    let error: unknown;
    try {
      await execute(state.handler);
    } catch (caught: unknown) {
      error = caught;
    }

    expect(isNonRetryableAgentError(error)).toBe(true);
    expect(state.beginInvalidation).not.toHaveBeenCalled();
    expect(state.invalidate).not.toHaveBeenCalled();
  });
});
