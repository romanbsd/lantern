import { randomUUID } from "node:crypto";
import {
  AutonomyRollingSpendSnapshotSchema,
  AutonomyLedgerDiagnosticSchema,
  AUTONOMY_LEDGER_BLOCKER_LIMIT,
  type AutonomyLedgerDiagnostic,
  type AutonomyRollingSpendSnapshot,
  type CapabilityAutonomyPolicyRevision,
} from "@lantern/contracts";
import type { TransactionSql } from "postgres";

/** Internal read within the policy transaction; never accepts operator accounting. */
export async function readBilledToolRollingSpend(
  sql: TransactionSql,
  revision: CapabilityAutonomyPolicyRevision,
  asOf: string,
  excludeReservationId?: string,
): Promise<{
  snapshot: AutonomyRollingSpendSnapshot | null;
  diagnostic: AutonomyLedgerDiagnostic | null;
}> {
  const ceiling = revision.policy.rollingSpendCeiling;
  if (!ceiling || revision.policy.actionType !== "billed_tool_call")
    return { snapshot: null, diagnostic: null };
  const windowStart = new Date(
    Date.parse(asOf) - ceiling.periodDays * 86_400_000,
  ).toISOString();
  const [totals] = await sql<
    {
      settled: string;
      outstanding: string;
      blocker_count: string;
      blockers: unknown;
    }[]
  >`
    WITH exposure AS (
      SELECT r.*, a.capability, a.action_type, m.reservation_id AS model_reservation_id,
        (r.status = 'settled' AND r.settled_at >= ${windowStart}::timestamptz
          AND r.settled_at < ${asOf}::timestamptz) AS in_window,
        (r.status = 'reserved' OR r.settled_at >= ${asOf}::timestamptz) AS held
      FROM budget_reservations r
      LEFT JOIN budget_call_attributions a
        ON a.application_id = r.application_id AND a.reservation_id = r.id
      LEFT JOIN budget_model_attributions m
        ON m.application_id = r.application_id AND m.reservation_id = r.id
      WHERE r.application_id = ${revision.applicationId}
        AND (${excludeReservationId ?? null}::uuid IS NULL OR r.id <> ${excludeReservationId ?? null}::uuid)
    ), blocked AS (
      SELECT id, status,
        ((in_window OR held) AND capability IS NULL AND model_reservation_id IS NULL) AS unclassified,
        (status = 'settled' AND (settled_at IS NULL OR actual_cost_micros IS NULL)) AS invalid_settlement
      FROM exposure
      WHERE ((in_window OR held) AND capability IS NULL AND model_reservation_id IS NULL)
        OR (status = 'settled' AND (settled_at IS NULL OR actual_cost_micros IS NULL))
    )
    SELECT
      coalesce(sum(actual_cost_micros) FILTER (WHERE in_window
        AND capability = ${revision.policy.capability}
        AND action_type = 'billed_tool_call'), 0)::text AS settled,
      coalesce(sum(greatest(estimated_cost_micros, coalesce(actual_cost_micros, 0))) FILTER (WHERE held
        AND capability = ${revision.policy.capability}
        AND action_type = 'billed_tool_call'), 0)::text AS outstanding,
      (SELECT count(*)::text FROM blocked) AS blocker_count,
      (SELECT coalesce(jsonb_agg(item ORDER BY id), '[]'::jsonb) FROM (
        SELECT id, jsonb_build_object('reservationId', id, 'status', status,
          'reasons', to_jsonb(array_remove(ARRAY[
            CASE WHEN unclassified THEN 'unclassified_exposure' END,
            CASE WHEN invalid_settlement THEN 'invalid_settlement' END
          ], NULL))) AS item FROM blocked ORDER BY id LIMIT ${AUTONOMY_LEDGER_BLOCKER_LIMIT}
      ) sample) AS blockers
    FROM exposure
  `;
  // An unknown tuple can belong to this capability. Never silently discard it.
  // SQL aggregates normally return one row. A malformed driver/port response
  // must still fail explicitly rather than manufacture complete zero accounting.
  if (!totals) throw new Error("Rolling-spend ledger aggregate unavailable");
  const blockerCount = Number(totals.blocker_count);
  const snapshot = AutonomyRollingSpendSnapshotSchema.safeParse({
    snapshotId: randomUUID(),
    source: "budget_ledger",
    applicationId: revision.applicationId,
    capability: revision.policy.capability,
    actionType: revision.policy.actionType,
    policyRevisionId: revision.id,
    policySha256: revision.policySha256,
    periodDays: ceiling.periodDays,
    windowStart,
    asOf,
    settledSpendMicros: totals.settled,
    outstandingReservedMicros: totals.outstanding,
    ...(excludeReservationId
      ? { excludedReservationId: excludeReservationId }
      : {}),
  });
  // Aggregate numeric values may exceed the canonical int64 money contract.
  let status: AutonomyLedgerDiagnostic["status"] = "complete";
  if (blockerCount > 0) status = "blocked";
  else if (!snapshot.success) status = "out_of_range";
  const diagnostic = AutonomyLedgerDiagnosticSchema.safeParse({
    source: "budget_ledger",
    applicationId: revision.applicationId,
    capability: revision.policy.capability,
    actionType: "billed_tool_call",
    policyRevisionId: revision.id,
    policySha256: revision.policySha256,
    periodDays: ceiling.periodDays,
    windowStart,
    asOf,
    ...(excludeReservationId
      ? { excludedReservationId: excludeReservationId }
      : {}),
    status,
    blockerCount,
    blockers: totals.blockers,
    truncated: blockerCount > AUTONOMY_LEDGER_BLOCKER_LIMIT,
    dispatchPermissionGranted: false,
  });
  if (!diagnostic.success)
    throw new Error("Invalid rolling-spend ledger diagnostic", {
      cause: diagnostic.error,
    });
  return {
    snapshot: blockerCount === 0 && snapshot.success ? snapshot.data : null,
    diagnostic: diagnostic.data,
  };
}
