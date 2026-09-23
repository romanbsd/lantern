import { randomUUID } from "node:crypto";
import {
  GoalCommitmentCreateInputSchema,
  RoadmapItemGoalCommitmentLinkCreateInputSchema,
  type GoalCommitmentCreateInput,
  type RoadmapItemGoalCommitmentLinkCreateInput,
} from "@lantern/contracts";
import { canonicalSha256, type ProductGoalCommitmentStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";

export class ProductGoalCommitmentService {
  constructor(
    private readonly commitments: ProductGoalCommitmentStore,
    private readonly audit: AuditRecorder,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async createCommitment(
    applicationId: string,
    raw: GoalCommitmentCreateInput,
    actorId: string,
  ) {
    const request = GoalCommitmentCreateInputSchema.parse(raw);
    const stored = await this.commitments.createCommitment({
      id: randomUUID(),
      applicationId,
      requestId: request.requestId,
      requestSha256: canonicalSha256({
        applicationId,
        goalSlug: request.goalSlug,
        seriesId: request.seriesId,
        targetDirection: request.targetDirection,
        targetValue: request.targetValue,
        evaluationWindowDays: request.evaluationWindowDays,
        baselineObservationId: request.baselineObservationId,
        citedEvidenceId: request.citedEvidenceId,
        supersedesCommitmentId: request.supersedesCommitmentId,
      }),
      goalSlug: request.goalSlug,
      seriesId: request.seriesId,
      targetDirection: request.targetDirection,
      targetValue: request.targetValue,
      evaluationWindowDays: request.evaluationWindowDays,
      baselineObservationId: request.baselineObservationId,
      citedEvidenceId: request.citedEvidenceId,
      supersedesCommitmentId: request.supersedesCommitmentId,
      createdBy: actorId,
      createdAt: this.now().toISOString(),
    });
    await this.audit({
      eventType: "product_goal_commitment.created",
      message: "Product goal commitment recorded",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        goalSlug: stored.commitment.goalSlug,
        goalCommitmentId: stored.commitment.id,
        supersedesCommitmentId: stored.commitment.supersedesCommitmentId,
        replayed: stored.replayed,
      },
    });
    return stored;
  }

  getCommitment(applicationId: string, id: string) {
    return this.commitments.getCommitment(applicationId, id);
  }

  listCommitments(applicationId: string, goalSlug?: string, limit?: number) {
    return this.commitments.listCommitments(applicationId, goalSlug, limit);
  }

  async createLink(
    applicationId: string,
    roadmapItemId: string,
    raw: RoadmapItemGoalCommitmentLinkCreateInput,
    actorId: string,
  ) {
    const request = RoadmapItemGoalCommitmentLinkCreateInputSchema.parse(raw);
    const stored = await this.commitments.createLink({
      id: randomUUID(),
      applicationId,
      roadmapItemId,
      goalCommitmentId: request.goalCommitmentId,
      requestId: request.requestId,
      requestSha256: canonicalSha256({
        applicationId,
        roadmapItemId,
        goalCommitmentId: request.goalCommitmentId,
      }),
      createdBy: actorId,
      createdAt: this.now().toISOString(),
    });
    await this.audit({
      eventType: "product_roadmap_item_goal_commitment_link.created",
      message: "Roadmap item linked to goal commitment",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        roadmapItemId,
        goalCommitmentId: stored.link.goalCommitmentId,
        replayed: stored.replayed,
      },
    });
    return stored;
  }

  listLinksByRoadmapItem(
    applicationId: string,
    roadmapItemId: string,
    limit?: number,
  ) {
    return this.commitments.listLinksByRoadmapItem(
      applicationId,
      roadmapItemId,
      limit,
    );
  }

  listLinksByCommitment(
    applicationId: string,
    goalCommitmentId: string,
    limit?: number,
  ) {
    return this.commitments.listLinksByCommitment(
      applicationId,
      goalCommitmentId,
      limit,
    );
  }
}
