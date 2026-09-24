import type { CapabilityAutonomyActor } from "@lantern/contracts";
import type { PostgresCapabilityReliabilityStore } from "@lantern/db";
import {
  normalizeError,
  type AuditRecorder,
  type LanternLogger,
  type OperationalAlertRecorder,
} from "@lantern/observability";
import type { CapabilityAutonomyService } from "./capability-autonomy-service.js";
import type { CapabilityReliabilityService } from "./capability-reliability-service.js";

export const capabilityReliabilitySafetyActor: CapabilityAutonomyActor = {
  kind: "service",
  id: "capability-reliability-safety",
};
const UNCLASSIFIED_PREFIX = "capability-reliability:unclassified:";
const LOOKBACK_MS = 7 * 86_400_000;
const LEASE_MS = 300_000;
const BATCH = 50;

/**
 * Polls for critical operational alerts attributed to an exact
 * (application, capability) and kills that capability through the
 * capability-autonomy seam, once per alert occurrence. Resolving the alert
 * never re-enables anything; only a human can, through the autonomy service.
 * Alerts that cannot be attributed raise a classification alert instead of
 * killing a guessed capability.
 */
export class CapabilityReliabilitySafetyProjector {
  private timer: NodeJS.Timeout | undefined;
  private draining = false;

  constructor(
    private readonly store: Pick<
      PostgresCapabilityReliabilityStore,
      | "detectCriticalIncidents"
      | "unclassifiedCriticalAlerts"
      | "claimDueReceipts"
      | "markReceiptApplied"
      | "markReceiptFailed"
    >,
    private readonly autonomy: Pick<CapabilityAutonomyService, "setKill">,
    private readonly reliability: Pick<
      CapabilityReliabilityService,
      "recomputeCapability"
    >,
    private readonly alerts: OperationalAlertRecorder,
    private readonly audit: AuditRecorder,
    private readonly logger: LanternLogger,
    private readonly options: { pollIntervalMs: number },
    private readonly now: () => Date = () => new Date(),
  ) {}

  start(): void {
    const tick = () =>
      void this.drain().catch((error: unknown) => {
        this.logger.error(
          {
            err: normalizeError(error),
            eventType: "capability_reliability.safety_projector_failed",
          },
          "Capability reliability safety projector failed",
        );
      });
    // Apply kills left pending across a restart without waiting a full poll.
    tick();
    this.timer = setInterval(tick, this.options.pollIntervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async drain(): Promise<{
    detected: number;
    applied: number;
    failed: number;
  }> {
    if (this.draining) return { detected: 0, applied: 0, failed: 0 };
    this.draining = true;
    try {
      const now = this.now();
      const since = new Date(now.getTime() - LOOKBACK_MS).toISOString();
      const detected = await this.store.detectCriticalIncidents({
        since,
        now: now.toISOString(),
      });
      for (const receipt of detected)
        this.logger.warn(
          {
            eventType: "capability_reliability.critical_incident_detected",
            applicationId: receipt.applicationId,
            capability: receipt.capability,
            alertId: receipt.alertId,
            alertOccurrence: receipt.alertOccurrence,
            receiptId: receipt.id,
          },
          "Critical incident attributed to a capability",
        );

      const due = await this.store.claimDueReceipts({
        now: now.toISOString(),
        leaseUntil: new Date(now.getTime() + LEASE_MS).toISOString(),
        limit: BATCH,
      });
      const killed: typeof due = [];
      let failed = 0;
      for (const receipt of due) {
        try {
          const kill = await this.autonomy.setKill(
            receipt.applicationId,
            receipt.capability,
            {
              requestId: receipt.killRequestId,
              killed: true,
              reason: `Critical incident ${receipt.alertId} occurrence ${String(receipt.alertOccurrence)} attributed to ${receipt.capability}`,
            },
            capabilityReliabilitySafetyActor,
          );
          await this.store.markReceiptApplied(
            receipt.applicationId,
            receipt.id,
            this.now().toISOString(),
          );
          killed.push(receipt);
          await this.audit({
            eventType: "capability_reliability.safety_downgrade_applied",
            level: "warn",
            message: "Capability killed after an attributed critical incident",
            applicationId: receipt.applicationId,
            actor: capabilityReliabilitySafetyActor,
            requestId: receipt.killRequestId,
            metadata: {
              receiptId: receipt.id,
              capability: receipt.capability,
              alertId: receipt.alertId,
              alertOccurrence: receipt.alertOccurrence,
              killReplayed: kill.replayed,
            },
          });
        } catch (error) {
          failed += 1;
          const attempt = receipt.attemptCount + 1;
          await this.store.markReceiptFailed({
            applicationId: receipt.applicationId,
            id: receipt.id,
            errorCode: error instanceof Error ? error.name : "unknown_error",
            nextAttemptAt: new Date(
              this.now().getTime() +
                Math.min(300_000, 1_000 * 2 ** (attempt - 1)),
            ).toISOString(),
          });
          this.logger.error(
            {
              err: normalizeError(error),
              eventType: "capability_reliability.safety_kill_failed",
              applicationId: receipt.applicationId,
              capability: receipt.capability,
              receiptId: receipt.id,
              attempt,
            },
            "Capability safety kill failed; will retry",
          );
        }
      }
      // Regenerate only after every due kill, so a slow recompute never
      // delays a protective kill. A failure here must not undo a kill; the
      // next operator recompute can regenerate the scorecard.
      for (const receipt of killed) {
        try {
          await this.reliability.recomputeCapability(
            receipt.applicationId,
            receipt.capability,
            receipt.detectedAt,
            capabilityReliabilitySafetyActor,
          );
        } catch (error) {
          this.logger.warn(
            {
              err: normalizeError(error),
              eventType: "capability_reliability.safety_recompute_failed",
              applicationId: receipt.applicationId,
              capability: receipt.capability,
              receiptId: receipt.id,
            },
            "Scorecard regeneration after a safety kill failed",
          );
        }
      }
      // After kills, so a classification-alert failure never delays one.
      await this.reportUnclassified(since);
      return { detected: detected.length, applied: killed.length, failed };
    } finally {
      this.draining = false;
    }
  }

  private async reportUnclassified(since: string) {
    const alerts = await this.store.unclassifiedCriticalAlerts({
      since,
      fingerprintPrefix: UNCLASSIFIED_PREFIX,
      limit: BATCH,
    });
    for (const alert of alerts) {
      await this.alerts.raise({
        fingerprint: `${UNCLASSIFIED_PREFIX}${alert.alertId}:${String(alert.occurrence)}`,
        kind: "capability_reliability.incident_unclassified",
        severity: "error",
        message:
          "Critical alert cannot be attributed to an application and exact capability; no capability was killed. Add applicationId and details.capability to the alert source.",
        ...(alert.applicationId ? { applicationId: alert.applicationId } : {}),
        details: {
          sourceAlertId: alert.alertId,
          sourceKind: alert.kind,
          sourceOccurrence: alert.occurrence,
        },
      });
      this.logger.warn(
        {
          eventType: "capability_reliability.incident_unclassified",
          applicationId: alert.applicationId,
          alertId: alert.alertId,
          alertKind: alert.kind,
        },
        "Critical alert could not be attributed to a capability",
      );
    }
  }
}
