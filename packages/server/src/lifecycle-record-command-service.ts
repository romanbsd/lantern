import { randomUUID } from "node:crypto";
import {
  HypothesisSchema,
  OpportunitySchema,
  type Hypothesis,
  type HypothesisRecordInput,
  type Opportunity,
  type OpportunityRecordInput,
} from "@lantern/contracts";
import type { LifecycleStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";

type LifecycleRecorder = Pick<
  LifecycleStore,
  "createOpportunity" | "createHypothesis"
>;

export class LifecycleRecordCommandService {
  constructor(
    private readonly lifecycle: LifecycleRecorder,
    private readonly audit: AuditRecorder,
  ) {}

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
