import {
  ApplicationIdSchema,
  GrowthStageApprovalInputSchema,
  GooglePlayPublicationActionRequestSchema,
  GooglePlayPublicationProposalInputSchema,
  googlePlayListingPublicationCapability,
  type GrowthStageApprovalInput,
  type GrowthStageReview,
} from "@lantern/contracts";
import {
  PostgresGrowthStageStore,
  GrowthStageConflictError,
  PostgresStoreConversionPlanStore,
  PostgresExternalActionStore,
  ExternalActionApprovalStateError,
  PostgresApplicationStore,
  PostgresIntegrationConnectionStore,
  PostgresStoreListingStore,
  canonicalSha256,
  type DatabaseClient,
} from "@lantern/db";
import { deterministicUuid } from "@lantern/core";
import type { AuditActor, AuditRecorder } from "@lantern/observability";
import { proposeGooglePlayPublication } from "./google-play-publication-proposal.js";

type StageActor = AuditActor & { kind: "human" | "service" };

/** One domain entry point for human and policy-authorized automatic stages. */
export class GrowthStageService {
  constructor(
    private readonly db: DatabaseClient,
    private readonly audit: AuditRecorder,
  ) {}

  async approve(
    rawApplicationId: string,
    raw: GrowthStageApprovalInput,
    actor: StageActor,
  ) {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = GrowthStageApprovalInputSchema.parse(raw);
    try {
      const stage = await new PostgresGrowthStageStore(this.db.sql).review(
        applicationId,
      );
      this.assertIdentity(stage, input.stageSha256, actor);
      if (
        stage &&
        (stage.applicationId !== applicationId ||
          stage.proposal?.applicationId !== applicationId ||
          stage.experiment?.applicationId !== applicationId)
      )
        throw new GrowthStageConflictError(
          "The stage is not in the requested application.",
        );
      if (!stage)
        throw new GrowthStageConflictError(
          "The stage was not found in this application.",
        );
      if (
        stage.actionId &&
        [
          "executing",
          "awaiting_publication",
          "observing",
          "completed",
        ].includes(stage.state)
      ) {
        return {
          stageSha256: stage.stageSha256,
          actionId: stage.actionId,
          status: stage.actionStatus,
        };
      }
      this.assertReady(stage);
      const proposal = stage.proposal;
      const experiment = stage.experiment;
      const plan = experiment?.storeConversionPlan;
      if (!proposal || !experiment || !plan || !stage.connectionId)
        throw new GrowthStageConflictError(
          "The stage preparation is incomplete.",
        );
      await this.audit({
        eventType: "growth_stage.approval_requested",
        message: "Exact listing stage approval requested",
        applicationId,
        companyId: stage.companyId,
        actor,
        requestId: input.requestId,
        metadata: {
          stageSha256: input.stageSha256,
          proposalId: proposal.id,
          experimentId: experiment.id,
          planSha256: plan.planSha256,
        },
      });
      // A binding is local, idempotent preparation, not permission to dispatch.
      // If a subsequent step fails, its durable receipt makes the next attempt resumable.
      await new PostgresStoreConversionPlanStore(this.db.sql).bind(
        applicationId,
        experiment.id,
        plan.planSha256,
        {
          type: actor.kind === "human" ? "operator" : "system",
          id: actor.id,
          requestId: deterministicUuid(
            `growth-stage:${input.stageSha256}:bind`,
          ),
        },
        {
          listingProposalId: proposal.id,
          targetContentSha256: proposal.targetContentSha256,
        },
      );
      const actions = new PostgresExternalActionStore(this.db.sql);
      const action = stage.actionId
        ? await actions.get(applicationId, stage.actionId)
        : await proposeGooglePlayPublication(
            {
              applications: new PostgresApplicationStore(this.db.sql),
              connections: new PostgresIntegrationConnectionStore(this.db.sql),
              listings: new PostgresStoreListingStore(this.db.sql),
              actions,
              audit: this.audit,
            },
            applicationId,
            GooglePlayPublicationProposalInputSchema.parse({
              connectionId: stage.connectionId,
              proposalId: proposal.id,
              requestId: `growth-stage:${input.stageSha256}`,
            }),
            actor,
          );
      if (!action)
        throw new GrowthStageConflictError(
          "The staged publication disappeared; refresh before retrying.",
        );
      let approved: typeof action;
      try {
        approved = await actions.resolve(
          applicationId,
          action.id,
          "approved",
          actor.kind === "service" ? `service:${actor.id}` : actor.id,
          `Approved exact growth stage ${input.stageSha256}`,
          undefined,
          async (transaction, lockedAction) => {
            // Serialize configuration/control changes before the resolver takes its action lock.
            await transaction`SELECT id FROM applications WHERE id=${applicationId} FOR UPDATE`;
            const current = await new PostgresGrowthStageStore(
              transaction as unknown as DatabaseClient["sql"],
            ).review(applicationId);
            this.assertIdentity(current, input.stageSha256, actor);
            if (!current)
              throw new GrowthStageConflictError("The stage no longer exists.");
            this.assertReady(current);
            const request = GooglePlayPublicationActionRequestSchema.safeParse(
              lockedAction.request,
            );
            if (
              lockedAction.applicationId !== applicationId ||
              lockedAction.companyId !== current.companyId ||
              lockedAction.capability !==
                googlePlayListingPublicationCapability ||
              !request.success ||
              request.data.connectionId !== current.connectionId ||
              request.data.proposal.id !== proposal.id ||
              request.data.proposal.targetContentSha256 !==
                proposal.targetContentSha256 ||
              canonicalSha256(lockedAction.request) !==
                lockedAction.requestSha256
            )
              throw new GrowthStageConflictError(
                "The exact publication request changed; no approval was granted.",
              );
          },
        );
      } catch (error) {
        if (!(
          error instanceof ExternalActionApprovalStateError ||
          error instanceof GrowthStageConflictError
        ))
          throw error;
        // Another exact approval can win after our initial projection. Reconcile
        // its durable result, never turn a changed/different request into success.
        const [current, stored] = await Promise.all([
          new PostgresGrowthStageStore(this.db.sql).review(applicationId),
          actions.get(applicationId, action.id),
        ]);
        if (
          current?.stageSha256 !== input.stageSha256 ||
          current.actionId !== action.id ||
          stored?.applicationId !== applicationId ||
          stored.companyId !== stage.companyId ||
          stored.requestSha256 !== action.requestSha256 ||
          canonicalSha256(stored.request) !== stored.requestSha256 ||
          !["approved", "executing", "reconciling", "succeeded"].includes(
            stored.status,
          )
        )
          throw error;
        approved = stored;
        await this.audit({
          eventType: "growth_stage.approval_reconciled",
          message:
            "Concurrent exact stage approval already recorded; no new dispatch",
          applicationId,
          companyId: stage.companyId,
          actor,
          requestId: input.requestId,
          metadata: { stageSha256: input.stageSha256, actionId: stored.id },
        });
      }
      await this.audit({
        eventType: "growth_stage.approved",
        message:
          "Listing stage approved; existing worker owns publication and observation",
        applicationId,
        companyId: stage.companyId,
        actor,
        requestId: input.requestId,
        metadata: {
          stageSha256: input.stageSha256,
          proposalId: proposal.id,
          experimentId: experiment.id,
          actionId: approved.id,
          planSha256: plan.planSha256,
          automatic: actor.kind === "service",
        },
      });
      return {
        stageSha256: input.stageSha256,
        actionId: approved.id,
        status: approved.status,
      };
    } catch (error) {
      await this.audit({
        eventType: "growth_stage.approval_refused",
        message: "Growth stage approval did not complete",
        level: error instanceof GrowthStageConflictError ? "warn" : "error",
        applicationId,
        actor,
        requestId: input.requestId,
        metadata: {
          stageSha256: input.stageSha256,
          errorCode: error instanceof Error ? error.name : "unknown",
        },
      });
      throw error;
    }
  }

