import {
  CapabilityAutonomyPolicyRevisionSchema,
  CapabilityKillControlSchema,
  CapabilityKillResultSchema,
  PolicyActivationResultSchema,
  PolicyDraftResultSchema,
  PolicyRetirementResultSchema,
  type CapabilityAutonomyActor,
  type CapabilityAutonomyPolicyBody,
  type CapabilityAutonomyPolicyRevision,
  type CapabilityKillControl,
  type AutonomyRollingSpendSnapshot,
  type AutonomyLedgerDiagnostic,
  type AutonomyEvidenceSnapshot,
} from "@lantern/contracts";
import { capabilityAutonomyAuthorityIncreases } from "@lantern/core";
import type { Sql, TransactionSql } from "postgres";
import { readBilledToolRollingSpend } from "./billed-tool-rolling-spend.js";
import { readAutonomyEvidenceSnapshot } from "./autonomy-evidence.js";

type CapabilityAutonomyReadOptions = {
  asOf: string;
  draftRevisionId?: string;
  excludeReservationId?: string;
  evidenceIds?: readonly string[];
};

/**
 * Internal shared read. Callers must use a repeatable-read snapshot for previews,
 * or hold the tuple/pause and all relevant control/ledger locks for admission.
 * A plain read-committed transaction alone cannot provide a consistent decision.
 */
export async function readCapabilityAutonomyContext(
  transaction: TransactionSql,
  applicationId: string,
  capability: string,
  actionType: string,
  accounting?: CapabilityAutonomyReadOptions,
): Promise<CapabilityAutonomyEvaluationContext | null> {
  // application_controls is keyed by application, so this is one row.
  const [controls] = await transaction<{ external_actions_enabled: boolean }[]>`
          SELECT coalesce(c.external_actions_enabled, false) AS external_actions_enabled
          FROM applications a
          LEFT JOIN application_controls c ON c.application_id = a.id
          WHERE a.id = ${applicationId}
        `;
  if (!controls) return null;
  const [kill] = await transaction<KillRow[]>`
          SELECT * FROM capability_autonomy_kill_controls
          WHERE application_id = ${applicationId} AND capability = ${capability}
        `;
  const rows = await transaction<RevisionRow[]>`
          SELECT r.* FROM capability_autonomy_policy_revisions r
          WHERE r.application_id = ${applicationId}
            AND r.capability = ${capability} AND r.action_type = ${actionType}
            AND r.status = 'active'
          ORDER BY r.version
        `;
  const activeRevisions = rows.map(mapRevision);
  const accountingRevisions = [...activeRevisions];
  if (accounting?.draftRevisionId) {
    const [draft] = await transaction<RevisionRow[]>`
            SELECT * FROM capability_autonomy_policy_revisions
            WHERE application_id = ${applicationId} AND id = ${accounting.draftRevisionId}
              AND capability = ${capability} AND action_type = ${actionType}
              AND status = 'draft'
          `;
    if (draft) accountingRevisions.push(mapRevision(draft));
  }
  const rollingSpendSnapshots: AutonomyRollingSpendSnapshot[] = [];
  const ledgerDiagnostics: AutonomyLedgerDiagnostic[] = [];
  if (accounting) {
    for (const revision of accountingRevisions) {
      const { snapshot, diagnostic } = await readBilledToolRollingSpend(
        transaction,
        revision,
        accounting.asOf,
        accounting.excludeReservationId,
      );
      if (snapshot) rollingSpendSnapshots.push(snapshot);
      if (diagnostic) ledgerDiagnostics.push(diagnostic);
    }
  }
  return {
    externalActionsEnabled: controls.external_actions_enabled,
    capabilityKilled: kill?.killed ?? false,
    killControl: kill ? mapKill(kill) : null,
    activeRevisions,
    ...(accounting ? { rollingSpendSnapshots, ledgerDiagnostics } : {}),
    ...(accounting?.evidenceIds
      ? {
          evidenceSnapshot: await readAutonomyEvidenceSnapshot(
            transaction,
            applicationId,
            capability,
            actionType,
            accounting.asOf,
            accounting.evidenceIds,
          ),
        }
      : {}),
  };
}

export class CapabilityAutonomyNotFoundError extends Error {
  override readonly name = "CapabilityAutonomyNotFoundError";
}

