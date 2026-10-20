import { randomUUID } from "node:crypto";
import {
  parseCompanyDefinition,
  type ExternalAction,
} from "@lantern/company-model";
import {
  ApplicationIdSchema,
  GitHubIssueCreateProposalInputSchema,
  githubIssueCreateAdapterRevision,
  githubIssueCreateCapability,
} from "@lantern/contracts";
import type { GitHubIssueIntentStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";

export class GitHubIssueProposalService {
  constructor(
    private readonly intents: GitHubIssueIntentStore,
    private readonly audit: AuditRecorder,
  ) {}

  async propose(
    rawApplicationId: string,
    rawProposalInput: unknown,
    actorId: string,
  ): Promise<ExternalAction> {
    const applicationId =
      ApplicationIdSchema.parse(rawApplicationId).toLowerCase();
    const input = GitHubIssueCreateProposalInputSchema.parse(rawProposalInput);
    const action = await this.intents.propose(applicationId, input, (context) =>
      parseCompanyDefinition<ExternalAction>("ExternalAction", {
        applicationId,
        approvalId: randomUUID(),
        capability: githubIssueCreateCapability,
        causationId: null,
        correlationId: null,
        companyId: context.companyId,
        createdAt: context.createdAt,
        createdBy: { id: actorId, kind: "human" },
        id: randomUUID(),
        idempotencyKey: context.idempotencyKey,
        provenance: [
          {
            contentSha256: context.requestSha256,
            kind: "human",
            observedAt: context.createdAt,
            revision: githubIssueCreateAdapterRevision,
            source: "operator-api",
          },
        ],
        providerReference: null,
        request: context.request,
        requestSha256: context.requestSha256,
        riskClass: 3,
        runId: null,
        schemaVersion: "1.0.0",
        status: "pending_approval",
        traceId: randomUUID(),
        type: "external_action",
      }),
    );

    await this.audit({
      eventType: "github_issue.proposed",
      message: "GitHub issue proposal recorded",
      applicationId,
      companyId: action.companyId,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId: action.id,
        approvalId: action.approvalId,
        bindingId: input.bindingId.toLowerCase(),
        capability: githubIssueCreateCapability,
        idempotencyKey: action.idempotencyKey,
        itemId: input.roadmapItemId.toLowerCase(),
        requestSha256: action.requestSha256,
        requestId: input.requestId,
      },
    });
    return action;
  }
}
