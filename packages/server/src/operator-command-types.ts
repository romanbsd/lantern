import type { ExternalAction } from "@lantern/company-model";
import type { CustomerVoicePrivacyRequest } from "@lantern/contracts";
import type {
  CustomerVoicePrivacyResult,
  ExternalActionApproval,
} from "@lantern/db";
import type { Sql, TransactionSql } from "postgres";

export interface ExternalActionCommandStore {
  propose(
    action: ExternalAction,
    notBefore?: string | null,
    /**
     * Runs inside the proposal's transaction, before the row is written, so a
     * state the caller checked cannot change between its check and the
     * proposal becoming durable. Throwing refuses the proposal.
     */
    guard?: (transaction: Sql) => Promise<void>,
  ): Promise<ExternalAction>;
  findByIdempotencyKey(
    applicationId: string,
    actionType: string,
    idempotencyKey: string,
  ): Promise<ExternalAction | null>;
  list(applicationId: string): Promise<readonly ExternalAction[]>;
  pendingApprovals(
    applicationId: string,
  ): Promise<readonly ExternalActionApproval[]>;
  resolve(
    applicationId: string,
    actionId: string,
    status: "approved" | "rejected",
    actorId: string,
    reason: string | null,
    onResolved?: (
      transaction: TransactionSql,
      action: ExternalAction,
      status: "approved" | "rejected",
    ) => Promise<void>,
    /**
     * Trusted internal callback; never derived from HTTP input. Runs after an
     * unlocked preload and before the resolver-owned action-row lock, so
     * ordered policy and intent locks must be acquired here. Its mapped action
     * graph is deeply frozen at runtime and typed read-only; it is a guard, not
     * an action writer. Throwing rolls back resolution. Required
     * for GitHub issue approvals and invoked for rejections too; callers must
     * not impose current approval-authority policy on rejection, which must
     * remain available when the stored request digest is stale. The
     * resolver owns the action lock/update; `onResolved` runs after the update
     * inside the same transaction.
     */
    beforeResolve?: (
      transaction: TransactionSql,
      action: Readonly<ExternalAction>,
      status: "approved" | "rejected",
    ) => Promise<void>,
  ): Promise<ExternalAction>;
}

export interface MemoryProjectionCommands {
  status(applicationId: string): Promise<unknown>;
  retry(applicationId: string): Promise<unknown>;
  rebuild(applicationId: string): Promise<unknown>;
}

export interface CustomerVoicePrivacyCommands {
  requestPrivacyAction(input: {
    companyId: string;
    applicationId: string;
    request: CustomerVoicePrivacyRequest;
    requestedBy: string;
  }): Promise<CustomerVoicePrivacyResult>;
}
