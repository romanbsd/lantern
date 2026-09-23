import type { ExternalAction } from "@lantern/company-model";
import type { AuditRecorder } from "@lantern/observability";
import type { Sql } from "postgres";
import type { ExternalActionCommandStore } from "./operator-command-types.js";

/**
 * Short-circuit an identical idempotent replay before mutable connection
 * checks. Returns the stored action when `isSameRequest` accepts it, else null.
 */
export async function findExternalActionReplay(options: {
  externalActions: Pick<ExternalActionCommandStore, "findByIdempotencyKey">;
  applicationId: string;
  capability: string;
  idempotencyKey: string;
  isSameRequest: (candidate: ExternalAction) => boolean;
}): Promise<ExternalAction | null> {
  const existing = await options.externalActions.findByIdempotencyKey(
    options.applicationId,
    options.capability,
    options.idempotencyKey,
  );
  if (existing && options.isSameRequest(existing)) {
    return existing;
  }
  return null;
}

/**
 * Persist a new external action and optionally write one audit event.
 * Callers own gates, digests, and action construction.
 */
export async function proposeAndAuditExternalAction(options: {
  externalActions: Pick<ExternalActionCommandStore, "propose">;
  audit: AuditRecorder;
  action: ExternalAction;
  notBefore?: string | null;
  guard?: (transaction: Sql) => Promise<void>;
  /**
   * When false, skip the audit write (caller audits conditionally, e.g. social
   * publication only audits a newly inserted action).
   */
  writeAudit?: boolean;
  auditEventType: string;
  auditMessage: string;
  companyId: string;
  applicationId: string;
  actorId: string;
  auditMetadata: (action: ExternalAction) => Record<string, unknown>;
}): Promise<ExternalAction> {
  const stored =
    options.guard !== undefined
      ? await options.externalActions.propose(
          options.action,
          options.notBefore ?? null,
          options.guard,
        )
      : options.notBefore !== undefined
        ? await options.externalActions.propose(
            options.action,
            options.notBefore,
          )
        : await options.externalActions.propose(options.action);
  if (options.writeAudit !== false) {
    await options.audit({
      eventType: options.auditEventType,
      message: options.auditMessage,
      companyId: options.companyId,
      applicationId: options.applicationId,
      actor: { kind: "human", id: options.actorId },
      metadata: options.auditMetadata(stored),
    });
  }
  return stored;
}