export class CapabilityAutonomyRequestConflictError extends Error {
  override readonly name = "CapabilityAutonomyRequestConflictError";
}

/** The caller's expected active revision is no longer current. */
export class CapabilityAutonomyStaleRevisionError extends Error {
  override readonly name = "CapabilityAutonomyStaleRevisionError";

  constructor(readonly currentActiveRevisionId: string | null) {
    super("Expected active revision is stale");
  }
}

export class CapabilityAutonomyTransitionError extends Error {
  override readonly name = "CapabilityAutonomyTransitionError";

  constructor(
    readonly reason:
      "revision_not_draft" | "revision_expired" | "revision_already_retired",
  ) {
    super(`Capability autonomy transition refused: ${reason}`);
  }
}

/** Increased authority requires an authenticated human. */
export class CapabilityAutonomyAuthorityError extends Error {
  override readonly name = "CapabilityAutonomyAuthorityError";

  constructor(readonly increases: readonly string[]) {
    super("Only an authenticated human may increase capability authority");
  }
}

export class CapabilityAutonomyStaleKillControlError extends Error {
  override readonly name = "CapabilityAutonomyStaleKillControlError";
  constructor(readonly currentKillRequestId: string | null) {
    super("Capability pause changed since it was reviewed");
  }
}

type CommandBase = {
  applicationId: string;
  requestId: string;
  requestSha256: string;
  actor: CapabilityAutonomyActor;
  reason: string;
  now: string;
};

export type CreatePolicyDraftCommand = CommandBase & {
  id: string;
  policy: CapabilityAutonomyPolicyBody;
  policySha256: string;
};

export type ActivatePolicyRevisionCommand = CommandBase & {
  revisionId: string;
  expectedActiveRevisionId: string | null;
};

export type RetirePolicyRevisionCommand = CommandBase & { revisionId: string };

export type SetCapabilityKillCommand = CommandBase & {
  capability: string;
  killed: boolean;
  expectedKillRequestId?: string | null;
};

export type ActivationResult = {
  revision: CapabilityAutonomyPolicyRevision;
  supersededRevisionId: string | null;
  authorityIncreases: readonly string[];
};

export type CapabilityAutonomyEvaluationContext = {
  evidenceSnapshot?: AutonomyEvidenceSnapshot;
  externalActionsEnabled: boolean;
  capabilityKilled: boolean;
  killControl: CapabilityKillControl | null;
  activeRevisions: readonly CapabilityAutonomyPolicyRevision[];
  rollingSpendSnapshots?: readonly AutonomyRollingSpendSnapshot[];
  ledgerDiagnostics?: readonly AutonomyLedgerDiagnostic[];
};

type CommandKind = "create_draft" | "activate" | "retire" | "set_kill";

type RevisionRow = {
  application_id: string;
  id: string;
  version: number;
  status: string;
  policy: unknown;
  policy_sha256: string;
  request_id: string;
  request_sha256: string;
  supersedes_revision_id: string | null;
  created_by_kind: string;
  created_by: string;
  creation_reason: string;
  created_at: Date;
  activated_by_kind: string | null;
  activated_by: string | null;
  activation_reason: string | null;
  activated_at: Date | null;
  retired_by_kind: string | null;
  retired_by: string | null;
  retirement_reason: string | null;
  retired_at: Date | null;
};

const actorOf = (kind: string | null, id: string | null) =>
  kind && id ? { kind, id } : null;

function mapRevision(row: RevisionRow): CapabilityAutonomyPolicyRevision {
  return CapabilityAutonomyPolicyRevisionSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    version: row.version,
    status: row.status,
    policy: row.policy,
    policySha256: row.policy_sha256,
    requestId: row.request_id,
    requestSha256: row.request_sha256,
    supersedesRevisionId: row.supersedes_revision_id,
    createdBy: actorOf(row.created_by_kind, row.created_by),
    creationReason: row.creation_reason,
    createdAt: row.created_at.toISOString(),
    activatedBy: actorOf(row.activated_by_kind, row.activated_by),
    activationReason: row.activation_reason,
    activatedAt: row.activated_at?.toISOString() ?? null,
    retiredBy: actorOf(row.retired_by_kind, row.retired_by),
    retirementReason: row.retirement_reason,
    retiredAt: row.retired_at?.toISOString() ?? null,
  });
}

