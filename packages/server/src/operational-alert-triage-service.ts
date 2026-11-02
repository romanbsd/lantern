import {
  OperationalAlertRecoveryResolveResponseSchema,
  OperationalAlertTriageReadResponseSchema,
  type OperationalAlertRecoveryResolveInput,
} from "@lantern/contracts";
import type { PostgresOperationalAlertTriageStore } from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";

export class OperationalAlertTriageService {
  constructor(
    private readonly store: PostgresOperationalAlertTriageStore,
    private readonly logger: LanternLogger,
  ) {}

  async read(applicationId: string) {
    const [alerts, history] = await Promise.all([
      this.store.list(applicationId),
      this.store.history(applicationId),
    ]);
    const candidates = await Promise.all(
      alerts.map(async (alert) => ({
        alertId: alert.id,
        occurrenceCount: alert.occurrenceCount,
        recoveries:
          alert.status === "open" &&
          alert.kind === "agent_run.permanent_failure"
            ? await this.store.candidates(
                applicationId,
                alert.id,
                alert.occurrenceCount,
              )
            : [],
      })),
    );
    return OperationalAlertTriageReadResponseSchema.parse({
      alerts: alerts.map((alert) => ({
        ...alert,
        firstSeenAt: alert.firstSeenAt.toISOString(),
        lastSeenAt: alert.lastSeenAt.toISOString(),
        resolvedAt: alert.resolvedAt?.toISOString() ?? null,
      })),
      candidates: candidates.map((entry) => ({
        ...entry,
        recoveries: entry.recoveries.map((candidate) => ({
          ...candidate,
          completedAt: candidate.completedAt.toISOString(),
        })),
      })),
      history: history.map((receipt) => ({
        ...receipt,
        occurredAt: receipt.occurredAt.toISOString(),
      })),
    });
  }

  async resolve(
    applicationId: string,
    input: OperationalAlertRecoveryResolveInput,
    actorId: string,
  ) {
    const stored = await this.store.resolve(applicationId, input, actorId);
    const result = OperationalAlertRecoveryResolveResponseSchema.parse({
      ...stored,
      resolvedAt: stored.resolvedAt.toISOString(),
    });
    if (!result.replayed) {
      this.logger.info(
        {
          eventType: "operational_alert.recovery_resolved",
          applicationId,
          actor: { kind: "human", id: actorId },
          alertId: input.alertId,
          recoveryRunId: input.recoveryRunId,
          requestId: input.requestId,
          receiptId: result.receiptId,
        },
        "Operational alert recovery resolved",
      );
    }
    return result;
  }
}
