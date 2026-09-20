import type { JsonValue } from "@lantern/company-model";
import {
  LearningPromotionReevaluationInputSchema,
  LearningPromotionReevaluationOutputSchema,
  learningPromotionReevaluationCapability,
  type LearningInvalidationReason,
} from "@lantern/contracts";
import {
  PostgresLearningPromotionStore,
  type DatabaseClient,
  type LearningPromotionReevaluationCandidate,
  type LearningPromotionReevaluationStore,
} from "@lantern/db";
import type { CompanyMemory } from "@lantern/memory";
import type { AuditRecorder } from "@lantern/observability";
import { NonRetryableAgentError } from "./execution-error.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

export type LearningPromotionReevaluationDependencies = {
  promotions: LearningPromotionReevaluationStore;
  memory: Pick<CompanyMemory, "invalidate">;
  audit: AuditRecorder;
  now?: () => Date;
};

export function createLearningPromotionReevaluationHandler(
  dependencies: LearningPromotionReevaluationDependencies,
): AgentCapabilityHandler {
  const now = dependencies.now ?? (() => new Date());
  return async ({ run, progress }) => {
    const parsed = LearningPromotionReevaluationInputSchema.safeParse(
      run.input,
    );
    if (!parsed.success)
      throw new NonRetryableAgentError(
        "Learning-promotion reevaluation input invalid",
        { cause: parsed.error },
      );

    const evaluatedAt = now();
    const candidates = await dependencies.promotions.reevaluationCandidates(
      run.applicationId,
      evaluatedAt,
      parsed.data.limit,
    );
    const invalidatedPromotionIds: string[] = [];
    let currentCount = 0;

    for (const candidate of candidates) {
      const reasonCodes = invalidationReasons(candidate, evaluatedAt);
      if (candidate.memoryState === "missing")
        throw new NonRetryableAgentError(
          `Promoted learning ${candidate.promotion.id} has no canonical memory`,
        );
      if (reasonCodes.length === 0) {
        currentCount += 1;
        continue;
      }

      const pending = await dependencies.promotions.beginInvalidation(
        run.applicationId,
        candidate.promotion.id,
        reasonCodes,
        evaluatedAt.toISOString(),
      );
      if (pending.status === "invalidated") {
        invalidatedPromotionIds.push(pending.id);
        continue;
      }
      if (pending.status !== "invalidation_pending") {
        currentCount += 1;
        continue;
      }
      if (!pending.memoryId)
        throw new NonRetryableAgentError(
          `Promoted learning ${pending.id} has no canonical memory identifier`,
        );

      const stableReason = `learning-promotion:${pending.id}:${pending.invalidationReasonCodes.join(",")}`;
      if (candidate.memoryState !== "invalidated")
        await dependencies.memory.invalidate(pending.memoryId, stableReason);
      const completed = await dependencies.promotions.completeInvalidation(
        run.applicationId,
        pending.id,
        now().toISOString(),
      );
      await dependencies.audit({
        eventType: "learning.promotion.invalidated",
        message:
          "Promoted learning invalidated after deterministic reevaluation",
        companyId: run.companyId,
        applicationId: run.applicationId,
        runId: run.id,
        actor: { kind: "service", id: "lantern-learning-reevaluator" },
        metadata: {
          promotionId: completed.id,
          experimentId: completed.experimentId,
          memoryId: completed.memoryId,
          reasonCodes: completed.invalidationReasonCodes,
        },
      });
      invalidatedPromotionIds.push(completed.id);
      await progress({
        stage: "learning_promotion_invalidated",
        promotionId: completed.id,
        memoryId: completed.memoryId,
        reasonCodes: completed.invalidationReasonCodes,
      });
    }

    return LearningPromotionReevaluationOutputSchema.parse({
      evaluatedCount: candidates.length,
      currentCount,
      invalidatedCount: invalidatedPromotionIds.length,
      invalidatedPromotionIds,
    }) satisfies JsonValue;
  };
}

export function registerLearningPromotionReevaluationCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  memory: Pick<CompanyMemory, "invalidate">,
  audit: AuditRecorder,
): void {
  runtime.register(
    learningPromotionReevaluationCapability,
    createLearningPromotionReevaluationHandler({
      promotions: new PostgresLearningPromotionStore(database.sql),
      memory,
      audit,
    }),
  );
}

function invalidationReasons(
  candidate: LearningPromotionReevaluationCandidate,
  now: Date,
): LearningInvalidationReason[] {
  if (candidate.promotion.status === "invalidation_pending")
    return candidate.promotion.invalidationReasonCodes;
  const reasons: LearningInvalidationReason[] = [];
  if (
    candidate.memoryState === "expired" ||
    (candidate.promotion.validUntil &&
      Date.parse(candidate.promotion.validUntil) <= now.getTime())
  )
    reasons.push("validity_expired");
  if (candidate.unavailableEvidenceIds.length > 0)
    reasons.push("supporting_evidence_unavailable");
  if (candidate.memoryState === "superseded") reasons.push("memory_superseded");
  if (candidate.memoryState === "invalidated")
    reasons.push("memory_already_invalidated");
  return reasons;
}
