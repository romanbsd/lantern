import {
  CompanySchemaId,
  companySchemaDocument,
  type ExternalAction,
  type Run,
} from "@lantern/company-model";
import {
  ApprovalResolutionSchema,
  ApplicationIdSchema,
  type OperatorApplication,
  AssetReviewRequestSchema,
  type AssetReview,
  type AssetReviewRequest,
  LifecycleDeliveryActionRequestSchema,
  lifecycleDeliveryCapability,
  lifecycleDeliveryOperationKey,
  lifecycleDeliveryPauseCapability,
  githubIssueCreateCapability,
} from "@lantern/contracts";
import {
  type ApplicationStore,
  type AssetApprovalStore,
  AssetReviewNotFoundError,
  AssetReviewConflictError,
  type AssetReviewStore,
  type LifecycleDeliveryStore,
  guardApprovalInTransaction,
} from "@lantern/db";
import type { Approval } from "@lantern/contracts";
import type { AuditRecorder } from "@lantern/observability";
import { marketingRolePackRegistry, schemaHash } from "@lantern/agent-runtime";
import {
  contentEvidenceCitations,
  evaluateContentReview,
} from "@lantern/product-policies";
import { z } from "zod";
import type { TransactionSql } from "postgres";
import { missingApplication } from "./operator-command-helpers.js";
import type { ExternalActionCommandStore } from "./operator-command-types.js";
import type { RunControl } from "./routes/runs.js";

