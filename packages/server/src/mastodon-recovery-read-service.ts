import {
  ApplicationIdSchema,
  MastodonRecoveryReadInputSchema,
  mastodonRecoveryReadCapability,
} from "@lantern/contracts";
import type { PostgresMastodonDispatchStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { queueCapabilityRunWithoutConnection } from "./capability-run-queue.js";
import type { RunControl } from "./routes/runs.js";
export class MastodonRecoveryReadService {
  constructor(
    private readonly targets: Pick<
      PostgresMastodonDispatchStore,
      "recoveryTarget"
    >,
    private readonly runs: RunControl,
    private readonly audit: AuditRecorder,
  ) {}
  async queue(rawApplicationId: string, rawInput: unknown, actorId: string) {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = MastodonRecoveryReadInputSchema.parse(rawInput);
    const { started } = await this.targets.recoveryTarget(
      applicationId,
      input.actionId,
      input.dispatchStartedId,
      input.dispatchGapId ?? null,
    );
    return queueCapabilityRunWithoutConnection({
      runControl: this.runs,
      audit: this.audit,
      companyId: started.companyId,
      applicationId,
      actorId,
      role: "mastodon-recovery-reader",
      capability: mastodonRecoveryReadCapability,
      input,
      idempotencyKey: `mastodon-recovery:${input.requestId}`,
      auditEventType: "social_publication.recovery_read.queued",
      auditMessage:
        "Operator requested a read-only Mastodon recovery observation",
      auditMetadata: {
        actionId: input.actionId,
        dispatchStartedId: input.dispatchStartedId,
        dispatchGapId: input.dispatchGapId ?? null,
        requestId: input.requestId,
      },
    });
  }
}
