import {
  ApplicationIdSchema,
  CapabilityAutonomyActorSchema,
  ExternalActionAutonomyPreviewInputSchema,
  ExternalActionAutonomyPreviewResultSchema,
  mastodonAutonomyProfile,
  type ExternalActionAutonomyPreviewInput,
  type CapabilityAutonomyActor,
} from "@lantern/contracts";
import {
  deriveMastodonAutonomyProfile,
  mastodonAutonomyRequest,
  ExternalActionAutonomyIntegrityError,
} from "@lantern/core";
export {
  ExternalActionAutonomyIntegrityError,
  ExternalActionAutonomyConflictError,
  ExternalActionAutonomyUnsupportedError,
} from "@lantern/core";
import {
  CapabilityAutonomyNotFoundError,
  SocialExportNotFoundError,
  type PostgresExternalActionStore,
  type PostgresSocialExportStore,
} from "@lantern/db";
import { createLogger, type LanternLogger } from "@lantern/observability";
import { z } from "zod";
import { type CapabilityAutonomyService } from "./capability-autonomy-service.js";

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
    const request = mastodonAutonomyRequest(
      applicationId,
      action,
      input.expectedRequestSha256,
    );
    const saved = await this.packages
      .getRevision(applicationId, request.packageId, request.revision.revision)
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
    const { revision, proposal } = deriveMastodonAutonomyProfile(
      applicationId,
      action,
      input.expectedRequestSha256,
      saved,
    );
    const result = ExternalActionAutonomyPreviewResultSchema.parse({
      applicationId,
      advisoryOnly: true,
      dispatchPermissionGranted: false,
      profile: mastodonAutonomyProfile,
      action: { id: action.id, requestSha256: action.requestSha256 },
      package: {
        id: revision.packageId,
        revision: revision.revision,
        sha256: revision.sha256,
      },
      proposal,
      evaluation: await this.autonomy.preview(applicationId, proposal),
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