  async advanceAutomatic(
    applicationId: string,
    expected: { listingProposalId: string; experimentId: string },
  ) {
    const stage = await new PostgresGrowthStageStore(this.db.sql).review(
      applicationId,
    );
    if (
      !stage ||
      stage.requireStageApproval ||
      !stage.stageSha256 ||
      stage.proposal?.id !== expected.listingProposalId ||
      stage.experiment?.id !== expected.experimentId ||
      stage.state !== "awaiting_approval"
    )
      return null;
    return this.approve(
      applicationId,
      {
        stageSha256: stage.stageSha256,
        requestId: deterministicUuid(
          `growth-stage:${stage.stageSha256}:automatic`,
        ),
      },
      { kind: "service", id: "growth-mission" },
    );
  }

  private assertIdentity(
    stage: GrowthStageReview | null,
    expected: string,
    actor: StageActor,
  ) {
    if (stage?.stageSha256 !== expected)
      throw new GrowthStageConflictError(
        "The reviewed stage changed. Refresh the recommendation before approving.",
      );
    if (actor.kind === "service" && stage.requireStageApproval)
      throw new GrowthStageConflictError(
        "This application requires a human stage approval.",
      );
  }
  private assertReady(stage: GrowthStageReview) {
    if (
      stage.state !== "awaiting_approval" ||
      stage.blockers.length ||
      !stage.proposal ||
      !stage.experiment?.storeConversionPlan ||
      !stage.connectionId
    )
      throw new GrowthStageConflictError(
        stage.blockers[0] ?? "This stage is not ready for approval.",
      );
  }
}
