import { randomUUID } from "node:crypto";
import type { MemoryRecord } from "@lantern/company-model";
import {
  LearningPromotionPolicyRevision,
  LearningPromotionRequestSchema,
  LearningPromotionSchema,
  type LearningPromotion,
  type LearningPromotionRequest,
} from "@lantern/contracts";
import { canonicalSha256, evaluateLearningPromotion } from "@lantern/core";
import type { ApplicationStore, LearningPromotionStore } from "@lantern/db";
import type { CompanyMemory } from "@lantern/memory";
import type { AuditRecorder } from "@lantern/observability";

export class LearningPromotionCandidateNotFoundError extends Error {
  override readonly name = "LearningPromotionCandidateNotFoundError";
}

export class LearningPromotionSupersessionError extends Error {
  override readonly name = "LearningPromotionSupersessionError";
}

export class LearningPromotionService {
  constructor(
    private readonly applications: Pick<ApplicationStore, "companyId">,
    private readonly promotions: LearningPromotionStore,
    private readonly memory: Pick<
      CompanyMemory,
      "hydrate" | "retain" | "supersede"
    >,
    private readonly audit: AuditRecorder,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async promote(
    applicationId: string,
    raw: LearningPromotionRequest,
    actorId: string,
  ): Promise<{ promotion: LearningPromotion; replayed: boolean }> {
    const request = LearningPromotionRequestSchema.parse(raw);
    const companyId = await this.requireApplication(applicationId);
    const candidate = await this.promotions.candidate(
      applicationId,
      request.experimentId,
    );
    if (candidate?.companyId !== companyId)
      throw new LearningPromotionCandidateNotFoundError(
        "Experiment was not found in this application",
      );

    const now = this.now().toISOString();
    const evaluation = evaluateLearningPromotion({
      experiment: candidate.experiment,
      evidenceIds: candidate.evidenceIds,
      request,
      now,
    });
    const requestSha256 = canonicalSha256({
      applicationId,
      experimentId: request.experimentId,
      applicability: request.applicability,
      validUntil: request.validUntil,
      supersedesMemoryId: request.supersedesMemoryId,
      policyRevision: LearningPromotionPolicyRevision,
    });
    const targetMemoryId = evaluation.eligible ? randomUUID() : null;
    const pending = LearningPromotionSchema.parse({
      id: randomUUID(),
      applicationId,
      experimentId: request.experimentId,
      requestId: request.requestId,
      requestSha256,
      policyRevision: LearningPromotionPolicyRevision,
      status: "pending",
      reasonCodes: evaluation.reasonCodes,
      applicability: request.applicability,
      validUntil: request.validUntil,
      supersedesMemoryId: request.supersedesMemoryId,
      memoryId: targetMemoryId,
      learning: candidate.experiment.learning,
      confidence: candidate.experiment.confidence,
      evidenceIds: [...new Set(candidate.evidenceIds)].sort(),
      createdBy: actorId,
      createdAt: now,
      decidedAt: null,
    });
    const begun = await this.promotions.begin(pending);
    if (begun.promotion.status !== "pending") return begun;

    const decidedAt = this.now().toISOString();
    if (begun.promotion.reasonCodes.length > 0) {
      const rejected = await this.promotions.complete(
        LearningPromotionSchema.parse({
          ...begun.promotion,
          status: "rejected",
          decidedAt,
        }),
      );
      await this.recordAudit(rejected, companyId, begun.replayed);
      return { promotion: rejected, replayed: begun.replayed };
    }

    const memoryId = begun.promotion.memoryId;
    if (
      !memoryId ||
      !begun.promotion.learning ||
      begun.promotion.confidence === null
    )
      throw new Error(
        "Eligible learning promotion lacks canonical memory data",
      );
    const query = {
      companyId,
      applicationId,
      includeCompanyMemory: false,
      permittedSensitivity: ["internal"] as const,
      limit: 2,
    };
    const existing = await this.memory.hydrate([memoryId], query);
    if (existing.length === 0) {
      const record: MemoryRecord = {
        id: memoryId,
        type: "memory_record",
        schemaVersion: "1.0.0",
        companyId,
        applicationId,
        createdAt: begun.promotion.createdAt,
        createdBy: { kind: "human", id: begun.promotion.createdBy },
        traceId: begun.promotion.requestId,
        causationId: begun.promotion.experimentId,
        correlationId: begun.promotion.id,
        provenance: [],
        memoryClass: "semantic",
        scope: "application",
        scopeId: applicationId,
        sensitivity: "internal",
        content: `${begun.promotion.learning}\nApplicability: ${begun.promotion.applicability}`,
        confidence: begun.promotion.confidence,
        validFrom: begun.promotion.createdAt,
        validUntil: begun.promotion.validUntil,
        evidenceIds: begun.promotion.evidenceIds,
        supersedesId: begun.promotion.supersedesMemoryId,
        invalidatedAt: null,
      };
      if (begun.promotion.supersedesMemoryId) {
        const previous = await this.memory.hydrate(
          [begun.promotion.supersedesMemoryId],
          query,
        );
        if (previous.length !== 1)
          throw new LearningPromotionSupersessionError(
            "Superseded memory is missing, stale, or outside this application",
          );
        await this.memory.supersede(begun.promotion.supersedesMemoryId, record);
      } else await this.memory.retain(record);
    }
    const current = await this.memory.hydrate([memoryId], query);
    if (current.length !== 1)
      throw new LearningPromotionSupersessionError(
        "Promoted memory is no longer current in this application",
      );

    const promoted = await this.promotions.complete(
      LearningPromotionSchema.parse({
        ...begun.promotion,
        status: "promoted",
        reasonCodes: [],
        decidedAt,
      }),
    );
    await this.recordAudit(promoted, companyId, begun.replayed);
    return { promotion: promoted, replayed: begun.replayed };
  }

  async list(applicationId: string) {
    await this.requireApplication(applicationId);
    return this.promotions.list(applicationId);
  }

  private async requireApplication(applicationId: string): Promise<string> {
    const companyId = await this.applications.companyId(applicationId as never);
    if (!companyId)
      throw new LearningPromotionCandidateNotFoundError(
        "Application was not found",
      );
    return companyId;
  }

  private async recordAudit(
    promotion: LearningPromotion,
    companyId: string,
    replayed: boolean,
  ) {
    await this.audit({
      eventType: `learning.promotion.${promotion.status}`,
      message: `Experiment learning promotion ${promotion.status}`,
      applicationId: promotion.applicationId,
      companyId,
      actor: { kind: "human", id: promotion.createdBy },
      metadata: {
        promotionId: promotion.id,
        experimentId: promotion.experimentId,
        memoryId: promotion.memoryId,
        reasonCodes: promotion.reasonCodes,
        replayed,
      },
    });
  }
}
