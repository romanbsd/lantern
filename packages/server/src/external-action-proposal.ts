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
 * Persist a new external action. Callers own gates, digests, and auditing.
 */
export async function proposeExternalAction(options: {
  externalActions: Pick<ExternalActionCommandStore, "propose">;
  action: ExternalAction;
  notBefore?: string | null;
  guard?: (transaction: Sql) => Promise<void>;
}): Promise<ExternalAction> {
  if (options.guard !== undefined) {
    return options.externalActions.propose(
      options.action,
      options.notBefore ?? null,
      options.guard,
    );
  }
  if (options.notBefore !== undefined) {
    return options.externalActions.propose(options.action, options.notBefore);
  }
  return options.externalActions.propose(options.action);
}

/**
 * Persist a new external action and write one audit event.
 * Callers own gates, digests, and action construction.
 */
export async function proposeAndAuditExternalAction(options: {
  externalActions: Pick<ExternalActionCommandStore, "propose">;
  audit: AuditRecorder;
  action: ExternalAction;
  notBefore?: string | null;
  guard?: (transaction: Sql) => Promise<void>;
  auditEventType: string;
  auditMessage: string;
  companyId: string;
  applicationId: string;
  actorId: string;
  auditMetadata: (action: ExternalAction) => Record<string, unknown>;
}): Promise<ExternalAction> {
  const stored = await proposeExternalAction({
    externalActions: options.externalActions,
    action: options.action,
    ...(options.notBefore !== undefined
      ? { notBefore: options.notBefore }
      : {}),
    ...(options.guard !== undefined ? { guard: options.guard } : {}),
  });
  await options.audit({
    eventType: options.auditEventType,
    message: options.auditMessage,
    companyId: options.companyId,
    applicationId: options.applicationId,
    actor: { kind: "human", id: options.actorId },
    metadata: options.auditMetadata(stored),
  });
  return stored;
}
