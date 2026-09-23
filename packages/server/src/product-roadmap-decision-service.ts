import { randomUUID } from "node:crypto";
import {
  RoadmapDecisionRequestSchema,
  RoadmapItemCreateInputSchema,
  RoadmapItemSchema,
  type RoadmapDecisionRequest,
  type RoadmapItemCreateInput,
} from "@lantern/contracts";
import { canonicalSha256, type ProductRoadmapDecisionStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";

export class ProductRoadmapDecisionService {
  constructor(
    private readonly roadmap: ProductRoadmapDecisionStore,
    private readonly audit: AuditRecorder,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async createItem(
    applicationId: string,
    raw: RoadmapItemCreateInput,
    actorId: string,
  ) {
    const request = RoadmapItemCreateInputSchema.parse(raw);
    const item = RoadmapItemSchema.parse({
      id: randomUUID(),
      applicationId,
      requestId: request.requestId,
      requestSha256: canonicalSha256({
        applicationId,
        title: request.title,
        problem: request.problem,
        originEvidenceId: request.originEvidenceId,
        originOpportunityId: request.originOpportunityId,
      }),
      title: request.title,
      problem: request.problem,
      originEvidenceId: request.originEvidenceId,
      originOpportunityId: request.originOpportunityId,
      createdBy: actorId,
      createdAt: this.now().toISOString(),
    });
    const stored = await this.roadmap.createItem(item);
    await this.audit({
      eventType: "product_roadmap_item.created",
      message: "Product roadmap item recorded",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        roadmapItemId: stored.item.id,
        originEvidenceId: stored.item.originEvidenceId,
        originOpportunityId: stored.item.originOpportunityId,
        replayed: stored.replayed,
      },
    });
    return stored;
  }

  getItem(applicationId: string, roadmapItemId: string) {
    return this.roadmap.getItem(applicationId, roadmapItemId);
  }

  async decide(
    applicationId: string,
    roadmapItemId: string,
    raw: RoadmapDecisionRequest,
    actorId: string,
  ) {
    const request = RoadmapDecisionRequestSchema.parse(raw);
    const stored = await this.roadmap.createDecision({
      id: randomUUID(),
      applicationId,
      roadmapItemId,
      requestId: request.requestId,
      requestSha256: canonicalSha256({
        applicationId,
        roadmapItemId,
        action: request.action,
        citedEvidenceId: request.citedEvidenceId,
        supersedesDecisionId: request.supersedesDecisionId,
        rationale: request.rationale,
      }),
      action: request.action,
      citedEvidenceId: request.citedEvidenceId,
      supersedesDecisionId: request.supersedesDecisionId,
      rationale: request.rationale,
      createdBy: actorId,
      createdAt: this.now().toISOString(),
    });
    await this.audit({
      eventType: "product_roadmap_decision.decided",
      message: "Product roadmap decision evaluated and recorded",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        roadmapItemId,
        decisionId: stored.decision.id,
        action: stored.decision.action,
        verdict: stored.decision.verdict,
        reasonCodes: stored.decision.reasonCodes,
        supersedesDecisionId: stored.decision.supersedesDecisionId,
        replayed: stored.replayed,
      },
    });
    return stored;
  }

  listDecisions(applicationId: string, roadmapItemId: string, limit?: number) {
    return this.roadmap.listDecisions(applicationId, roadmapItemId, limit);
  }

  listItems(applicationId: string, limit?: number) {
    return this.roadmap.listItems(applicationId, limit);
  }
}