export class ApprovalCommandService {
  constructor(
    private readonly applications: ApplicationStore,
    private readonly assetApprovals: AssetApprovalStore,
    private readonly externalActions: ExternalActionCommandStore,
    private readonly audit: AuditRecorder,
    private readonly assetReviews?: AssetReviewStore,
    private readonly runControl?: RunControl,
    private readonly lifecycleDelivery?: LifecycleDeliveryStore,
  ) {}
  private async requireApplication(
    applicationId: string,
  ): Promise<OperatorApplication> {
    const application = (await this.applications.list()).find(
      (candidate) => candidate.id === applicationId,
    );
    if (!application) throw missingApplication(applicationId);
    return application;
  }
  async resolveAssetApproval(
    rawApplicationId: string,
    approvalId: string,
    rawResolution: {
      status: "approved" | "rejected";
      reason?: string | null | undefined;
    },
    actorId: string,
  ): Promise<Approval> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const resolution = ApprovalResolutionSchema.parse(rawResolution);
    const resolved = await this.assetApprovals.resolve(
      applicationId,
      approvalId,
      resolution.status,
      actorId,
      resolution.reason ?? null,
    );
    await this.audit({
      eventType: `approval.${resolution.status}`,
      message: `Approval was ${resolution.status}`,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        approvalId,
        assetId: resolved.assetId,
        reason: resolution.reason ?? null,
      },
    });
    return resolved;
  }
  async resolveExternalAction(
    rawApplicationId: string,
    actionId: string,
    rawResolution: {
      status: "approved" | "rejected";
      reason?: string | null | undefined;
    },
    actorId: string,
  ): Promise<ExternalAction> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const resolution = ApprovalResolutionSchema.parse(rawResolution);
    const existing = (await this.externalActions.list(applicationId)).find(
      (candidate) => candidate.id === actionId,
    );
    const lifecycleRequest = existing
      ? LifecycleDeliveryActionRequestSchema.safeParse(existing.request)
      : null;
    const approvedRequest = lifecycleRequest?.success
      ? lifecycleRequest.data
      : null;
    const lifecycleDeliveryStore = this.lifecycleDelivery;
    let onResolved:
      | ((
          transaction: TransactionSql,
          action: ExternalAction,
          status: "approved" | "rejected",
        ) => Promise<void>)
      | undefined;
    let beforeResolve:
      | ((
          transaction: TransactionSql,
          action: Readonly<ExternalAction>,
          status: "approved" | "rejected",
        ) => Promise<void>)
      | undefined;
    if (existing?.capability === githubIssueCreateCapability) {
      // Attach the guard for every listed status: the resolver reloads and locks independently.
      beforeResolve = guardApprovalInTransaction;
    }
    if (
      existing?.status === "pending_approval" &&
      (existing.capability === lifecycleDeliveryCapability ||
        existing.capability === lifecycleDeliveryPauseCapability) &&
      approvedRequest &&
      lifecycleDeliveryStore
    ) {
      const request = approvedRequest;
      const store = lifecycleDeliveryStore;
      // A rejected command frees its claim in the same transaction as the
      // resolution; approved revisions are established only after the provider
      // mutation succeeds.
      onResolved = async (transaction, resolved, status) => {
        if (status === "approved") return;
        await store.releaseCommandInTransaction(transaction, {
          applicationId,
          connectionId: request.connectionId,
          journeyKey: request.journey.journeyKey,
          revision: request.journey.revision,
          commandKind: request.kind,
          operationKey: lifecycleDeliveryOperationKey(request.command),
          idempotencyKey: resolved.idempotencyKey,
          requestSha256: resolved.requestSha256,
        });
      };
    }
    const action = await this.externalActions.resolve(
      applicationId,
      actionId,
      resolution.status,
      actorId,
      resolution.reason ?? null,
      onResolved,
      beforeResolve,
    );
    await this.audit({
      eventType: `external_action.${resolution.status}`,
      message: `External action ${resolution.status}`,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId,
        requestSha256: action.requestSha256,
        reason: resolution.reason ?? null,
      },
    });
    return action;
  }
  async reviewAsset(
    rawApplicationId: string,
    rawAssetId: string,
    rawRequest: AssetReviewRequest,
    reviewerId: string,
  ): Promise<AssetReview> {
    if (!this.assetReviews) {
      throw new Error("Asset review store is not configured");
    }
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const assetId = z.uuid().parse(rawAssetId);
    const request = AssetReviewRequestSchema.parse(rawRequest);
    const context = await this.assetReviews.loadContext(applicationId, assetId);
    if (!context) {
      throw new AssetReviewNotFoundError(
        "Asset does not exist in the requested application",
      );
    }
    const subject = {
      channel: context.asset.channel,
      locale: request.locale,
      title: context.asset.title,
      content: context.asset.content,
      callToAction: context.asset.callToAction,
      risk: context.asset.risk,
    } as const;
    const citations = contentEvidenceCitations(subject);
    const knownEvidenceIds = await this.assetReviews.knownEvidenceIds(
      applicationId,
      citations,
    );
    const evaluation = evaluateContentReview({
      policy: context.configuration.contentReviewPolicy,
      subject,
      knownEvidenceIds,
    });
    const review = await this.assetReviews.record({
      applicationId,
      assetId,
      request,
      reviewerId,
      policy: evaluation.policy,
      policyRevision: evaluation.policyRevision,
      verdict: evaluation.verdict,
      issues: evaluation.issues,
      requiredReviewers: evaluation.requiredReviewers,
      expectedContentSha256: context.asset.contentSha256,
    });
    await this.audit({
      eventType: "asset.review.recorded",
      message: `Asset review ${review.verdict}`,
      applicationId,
      actor: { kind: "human", id: reviewerId },
      metadata: {
        assetId,
        reviewId: review.id,
        requestId: request.requestId,
        contentSha256: review.contentSha256,
        policyRevision: review.policyRevision,
        verdict: review.verdict,
        issueFingerprints: review.issues.map(({ fingerprint }) => fingerprint),
        approvalReady: review.approvalReady,
      },
    });
    return review;
  }
  async queueAssetQualityReview(
    rawApplicationId: string,
    rawAssetId: string,
    rawRequest: AssetReviewRequest,
    actorId: string,
  ): Promise<Run> {
    if (!this.assetReviews || !this.runControl) {
      throw new Error("Model asset reviews are not configured");
    }
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const assetId = z.uuid().parse(rawAssetId);
    const request = AssetReviewRequestSchema.parse(rawRequest);
    const application = await this.requireApplication(applicationId);
    if (application.status !== "active") {
      throw new AssetReviewConflictError(
        "Model content review requires an active application",
      );
    }
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);
    const context = await this.assetReviews.loadContext(applicationId, assetId);
    if (!context) {
      throw new AssetReviewNotFoundError(
        "Asset does not exist in the requested application",
      );
    }
    const subject = {
      channel: context.asset.channel,
      locale: request.locale,
      title: context.asset.title,
      content: context.asset.content,
      callToAction: context.asset.callToAction,
      risk: context.asset.risk,
    } as const;
    const citations = contentEvidenceCitations(subject);
    const knownEvidenceIds = await this.assetReviews.knownEvidenceIds(
      applicationId,
      citations,
    );
    const evaluation = evaluateContentReview({
      policy: context.configuration.contentReviewPolicy,
      subject,
      knownEvidenceIds,
    });
    if (evaluation.verdict !== "passed") {
      throw new AssetReviewConflictError(
        "Deterministic content review must pass before model critique",
      );
    }
    const modelEvidenceIds = await this.assetReviews.modelEvidenceIds(
      applicationId,
      evaluation.citedEvidenceIds,
    );
    if (evaluation.citedEvidenceIds.some((id) => !modelEvidenceIds.has(id))) {
      throw new AssetReviewConflictError(
        "Content cites evidence that is not available to the model reviewer",
      );
    }
    const role =
      marketingRolePackRegistry.requireCapability("marketing.quality");
    const run = await this.runControl.create({
      companyId,
      applicationId,
      role: role.id,
      roleRevision: role.revision,
      capability: "marketing.quality",
      input: {
        requestId: request.requestId,
        assetId,
        contentSha256: context.asset.contentSha256,
        policyRevision: evaluation.policyRevision,
        locale: request.locale,
        policy: evaluation.policy,
        asset: {
          channel: context.asset.channel,
          title: context.asset.title,
          content: context.asset.content,
          callToAction: context.asset.callToAction,
          risk: context.asset.risk,
        },
        deterministicIssues: evaluation.issues,
        evidenceIds: evaluation.citedEvidenceIds,
      },
      recipient: "worker",
      idempotencyKey: `asset-quality:${assetId}:${request.requestId}`,
      requestedBy: { kind: "human", id: actorId },
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
      parentRunId: null,
      deadline: null,
    });
    await this.audit({
      eventType: "asset.model_review.queued",
      message: "Independent model content review queued",
      companyId,
      applicationId,
      runId: run.id,
      actor: { kind: "human", id: actorId },
      metadata: {
        assetId,
        requestId: request.requestId,
        contentSha256: context.asset.contentSha256,
        policyRevision: evaluation.policyRevision,
        evidenceIds: evaluation.citedEvidenceIds,
        roleRevision: role.revision,
      },
    });
    return run;
  }
}
