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
      // Confirm every successful logical operation, including recovery from an
      // earlier post-commit audit failure. Canonical evidence/event is written
      // once; confirmation logs may repeat and carry a stable deduplication key.
      eventType: "social_publication.recovery_attribution.confirmed",
      level: "info",
      message:
        "Operator confirmed a recovery attribution receipt without changing action state or execution permissions",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId: input.actionId,
        observationId: input.observationId,
        dispatchGapId: input.dispatchGapId ?? null,
        diagnosticOnly: input.dispatchGapId !== undefined,
        requestId: input.requestId,
        evidenceId: result.evidenceId,
        deduplicationKey: `${applicationId}:${result.evidenceId}`,
        judgmentRecordedAt: result.recordedAt,
        confirmationOnly: true,
        actionMaterialized: false,
      },
    });
    return result;
  }
}
