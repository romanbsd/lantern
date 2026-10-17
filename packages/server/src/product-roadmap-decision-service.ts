import { randomUUID } from "node:crypto";
import {
  ApplicationIdSchema,
  RoadmapDecisionRequestSchema,
  RoadmapItemCreateInputSchema,
  RoadmapItemSchema,
  type RoadmapDecisionRequest,
  type RoadmapItemCreateInput,
} from "@lantern/contracts";
import {
  canonicalSha256,
  type ApplicationStore,
  type ProductRoadmapDecisionStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { missingApplication } from "./operator-command-helpers.js";

export class ProductRoadmapDecisionService {
  constructor(
    private readonly roadmap: ProductRoadmapDecisionStore,
    private readonly applications: Pick<ApplicationStore, "companyId">,
    private readonly audit: AuditRecorder,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async createItem(
    applicationId: string,
    raw: RoadmapItemCreateInput,
    actorId: string,
  ) {
    const companyId = await this.requireCompany(applicationId);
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
        ...(request.feedbackProposal
          ? { feedbackProposal: request.feedbackProposal }
          : {}),
      }),
      title: request.title,
      problem: request.problem,
      originEvidenceId: request.originEvidenceId,
      originOpportunityId: request.originOpportunityId,
      ...(request.feedbackProposal
        ? { feedbackProposal: request.feedbackProposal }
        : {}),
      createdBy: actorId,
      createdAt: this.now().toISOString(),
    });
    const stored = await this.roadmap.createItem(item);
    await this.audit({
      eventType: "product.roadmap_item_created",
      message: "Product roadmap item recorded",
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        roadmapItemId: stored.item.id,
        originEvidenceId: stored.item.originEvidenceId,
        originOpportunityId: stored.item.originOpportunityId,
        feedbackId: stored.item.feedbackProposal?.feedbackId,
        goalCommitmentId: stored.item.feedbackProposal?.goalCommitmentId,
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
    const companyId = await this.requireCompany(applicationId);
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
      eventType: "product.roadmap_decision_recorded",
      message: "Product roadmap decision evaluated and recorded",
      companyId,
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

  private async requireCompany(applicationId: string): Promise<string> {
    const companyId = await this.applications.companyId(
      ApplicationIdSchema.parse(applicationId),
    );
    if (!companyId) throw missingApplication(applicationId);
    return companyId;
  }
}
