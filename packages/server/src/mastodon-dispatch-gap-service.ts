import {
  ApplicationIdSchema,
  MastodonDispatchGapInputSchema,
} from "@lantern/contracts";
import type { PostgresMastodonDispatchGapStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";

export class MastodonDispatchGapService {
  constructor(
    private readonly store: Pick<
      PostgresMastodonDispatchGapStore,
      "quarantine"
    >,
    private readonly audit: AuditRecorder,
  ) {}
  async quarantine(
    rawApplicationId: string,
    rawInput: unknown,
    actorId: string,
  ) {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = MastodonDispatchGapInputSchema.parse(rawInput);
    const receipt = await this.store.quarantine(applicationId, input, actorId);
    await this.audit({
      eventType: "social_publication.dispatch_gap.confirmed",
      level: "warn",
      message:
        "Operator confirmed local dispatch-gap quarantine; provider outcome remains unknown",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        companyId: receipt.companyId,
        actionId: input.actionId,
        requestId: input.requestId,
        dispatchStartedId: input.dispatchStartedId,
        evidenceId: receipt.evidenceId,
        deduplicationKey: `${applicationId}:${receipt.evidenceId}`,
        confirmationOnly: true,
        expirationBasis: receipt.expirationBasis,
        providerOutcomeKnown: false,
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      },
    });
    return receipt;
  }
}
