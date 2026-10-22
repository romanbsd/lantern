import {
  BilledToolRecoveryApplicationIdSchema,
  BilledToolRecoveryPreviewInputSchema,
  BilledToolRecoveryPreviewSchema,
  BilledToolRecoveryReceiptSchema,
  BilledToolRecoveryReleaseInputSchema,
  unifapiPublicDataCapability,
  unifapiPublicDataTool,
  type BilledToolRecoveryPreview,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import type { Sql, TransactionSql } from "postgres";
import {
  BilledToolCallConflictError,
  BilledToolCallNotFoundError,
  BilledToolCallStateError,
  PostgresBilledToolCallStore,
} from "./billed-tool-call-store.js";
import { PostgresBudgetStore } from "./budget-store.js";
import { lockWorkspaceSpending } from "./workspace-spending-store.js";

type Snapshot = {
  application_id: string;
  id: string;
  run_id: string;
  tool_id: string;
  request_sha256: string;
  estimated_cost_micros: string;
  budget_reservation_id: string | null;
  state: string;
  outcome_sha256: string | null;
  outcome: unknown;
  ambiguity_reason: string | null;
  updated_at: string;
  reservation_status: string | null;
  reservation_estimate: string | null;
  reservation_run_id: string | null;
  reservation_tool_id: string | null;
  actual_cost_micros: string | null;
  settled_at: string | null;
  attributed_call_id: string | null;
  capability: string | null;
  action_type: string | null;
};

/** Operator-only recovery. Never contacts a provider or grants dispatch authority. */
export class PostgresBilledToolRecoveryStore {
  constructor(private readonly sql: Sql) {}

  async preview(applicationId: string, raw: unknown) {
    const app = BilledToolRecoveryApplicationIdSchema.parse(applicationId);
    const input = BilledToolRecoveryPreviewInputSchema.parse(raw);
    return this.sql.begin(
      "isolation level repeatable read read only",
      async (tx) =>
        evaluateBilledToolRecoverySnapshot(
          await snapshot(tx, app, input.billedToolCallId),
        ),
    );
  }

  async release(applicationId: string, raw: unknown, actorId: string) {
    const app = BilledToolRecoveryApplicationIdSchema.parse(applicationId);
    const input = BilledToolRecoveryReleaseInputSchema.parse(raw);
    // Actor is part of immutable request identity, never supplied by command input.
    BilledToolRecoveryReceiptSchema.shape.actorId.parse(actorId);
    const requestSha256 = canonicalSha256({
      applicationId: app,
      input,
      actorId,
    });
    return this.sql.begin(async (tx) => {
      await lockWorkspaceSpending(tx, app);
      // Same company -> application -> call -> reservation order as dispatch.
      // Inactive applications and terminated Eve sessions may still free unused funds.
      await tx`SELECT id FROM applications WHERE id = ${app} FOR UPDATE`;
      const [prior] = await tx<{ request_sha256: string; receipt: unknown }[]>`
        SELECT request_sha256, receipt FROM billed_tool_recoveries
        WHERE application_id = ${app} AND request_id = ${input.requestId}`;
      if (prior) {
        if (prior.request_sha256 !== requestSha256)
          throw new BilledToolCallConflictError(
            "Recovery request identity was reused",
          );
        const receipt = BilledToolRecoveryReceiptSchema.safeParse(
          prior.receipt,
        );
        if (!receipt.success)
          throw new Error("Stored recovery receipt is invalid", {
            cause: receipt.error,
          });
        return receipt.data;
      }
      await tx`SELECT id FROM billed_tool_calls
        WHERE application_id = ${app} AND id = ${input.billedToolCallId} FOR UPDATE`;
      const current = await snapshot(tx, app, input.billedToolCallId);
      if (current.budget_reservation_id)
        await tx`SELECT id FROM budget_reservations WHERE application_id = ${app}
          AND id = ${current.budget_reservation_id} FOR UPDATE`;
      // Hydrate again after the reservation lock, not from a historical admission.
      const preview = evaluateBilledToolRecoverySnapshot(
        await snapshot(tx, app, input.billedToolCallId),
      );
      if (!preview.eligible || !preview.reservationId)
        throw new BilledToolCallStateError(
          `Recovery refused: ${preview.reasons.join(", ")}`,
        );
      if (preview.snapshotSha256 !== input.expectedSnapshotSha256)
        throw new BilledToolCallConflictError(
          "Recovery preview is stale; preview again",
        );

      const outcome = {
        kind: "release" as const,
        reasonCode: "operator_unexecuted_recovery",
      };
      const calls = new PostgresBilledToolCallStore(this.sql);
      await calls.stageOutcome(
        app,
        input.billedToolCallId,
        canonicalSha256(outcome),
        outcome,
        tx,
      );
      await new PostgresBudgetStore(this.sql).releaseInTransaction(
        tx,
        app,
        preview.reservationId,
      );
      const completed = await calls.finish(app, input.billedToolCallId, tx);
      const receipt = BilledToolRecoveryReceiptSchema.parse({
        applicationId: app,
        billedToolCallId: input.billedToolCallId,
        reservationId: preview.reservationId,
        requestId: input.requestId,
        actorId,
        reason: input.reason,
        releasedEstimateMicros: preview.estimatedCostMicros,
        snapshotSha256: preview.snapshotSha256,
        releasedAt: completed.updatedAt,
        callState: "released",
        reservationStatus: "released",
        dispatchPermissionGranted: false,
      });
      await tx`INSERT INTO billed_tool_recoveries
        (application_id, request_id, billed_tool_call_id, reservation_id, request_sha256, receipt)
        VALUES (${app}, ${input.requestId}, ${input.billedToolCallId},
          ${preview.reservationId}, ${requestSha256}, ${tx.json(receipt)})`;
      return receipt;
    });
  }
}

async function snapshot(
  sql: TransactionSql,
  app: string,
  id: string,
): Promise<Snapshot> {
  const [row] = await readBilledToolRecoverySnapshots(sql, app, [id]);
  if (!row)
    throw new BilledToolCallNotFoundError(
      "Billed tool call not found in application",
    );
  return row;
}

/** Shared bounded hydration for operator preview and the read-only queue. */
export async function readBilledToolRecoverySnapshots(
  sql: TransactionSql,
  app: string,
  ids: readonly string[],
): Promise<Snapshot[]> {
  return sql<Snapshot[]>`
    SELECT c.application_id::text, c.id::text, c.run_id::text, c.tool_id,
      c.request_sha256, c.estimated_cost_micros::text, c.budget_reservation_id::text,
      c.state, c.outcome_sha256, CASE WHEN c.outcome IS NULL THEN NULL ELSE true END AS outcome, c.ambiguity_reason,
      to_char(c.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS updated_at,
      r.status AS reservation_status, r.estimated_cost_micros::text AS reservation_estimate,
      r.agent_run_id::text AS reservation_run_id, r.tool_id AS reservation_tool_id,
      r.actual_cost_micros::text,
      to_char(r.settled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS settled_at,
      a.billed_tool_call_id::text AS attributed_call_id, a.capability, a.action_type
    FROM billed_tool_calls c
    LEFT JOIN budget_reservations r ON r.application_id = c.application_id AND r.id = c.budget_reservation_id
    LEFT JOIN budget_call_attributions a ON a.application_id = c.application_id AND a.reservation_id = r.id
    WHERE c.application_id = ${app} AND c.id = ANY(${sql.array([...ids])}::uuid[])`;
}

export function evaluateBilledToolRecoverySnapshot(
  row: Snapshot,
): BilledToolRecoveryPreview {
  const reasons: BilledToolRecoveryPreview["reasons"] = [];
  if (row.state !== "authorized") reasons.push("call_not_authorized");
  if (
    row.outcome !== null ||
    row.outcome_sha256 !== null ||
    row.ambiguity_reason !== null
  )
    reasons.push("outcome_already_recorded");
  if (row.tool_id !== unifapiPublicDataTool) reasons.push("unsupported_tool");
  if (
    row.attributed_call_id !== row.id ||
    row.capability !== unifapiPublicDataCapability ||
    row.action_type !== "billed_tool_call" ||
    row.reservation_run_id !== row.run_id ||
    row.reservation_tool_id !== row.tool_id ||
    row.reservation_estimate !== row.estimated_cost_micros
  )
    reasons.push("canonical_attribution_missing");
  if (
    !row.budget_reservation_id ||
    row.reservation_status !== "reserved" ||
    row.actual_cost_micros !== null ||
    row.settled_at !== null
  )
    reasons.push("reservation_not_held");
  const result = BilledToolRecoveryPreviewSchema.safeParse({
    applicationId: row.application_id,
    billedToolCallId: row.id,
    reservationId: row.budget_reservation_id,
    callState: row.state,
    estimatedCostMicros: row.estimated_cost_micros,
    eligible: reasons.length === 0,
    reasons,
    snapshotSha256: reasons.length === 0 ? canonicalSha256(row) : null,
    dispatchPermissionGranted: false,
  });
  if (!result.success)
    throw new Error("Stored recovery snapshot is invalid", {
      cause: result.error,
    });
  return result.data;
}
