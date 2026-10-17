import {
  ApplicationIdSchema,
  AppTweakCreditReconciliationInputSchema,
} from "@lantern/contracts";
import {
  AppTweakCreditError,
  type PostgresAppTweakCreditStore,
} from "@lantern/db";
import { normalizeError, type AuditRecorder } from "@lantern/observability";

/** Human accounting attestation only. Never authorizes replay of a paid call. */
export class AppTweakCreditService {
  constructor(
    private readonly store: Pick<PostgresAppTweakCreditStore, "reconcile">,
    private readonly audit: AuditRecorder,
  ) {}

  async reconcile(applicationId: string, raw: unknown, actorId: string) {
    const app = ApplicationIdSchema.parse(applicationId);
    const input = AppTweakCreditReconciliationInputSchema.parse(raw);
    let receipt: Awaited<ReturnType<PostgresAppTweakCreditStore["reconcile"]>>;
    try {
      receipt = await this.store.reconcile(app, input, actorId);
    } catch (error) {
      await this.audit({
        eventType: "apptweak.credit_reconciliation_failed",
        level: error instanceof AppTweakCreditError ? "warn" : "error",
        message:
          "AppTweak credit reconciliation did not return a confirmed receipt",
        applicationId: app,
        actor: { kind: "human", id: actorId },
        requestId: input.requestId,
        metadata: { runId: input.runId, err: normalizeError(error) },
      });
      throw error;
    }
    await this.audit({
      eventType: "apptweak.credits_reconciled",
      level: "warn",
      message:
        "Operator attested AppTweak credit accounting; original call remains non-replayable",
      applicationId: app,
      actor: { kind: "human", id: actorId },
      requestId: input.requestId,
      metadata: {
        runId: input.runId,
        actualCredits: receipt.actualCredits,
        replayed: receipt.replayed,
      },
    });
    return receipt;
  }
}
