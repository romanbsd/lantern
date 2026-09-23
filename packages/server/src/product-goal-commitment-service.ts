import { randomUUID } from "node:crypto";
import {
  ApplicationIdSchema,
  GoalCommitmentCreateInputSchema,
  RoadmapItemGoalCommitmentLinkCreateInputSchema,
  type GoalCommitmentCreateInput,
  type RoadmapItemGoalCommitmentLinkCreateInput,
} from "@lantern/contracts";
import {
  canonicalSha256,
  type ApplicationStore,
  type ProductGoalCommitmentStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { missingApplication } from "./operator-command-helpers.js";

export class ProductGoalCommitmentService {
  constructor(
    private readonly commitments: ProductGoalCommitmentStore,
    private readonly applications: Pick<ApplicationStore, "companyId">,
    private readonly audit: AuditRecorder,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async createCommitment(
    applicationId: string,
    raw: GoalCommitmentCreateInput,
    actorId: string,
  ) {
    const companyId = await this.requireCompany(applicationId);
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
      eventType: "product.goal_commitment_recorded",
      message: "Product goal commitment recorded",
      companyId,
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
    const companyId = await this.requireCompany(applicationId);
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
      eventType: "product.roadmap_item_goal_commitment_linked",
      message: "Roadmap item linked to goal commitment",
      companyId,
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

  private async requireCompany(applicationId: string): Promise<string> {
    const companyId = await this.applications.companyId(
      ApplicationIdSchema.parse(applicationId),
    );
    if (!companyId) throw missingApplication(applicationId);
    return companyId;
  }
}
