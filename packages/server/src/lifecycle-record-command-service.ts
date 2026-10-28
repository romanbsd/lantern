import { randomUUID } from "node:crypto";
import {
  HypothesisSchema,
  OpportunitySchema,
  type Hypothesis,
  type HypothesisRecordInput,
  type Opportunity,
  type OpportunityRecordInput,
} from "@lantern/contracts";
import {
  StoreConversionPlanError,
  type LifecycleStore,
  type PostgresStoreConversionPlanStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";

type LifecycleRecorder = Pick<
  LifecycleStore,
  "createOpportunity" | "createHypothesis"
>;

export class LifecycleRecordCommandService {
  constructor(
    private readonly lifecycle: LifecycleRecorder,
    private readonly audit: AuditRecorder,
    private readonly storeConversionPlans?: Pick<
      PostgresStoreConversionPlanStore,
      "bind"
    >,
  ) {}
  async bindStoreConversionPlan(
    applicationId: string,
    experimentId: string,
    input: {
      requestId: string;
      planSha256: string;
      listingProposalId: string;
      targetContentSha256: string;
    },
    actorId: string,
  ) {
    if (!this.storeConversionPlans)
      throw new Error("Observed measurement plan binding is not configured");
    try {
      const experiment = await this.storeConversionPlans.bind(
        applicationId,
        experimentId,
        input.planSha256,
        { type: "operator", id: actorId, requestId: input.requestId },
        {
          listingProposalId: input.listingProposalId,
          targetContentSha256: input.targetContentSha256,
        },
      );
      await this.audit({
        eventType: "experiment.observed_measurement_plan_bound",
        message: "Observed plan bound; no publication or launch approval",
        applicationId,
        actor: { kind: "human", id: actorId },
        metadata: {
          experimentId,
          planSha256: input.planSha256,
          listingProposalId: input.listingProposalId,
          targetContentSha256: input.targetContentSha256,
          requestId: input.requestId,
        },
      });
      return experiment;
    } catch (error) {
      if (error instanceof StoreConversionPlanError) {
        await this.audit({
          eventType: "experiment.observed_measurement_plan_refused",
          message: "Observed plan binding refused",
          level: "warn",
          applicationId,
          actor: { kind: "human", id: actorId },
          metadata: {
            experimentId,
            reason: error.message,
            requestId: input.requestId,
          },
        });
      }
      throw error;
    }
  }

  async recordOpportunity(
    applicationId: string,
    input: OpportunityRecordInput,
    actorId: string,
  ): Promise<Opportunity> {
    const opportunity = OpportunitySchema.parse({
      ...input,
      id: randomUUID(),
      applicationId,
      observedAt: input.observedAt ?? new Date().toISOString(),
    });
    const stored = await this.lifecycle.createOpportunity(opportunity);
    await this.audit({
      eventType: "opportunity.recorded",
      message: "opportunity recorded",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        aggregateId: stored.id,
        observationIds: [...stored.observationIds],
      },
    });
    return stored;
  }

  async recordHypothesis(
    applicationId: string,
    input: HypothesisRecordInput,
    actorId: string,
  ): Promise<Hypothesis> {
    const hypothesis = HypothesisSchema.parse({
      ...input,
      id: randomUUID(),
      applicationId,
      createdAt: new Date().toISOString(),
    });
    const stored = await this.lifecycle.createHypothesis(hypothesis);
    await this.audit({
      eventType: "hypothesis.recorded",
      message: "hypothesis recorded",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        aggregateId: stored.id,
        opportunityIds: [...stored.opportunityIds],
      },
    });
    return stored;
  }
}