type KillRow = {
  application_id: string;
  capability: string;
  killed: boolean;
  reason: string;
  actor_kind: string;
  actor_id: string;
  request_id: string;
  created_at: Date;
  updated_at: Date;
};

function mapKill(row: KillRow): CapabilityKillControl {
  return CapabilityKillControlSchema.parse({
    applicationId: row.application_id,
    capability: row.capability,
    killed: row.killed,
    reason: row.reason,
    actor: { kind: row.actor_kind, id: row.actor_id },
    requestId: row.request_id,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

export class PostgresCapabilityAutonomyStore {
  constructor(private readonly sql: Sql) {}

  createDraft(input: CreatePolicyDraftCommand) {
    return this.command(
      input,
      "create_draft",
      PolicyDraftResultSchema,
      async (transaction) => {
        const { capability, actionType } = input.policy;
        await lockTuple(
          transaction,
          input.applicationId,
          capability,
          actionType,
        );
        const [next] = await transaction<{ version: number }[]>`
        SELECT COALESCE(max(version), 0) + 1 AS version
        FROM capability_autonomy_policy_revisions
        WHERE application_id = ${input.applicationId}
          AND capability = ${capability} AND action_type = ${actionType}
      `;
        if (!next) throw new Error("Revision version query returned no row");
        await transaction`
        INSERT INTO capability_autonomy_policy_revisions (
          application_id, id, capability, action_type, version, status,
          autonomy_level, max_risk_class, reversible_only,
          max_spend_per_action_micros, effective_from, expires_at, policy,
          policy_sha256, request_id, request_sha256, created_by_kind,
          created_by, creation_reason, created_at
        ) VALUES (
          ${input.applicationId}, ${input.id}, ${capability}, ${actionType},
          ${next.version}, 'draft', ${input.policy.autonomyLevel},
          ${input.policy.maxRiskClass}, ${input.policy.reversibleOnly},
          ${input.policy.maxSpendPerActionMicros}, ${input.policy.effectiveFrom},
          ${input.policy.expiresAt}, ${transaction.json(input.policy)},
          ${input.policySha256}, ${input.requestId}, ${input.requestSha256},
          ${input.actor.kind},
          ${input.actor.id}, ${input.reason}, ${input.now}
        )
      `;
        return { revision: await revisionFor(transaction, input) };
      },
    );
  }

  activate(input: ActivatePolicyRevisionCommand) {
    return this.command(
      input,
      "activate",
      PolicyActivationResultSchema,
      async (transaction): Promise<ActivationResult> => {
        const target = await lockedRevision(transaction, input);
        const current = await activeRevision(
          transaction,
          input.applicationId,
          target.policy.capability,
          target.policy.actionType,
        );
        if ((current?.id ?? null) !== input.expectedActiveRevisionId)
          throw new CapabilityAutonomyStaleRevisionError(current?.id ?? null);
        if (target.status !== "draft")
          throw new CapabilityAutonomyTransitionError("revision_not_draft");
        if (Date.parse(target.policy.expiresAt) <= Date.parse(input.now))
          throw new CapabilityAutonomyTransitionError("revision_expired");
        const authorityIncreases = capabilityAutonomyAuthorityIncreases(
          current?.policy ?? null,
          target.policy,
        );
        if (authorityIncreases.length > 0 && input.actor.kind !== "human")
          throw new CapabilityAutonomyAuthorityError(authorityIncreases);
        if (current) await retireRow(transaction, input, current.id);
        await transaction`
          UPDATE capability_autonomy_policy_revisions
          SET status = 'active',
              supersedes_revision_id = ${current?.id ?? null},
              activated_by_kind = ${input.actor.kind},
              activated_by = ${input.actor.id},
              activation_reason = ${input.reason},
              activated_at = ${input.now}
          WHERE application_id = ${input.applicationId}
            AND id = ${input.revisionId}
        `;
        return {
          revision: await revisionFor(transaction, {
            applicationId: input.applicationId,
            id: input.revisionId,
          }),
          supersededRevisionId: current?.id ?? null,
          authorityIncreases,
        };
      },
    );
  }

  /** Retirement only removes authority, so any actor may do it at once. */
  retire(input: RetirePolicyRevisionCommand) {
    return this.command(
      input,
      "retire",
      PolicyRetirementResultSchema,
      async (transaction) => {
        const target = await lockedRevision(transaction, input);
        if (target.status === "retired")
          throw new CapabilityAutonomyTransitionError(
            "revision_already_retired",
          );
        await retireRow(transaction, input, target.id);
        return {
          revision: await revisionFor(transaction, {
            applicationId: input.applicationId,
            id: input.revisionId,
          }),
          previousStatus: target.status,
        };
      },
    );
  }

  /** Killing is immediate for any actor; re-enabling needs a human. */
  setKill(input: SetCapabilityKillCommand) {
    return this.command(
      input,
      "set_kill",
      CapabilityKillResultSchema,
      async (transaction) => {
        if (!input.killed && input.actor.kind !== "human")
          throw new CapabilityAutonomyAuthorityError(["capability_enabled"]);
        // Serialize every change, including first inserts, before reading the row.
        // Only resumes compare the reviewed pause; safety downgrades stay immediate.
        await lockKill(transaction, input.applicationId, input.capability);
        if (!input.killed) {
          const [current] = await transaction<{ request_id: string }[]>`
            SELECT request_id FROM capability_autonomy_kill_controls
             WHERE application_id = ${input.applicationId} AND capability = ${input.capability}
             FOR UPDATE
          `;
          const currentRequestId = current?.request_id ?? null;
          if (input.expectedKillRequestId !== currentRequestId)
            throw new CapabilityAutonomyStaleKillControlError(currentRequestId);
        }
        const [row] = await transaction<KillRow[]>`
        INSERT INTO capability_autonomy_kill_controls (
          application_id, capability, killed, reason, actor_kind, actor_id,
          request_id, created_at, updated_at
        ) VALUES (
          ${input.applicationId}, ${input.capability}, ${input.killed},
          ${input.reason}, ${input.actor.kind}, ${input.actor.id},
          ${input.requestId}, ${input.now}, ${input.now}
        )
        ON CONFLICT (application_id, capability) DO UPDATE SET
          killed = EXCLUDED.killed,
          reason = EXCLUDED.reason,
          actor_kind = EXCLUDED.actor_kind,
          actor_id = EXCLUDED.actor_id,
          request_id = EXCLUDED.request_id,
          updated_at = EXCLUDED.updated_at
        RETURNING *
      `;
        if (!row) throw new Error("Kill control upsert returned no row");
        return { control: mapKill(row) };
      },
    );
  }

  /** Null when the application does not exist. */
  async evaluationContext(
    applicationId: string,
    capability: string,
    actionType: string,
    accounting?: CapabilityAutonomyReadOptions,
  ): Promise<CapabilityAutonomyEvaluationContext | null> {
    return this.sql.begin(
      "isolation level repeatable read read only",
      (transaction) =>
        readCapabilityAutonomyContext(
          transaction,
          applicationId,
          capability,
          actionType,
          accounting,
        ),
    );
  }

  async getRevision(applicationId: string, id: string) {
    const [row] = await this.sql<RevisionRow[]>`
      SELECT r.* FROM capability_autonomy_policy_revisions r
      WHERE r.application_id = ${applicationId} AND r.id = ${id}
    `;
    return row ? mapRevision(row) : null;
  }

  async listRevisions(
    applicationId: string,
    capability: string,
    actionType: string,
    limit: number,
  ) {
    const rows = await this.sql<RevisionRow[]>`
      SELECT r.* FROM capability_autonomy_policy_revisions r
      WHERE r.application_id = ${applicationId}
        AND r.capability = ${capability} AND r.action_type = ${actionType}
      ORDER BY r.version DESC
      LIMIT ${limit}
    `;
    return rows.map(mapRevision);
  }

  async applicationExists(applicationId: string) {
    const rows = await this.sql`
      SELECT 1 FROM applications WHERE id = ${applicationId}
    `;
    return rows.length > 0;
  }

  /**
   * Idempotency envelope: an identical retry returns the stored original
   * result; the same request id with different content or command fails.
   * Failed work rolls back and records nothing, so it may be retried.
   */
  private command<T>(
    input: CommandBase,
    command: CommandKind,
    // Fresh and replayed results pass the same contract check, so nothing
    // is stored that a retry could not replay.
    resultSchema: { parse(value: unknown): T },
    work: (transaction: TransactionSql) => Promise<T>,
  ): Promise<{ result: T; replayed: boolean }> {
    return this.sql.begin(async (transaction) => {
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${input.applicationId}:capability-autonomy-request:${input.requestId}`}, 0)
        )
      `;
      const [prior] = await transaction<
        { request_sha256: string; command: string; result: unknown }[]
      >`
        SELECT request_sha256, command, result FROM capability_autonomy_commands
        WHERE application_id = ${input.applicationId}
          AND request_id = ${input.requestId}
      `;
      if (prior) {
        if (
          prior.request_sha256 !== input.requestSha256 ||
          prior.command !== command
        )
          throw new CapabilityAutonomyRequestConflictError(
            "Request id is already attached to different content",
          );
        return { result: resultSchema.parse(prior.result), replayed: true };
      }
      const [application] = await transaction`
        SELECT 1 FROM applications WHERE id = ${input.applicationId}
      `;
      if (!application)
        throw new CapabilityAutonomyNotFoundError("Application was not found");
      // Revision/kill rows cite this command through deferred foreign keys,
      // so the command row can carry the finished result.
      const result = resultSchema.parse(await work(transaction));
      await transaction`
        INSERT INTO capability_autonomy_commands (
          application_id, request_id, request_sha256, command, actor_kind,
          actor_id, result, created_at
        ) VALUES (
          ${input.applicationId}, ${input.requestId}, ${input.requestSha256},
          ${command}, ${input.actor.kind}, ${input.actor.id},
          ${transaction.json(result as never)}, ${input.now}
        )
      `;
      return { result, replayed: false };
    });
  }
}

export async function lockKill(
  transaction: TransactionSql,
  applicationId: string,
  capability: string,
) {
  await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${`${applicationId}:capability-autonomy-kill:${capability}`}, 0))`;
}

export async function lockTuple(
  transaction: TransactionSql,
  applicationId: string,
  capability: string,
  actionType: string,
) {
  await transaction`
    SELECT pg_advisory_xact_lock(
      hashtextextended(${`${applicationId}:capability-autonomy:${capability}:${actionType}`}, 0)
    )
  `;
}

async function lockedRevision(
  transaction: TransactionSql,
  input: { applicationId: string; revisionId: string },
) {
  const [tuple] = await transaction<
    { capability: string; action_type: string }[]
  >`
    SELECT capability, action_type FROM capability_autonomy_policy_revisions
    WHERE application_id = ${input.applicationId} AND id = ${input.revisionId}
  `;
  if (!tuple)
    throw new CapabilityAutonomyNotFoundError("Policy revision was not found");
  await lockTuple(
    transaction,
    input.applicationId,
    tuple.capability,
    tuple.action_type,
  );
  // Re-read under the tuple lock so status reflects any committed winner.
  return revisionFor(transaction, {
    applicationId: input.applicationId,
    id: input.revisionId,
  });
}

async function activeRevision(
  transaction: TransactionSql,
  applicationId: string,
  capability: string,
  actionType: string,
) {
  const [row] = await transaction<RevisionRow[]>`
    SELECT r.* FROM capability_autonomy_policy_revisions r
    WHERE r.application_id = ${applicationId}
      AND r.capability = ${capability} AND r.action_type = ${actionType}
      AND r.status = 'active'
  `;
  return row ? mapRevision(row) : null;
}

async function retireRow(
  transaction: TransactionSql,
  input: CommandBase,
  revisionId: string,
) {
  await transaction`
    UPDATE capability_autonomy_policy_revisions
    SET status = 'retired',
        retired_by_kind = ${input.actor.kind},
        retired_by = ${input.actor.id},
        retirement_reason = ${input.reason},
        retired_at = ${input.now}
    WHERE application_id = ${input.applicationId} AND id = ${revisionId}
  `;
}

async function revisionFor(
  transaction: TransactionSql,
  input: { applicationId: string; id: string },
) {
  const [row] = await transaction<RevisionRow[]>`
    SELECT * FROM capability_autonomy_policy_revisions
    WHERE application_id = ${input.applicationId} AND id = ${input.id}
  `;
  if (!row)
    throw new CapabilityAutonomyNotFoundError("Policy revision was not found");
  return mapRevision(row);
}
