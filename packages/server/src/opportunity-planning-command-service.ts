import {
  ApplicationIdSchema,
  OpportunityDispositionRequestSchema,
  OpportunityRankingEvaluationRequestSchema,
  OpportunityRankingPolicyRequestSchema,
  type OpportunityDisposition,
  type OpportunityDispositionRequest,
  type OpportunityRankingEvaluation,
  type OpportunityRankingEvaluationRequest,
  type OpportunityRankingPolicy,
  type OpportunityRankingPolicyRequest,
} from "@lantern/contracts";
import type { OpportunityPlanningStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";

export class OpportunityPlanningCommandService {
  constructor(
    private readonly audit: AuditRecorder,
    private readonly opportunityPlanning?: OpportunityPlanningStore,
  ) {}
  private opportunityPlanningStore(): OpportunityPlanningStore {
    if (!this.opportunityPlanning)
      throw new Error("Opportunity planning is unavailable");
    return this.opportunityPlanning;
  }

  async configureOpportunityRankingPolicy(
    applicationId: string,
    rawInput: OpportunityRankingPolicyRequest,
    actorId: string,
  ): Promise<OpportunityRankingPolicy> {
    const input = OpportunityRankingPolicyRequestSchema.parse(rawInput);
    const policy = await this.opportunityPlanningStore().configurePolicy(
      ApplicationIdSchema.parse(applicationId),
      input.weights,
      { id: actorId, requestId: input.requestId },
    );
    await this.audit({
      eventType: "opportunity_ranking_policy.configured",
      message: "Opportunity ranking policy configured",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { requestId: input.requestId, version: policy.version },
    });
    return policy;
  }
  async evaluateOpportunity(
    applicationId: string,
    opportunityId: string,
    rawInput: OpportunityRankingEvaluationRequest,
    actorId: string,
  ): Promise<OpportunityRankingEvaluation> {
    const { requestId, ...assessment } =
      OpportunityRankingEvaluationRequestSchema.parse(rawInput);
    const evaluation = await this.opportunityPlanningStore().evaluate(
      ApplicationIdSchema.parse(applicationId),
      opportunityId,
      assessment,
      { id: actorId, requestId },
    );
    await this.audit({
      eventType: "opportunity.ranked",
      message: "Opportunity ranked",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        evidenceIds: evaluation.evidenceIds,
        evaluationId: evaluation.id,
        opportunityId,
        policyVersion: evaluation.policyVersion,
        requestId,
        score: evaluation.score,
      },
    });
    return evaluation;
  }
  async recordOpportunityDisposition(
    applicationId: string,
    opportunityId: string,
    rawInput: OpportunityDispositionRequest,
    actorId: string,
  ): Promise<OpportunityDisposition> {
    const input = OpportunityDispositionRequestSchema.parse(rawInput);
    const disposition = await this.opportunityPlanningStore().recordDisposition(
      ApplicationIdSchema.parse(applicationId),
      opportunityId,
      input.status,
      input.reason,
      { id: actorId, requestId: input.requestId },
    );
    await this.audit({
      eventType: "opportunity.disposition_recorded",
      message: "Opportunity disposition recorded",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        dispositionId: disposition.id,
        opportunityId,
        requestId: input.requestId,
        status: disposition.status,
      },
    });
    return disposition;
  }
}
