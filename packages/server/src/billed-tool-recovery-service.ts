import {
  ApplicationIdSchema,
  BilledToolRecoveryPreviewInputSchema,
  BilledToolRecoveryReleaseInputSchema,
} from "@lantern/contracts";
import {
  BilledToolCallConflictError,
  BilledToolCallStateError,
  type PostgresBilledToolRecoveryStore,
} from "@lantern/db";
import { normalizeError, type AuditRecorder } from "@lantern/observability";

/** One operator seam for every transport. Actor comes from authenticated relay. */
export class BilledToolRecoveryService {
  constructor(
    private readonly store: Pick<
      PostgresBilledToolRecoveryStore,
      "preview" | "release"
    >,
    private readonly audit: AuditRecorder,
  ) {}

  async preview(applicationId: string, raw: unknown, actorId: string) {
    const app = ApplicationIdSchema.parse(applicationId);
    const input = BilledToolRecoveryPreviewInputSchema.parse(raw);
    const result = await this.store.preview(app, input);
    await this.audit({
      eventType: "billed_tool.recovery_previewed",
      level: result.eligible ? "info" : "warn",
      message: "Operator previewed unexecuted billed-tool recovery",
      applicationId: app,
      actor: { kind: "human", id: actorId },
      metadata: {
        billedToolCallId: input.billedToolCallId,
        eligible: result.eligible,
        reasons: result.reasons,
      },
    });
    return result;
  }

  async release(applicationId: string, raw: unknown, actorId: string) {
    const app = ApplicationIdSchema.parse(applicationId);
    const input = BilledToolRecoveryReleaseInputSchema.parse(raw);
    try {
      const receipt = await this.store.release(app, input, actorId);
      // The receipt is the transactional durable audit. This searchable audit also
      // dual-writes the operational event; retrying returns the same saved receipt.
      await this.audit({
        eventType: "billed_tool.recovery_released",
        message: "Operator recovered unused billed-tool reservation",
        applicationId: app,
        actor: { kind: "human", id: actorId },
        requestId: input.requestId,
        metadata: {
          billedToolCallId: receipt.billedToolCallId,
          reservationId: receipt.reservationId,
          releasedEstimateMicros: receipt.releasedEstimateMicros,
        },
      });
      return receipt;
    } catch (error) {
      await this.audit({
        eventType: "billed_tool.recovery_failed",
        level:
          error instanceof BilledToolCallConflictError ||
          error instanceof BilledToolCallStateError
            ? "warn"
            : "error",
        message:
          "Operator billed-tool recovery did not return a confirmed receipt",
        applicationId: app,
        actor: { kind: "human", id: actorId },
        requestId: input.requestId,
        metadata: {
          billedToolCallId: input.billedToolCallId,
          err: normalizeError(error),
        },
      });
      throw error;
    }
  }
}
