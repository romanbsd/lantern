import {
  ApplicationIdSchema,
  CapabilityAutonomyActorSchema,
  CapabilityActionPreviewSchema,
  ExternalActionAutonomyPreviewInputSchema,
  ExternalActionAutonomyPreviewResultSchema,
  SocialPublicationActionRequestSchema,
  SocialExportPackageRevisionSchema,
  mastodonPublicationCapability,
  mastodonAutonomyProfile,
  mastodonAutonomyActionType,
  type ExternalActionAutonomyPreviewInput,
  type CapabilityAutonomyActor,
} from "@lantern/contracts";
import { canonicalSha256, socialExportPackageSha256 } from "@lantern/core";
import {
  CapabilityAutonomyNotFoundError,
  SocialExportNotFoundError,
  type PostgresExternalActionStore,
  type PostgresSocialExportStore,
} from "@lantern/db";
import { createLogger, type LanternLogger } from "@lantern/observability";
import { z } from "zod";
import { type CapabilityAutonomyService } from "./capability-autonomy-service.js";

export class ExternalActionAutonomyIntegrityError extends Error {
  override readonly name = "ExternalActionAutonomyIntegrityError";
}
export class ExternalActionAutonomyUnsupportedError extends Error {
  override readonly name = "ExternalActionAutonomyUnsupportedError";
}
export class ExternalActionAutonomyConflictError extends Error {
  override readonly name = "ExternalActionAutonomyConflictError";
}

/** A diagnostic profile, deliberately not an execution/approval service. */
export class ExternalActionAutonomyService {
  constructor(
    private readonly actions: Pick<PostgresExternalActionStore, "get">,
    private readonly packages: Pick<PostgresSocialExportStore, "getRevision">,
    private readonly autonomy: Pick<CapabilityAutonomyService, "preview">,
    private readonly logger: LanternLogger = createLogger({
      service: "external-action-autonomy",
    }),
  ) {}

  async preview(
    rawApplicationId: string,
    rawActionId: string,
    raw: ExternalActionAutonomyPreviewInput,
    rawActor: CapabilityAutonomyActor,
  ) {
    const applicationId =
      ApplicationIdSchema.parse(rawApplicationId).toLowerCase();
    const actionId = z.uuid().parse(rawActionId).toLowerCase();
    const input = ExternalActionAutonomyPreviewInputSchema.parse(raw);
    const actor = CapabilityAutonomyActorSchema.parse(rawActor);
    const action = await this.actions.get(applicationId, actionId);
    if (action?.id !== actionId || action.applicationId !== applicationId)
      throw new CapabilityAutonomyNotFoundError(
        "External action was not found",
      );
    if (action.capability !== mastodonPublicationCapability)
      throw new ExternalActionAutonomyUnsupportedError(
        "external_action_profile_unsupported",
      );
    if (action.requestSha256 !== input.expectedRequestSha256)
      throw new ExternalActionAutonomyConflictError(
        "external_action_request_changed",
      );
    if (canonicalSha256(action.request) !== action.requestSha256)
      throw new ExternalActionAutonomyIntegrityError(
        "Canonical external-action request digest mismatch",
      );
    const request = SocialPublicationActionRequestSchema.safeParse(
      action.request,
    );
    if (!request.success)
      throw new ExternalActionAutonomyIntegrityError(
        "Invalid canonical publication request",
      );
    if (request.data.revision.applicationId !== applicationId)
      throw new ExternalActionAutonomyIntegrityError(
        "Canonical publication revision scope mismatch",
      );
    const saved = await this.packages
      .getRevision(
        applicationId,
        request.data.packageId,
        request.data.revision.revision,
      )
      .catch((error: unknown) => {
        if (
          error instanceof SocialExportNotFoundError ||
          error instanceof z.ZodError
        )
          throw new ExternalActionAutonomyIntegrityError(
            "Pinned canonical export revision is missing or invalid",
            { cause: error },
          );
        throw error;
      });
    const revision = SocialExportPackageRevisionSchema.safeParse(saved);
    if (
      !revision.success ||
      revision.data.applicationId !== applicationId ||
      revision.data.packageId !== request.data.packageId ||
      revision.data.revision !== request.data.revision.revision ||
      socialExportPackageSha256(revision.data) !== revision.data.sha256 ||
      canonicalSha256(revision.data) !== canonicalSha256(request.data.revision)
    )
      throw new ExternalActionAutonomyIntegrityError(
        "Canonical export revision identity or digest mismatch",
      );
    const derived = CapabilityActionPreviewSchema.safeParse({
      capability: mastodonPublicationCapability,
      actionType: mastodonAutonomyActionType,
      impactClass: "external_mutation",
      riskClass: 4,
      reversible: false,
      proposedSpendMicros: "0",
      audienceClass: "public",
      evidence: revision.data.sourceEvidenceIds.map((id) => ({ id })),
    });
    if (!derived.success)
      throw new ExternalActionAutonomyIntegrityError(
        "Invalid canonical export evidence references",
      );
    const result = ExternalActionAutonomyPreviewResultSchema.parse({
      applicationId,
      advisoryOnly: true,
      dispatchPermissionGranted: false,
      profile: mastodonAutonomyProfile,
      action: { id: action.id, requestSha256: action.requestSha256 },
      package: {
        id: revision.data.packageId,
        revision: revision.data.revision,
        sha256: revision.data.sha256,
      },
      proposal: derived.data,
      evaluation: await this.autonomy.preview(applicationId, derived.data),
    });
    this.logger[result.evaluation.disposition === "deny" ? "warn" : "info"](
      {
        eventType: "external_action.autonomy_preview_evaluated",
        applicationId,
        companyId: action.companyId,
        actor,
        actionId,
        requestSha256: action.requestSha256,
        profile: result.profile,
        disposition: result.evaluation.disposition,
        reasons: result.evaluation.reasons,
      },
      "Action-bound policy preview evaluated; no dispatch permission granted",
    );
    return result;
  }
}
