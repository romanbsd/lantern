import {
  ApplicationIdSchema,
  MastodonRecoveryAttributionInputSchema,
} from "@lantern/contracts";
import type { PostgresMastodonDispatchStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";

/** Actor identity is supplied by the authenticated operator relay, never the model. */
export class MastodonRecoveryAttributionService {
  constructor(
    private readonly store: Pick<
      PostgresMastodonDispatchStore,
      "recordAttribution"
    >,
    private readonly audit: AuditRecorder,
  ) {}
  async record(rawApplicationId: string, rawInput: unknown, actorId: string) {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = MastodonRecoveryAttributionInputSchema.parse(rawInput);
    const result = await this.store.recordAttribution(
      applicationId,
      input,
      actorId,
    );
    await this.audit({
      eventType: "social_publication.recovery_attribution.recorded",
      level: "info",
      message:
        "Operator recorded a recovery attribution judgment; publishing remains blocked",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId: input.actionId,
        observationId: input.observationId,
        requestId: input.requestId,
        evidenceId: result.evidenceId,
        actionMaterialized: false,
      },
    });
    return result;
  }
}
