import { CompanySchemaId, companySchemaDocument } from "@lantern/company-model";
import {
  ApplicationIdSchema,
  type OperatorApplication,
  GooglePlayOpenTestingActionRequestSchema,
  googlePlayOpenTestingPromotionCapability,
  GooglePlayReleaseLifecycleObservationRequestSchema,
  GooglePlayReleaseLifecycleCollectionInputSchema,
  type GooglePlayReleaseLifecycleObservationRequest,
  googlePlayReleaseLifecycleCollectionCapability,
} from "@lantern/contracts";
import {
  IntegrationConnectionStateError,
  type ApplicationStore,
  RunScheduleStateError,
  canonicalSha256,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { schemaHash } from "@lantern/agent-runtime";
import { missingApplication } from "./operator-command-helpers.js";
import type { ExternalActionCommandStore } from "./operator-command-types.js";
import type { RunControl } from "./routes/runs.js";

export class GooglePlayReleaseLifecycleCommandService {
  constructor(
    private readonly applications: ApplicationStore,
    private readonly audit: AuditRecorder,
    private readonly externalActions: ExternalActionCommandStore,
    private readonly runControl?: RunControl,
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
  async observeGooglePlayReleaseLifecycle(
    rawApplicationId: string,
    rawInput: GooglePlayReleaseLifecycleObservationRequest,
    actorId: string,
  ) {
    if (!this.runControl) throw new Error("Run control is unavailable");
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input =
      GooglePlayReleaseLifecycleObservationRequestSchema.parse(rawInput);
    const application = await this.requireApplication(applicationId);
    if (application.status !== "active") {
      throw new RunScheduleStateError(
        "Only active applications can observe release lifecycle",
      );
    }
    const actions = await this.externalActions.list(applicationId);
    const promotion = actions.find(
      (candidate) => candidate.id === input.promotionActionId,
    );
    const promotionRequest = GooglePlayOpenTestingActionRequestSchema.safeParse(
      promotion?.request,
    );
    if (!promotion) {
      throw new IntegrationConnectionStateError(
        "Release lifecycle requires an exact reconciled open-testing promotion",
      );
    }
    if (
      promotion.status !== "succeeded" ||
      promotion.capability !== googlePlayOpenTestingPromotionCapability ||
      promotion.requestSha256 !== input.promotionRequestSha256 ||
      !promotionRequest.success ||
      promotionRequest.data.connectionId !== input.connectionId ||
      canonicalSha256(promotionRequest.data) !== promotion.requestSha256
    ) {
      throw new IntegrationConnectionStateError(
        "Release lifecycle requires an exact reconciled open-testing promotion",
      );
    }
    const runInput = GooglePlayReleaseLifecycleCollectionInputSchema.parse({
      connectionId: input.connectionId,
      promotionActionId: input.promotionActionId,
      promotionRequestSha256: input.promotionRequestSha256,
    });
    const run = await this.runControl.create({
      companyId: promotion.companyId,
      applicationId,
      role: "aso-release-manager",
      capability: googlePlayReleaseLifecycleCollectionCapability,
      input: runInput,
      recipient: "worker",
      idempotencyKey: `google-play-lifecycle:${input.requestId}`,
      requestedBy: { kind: "human", id: actorId },
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
      parentRunId: null,
      deadline: null,
    });
    await this.audit({
      eventType: "google_play.release_lifecycle_queued",
      message: "Google Play release lifecycle observation queued",
      companyId: promotion.companyId,
      applicationId,
      runId: run.id,
      actor: { kind: "human", id: actorId },
      metadata: {
        connectionId: input.connectionId,
        promotionActionId: input.promotionActionId,
        promotionRequestSha256: input.promotionRequestSha256,
      },
    });
    return run;
  }
}
