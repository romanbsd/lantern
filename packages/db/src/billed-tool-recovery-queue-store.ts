import {
  BilledToolRecoveryApplicationIdSchema,
  BilledToolRecoveryQueueQuerySchema,
  BilledToolRecoveryQueueSchema,
  BilledToolRecoveryQueueItemSchema,
} from "@lantern/contracts";
import type { Sql } from "postgres";
import {
  evaluateBilledToolRecoverySnapshot,
  readBilledToolRecoverySnapshots,
} from "./billed-tool-recovery-store.js";

export class BilledToolRecoveryQueueNotFoundError extends Error {
  override readonly name = "BilledToolRecoveryQueueNotFoundError";
}
type Row = {
  id: string;
  application_id: string;
  run_id: string;
  tool_id: string;
  connection_id: string;
  state: string;
  estimated_cost_micros: string;
  budget_reservation_id: string | null;
  created_at: Date;
  updated_at: Date;
  held_id: string;
  held_estimate: string;
  actual_cost_micros: string | null;
  admission_id: string | null;
  admitted: boolean | null;
  evaluated_at: Date | null;
};

/** API/Payload share one bounded snapshot. No admission is required to discover a hold. */
export class PostgresBilledToolRecoveryQueueStore {
  constructor(private readonly sql: Sql) {}

  async list(rawApplicationId: string, rawQuery: unknown = {}) {
    const applicationId =
      BilledToolRecoveryApplicationIdSchema.parse(rawApplicationId);
    const query = BilledToolRecoveryQueueQuerySchema.parse(rawQuery);
    return this.sql.begin(
      "isolation level repeatable read read only",
      async (tx) => {
        const [app] =
          await tx`SELECT id FROM applications WHERE id = ${applicationId}`;
        if (!app)
          throw new BilledToolRecoveryQueueNotFoundError(
            "Application or cursor not found",
          );
        // Cursor anchors immutable creation order, even if its hold/state changed.
        if (query.cursor) {
          const [cursor] =
            await tx`SELECT id FROM billed_tool_calls WHERE application_id = ${applicationId} AND id = ${query.cursor}`;
          if (!cursor)
            throw new BilledToolRecoveryQueueNotFoundError(
              "Application or cursor not found",
            );
        }
        const rows = await tx<Row[]>`
        SELECT c.id::text, c.application_id::text, c.run_id::text, c.tool_id, c.connection_id::text,
          c.state, c.estimated_cost_micros::text, c.budget_reservation_id::text, c.created_at, c.updated_at,
          r.id::text AS held_id, r.estimated_cost_micros::text AS held_estimate, r.actual_cost_micros::text,
          latest.id::text AS admission_id, latest.admitted, latest.evaluated_at
        FROM billed_tool_calls c
        LEFT JOIN budget_call_attributions a ON a.application_id = c.application_id AND a.billed_tool_call_id = c.id
        JOIN budget_reservations r ON r.application_id = c.application_id
          AND r.id = COALESCE(c.budget_reservation_id, a.reservation_id) AND r.status = 'reserved'
        LEFT JOIN LATERAL (SELECT id, admitted, evaluated_at FROM billed_tool_admissions
          WHERE application_id = c.application_id AND billed_tool_call_id = c.id
          ORDER BY evaluated_at DESC, id DESC LIMIT 1) latest ON true
        WHERE c.application_id = ${applicationId}
          AND c.state IN ('preparing', 'authorized', 'executing', 'settling', 'ambiguous')
          ${query.state ? tx`AND c.state = ${query.state}` : tx``}
          ${
            query.cursor
              ? tx`AND (c.created_at, c.id) >
            (SELECT created_at, id FROM billed_tool_calls WHERE application_id = ${applicationId} AND id = ${query.cursor})`
              : tx``
          }
        ORDER BY c.created_at ASC, c.id ASC LIMIT ${query.limit + 1}`;
        const visible = rows.slice(0, query.limit);
        const snapshots = visible.length
          ? await readBilledToolRecoverySnapshots(
              tx,
              applicationId,
              visible.map((row) => row.id),
            )
          : [];
        const byId = new Map(snapshots.map((row) => [row.id, row]));
        const items = visible.map((row) => {
          const snapshot = byId.get(row.id);
          if (!snapshot) throw new Error("Recovery queue snapshot unavailable");
          const parsed = BilledToolRecoveryQueueItemSchema.safeParse({
            call: {
              id: row.id,
              applicationId: row.application_id,
              runId: row.run_id,
              toolId: row.tool_id,
              connectionId: row.connection_id,
              state: row.state,
              estimatedCostMicros: row.estimated_cost_micros,
              budgetReservationId: row.budget_reservation_id,
              createdAt: row.created_at.toISOString(),
              updatedAt: row.updated_at.toISOString(),
            },
            heldReservation: {
              id: row.held_id,
              status: "reserved",
              estimatedCostMicros: row.held_estimate,
              actualCostMicros: row.actual_cost_micros,
            },
            recovery: evaluateBilledToolRecoverySnapshot(snapshot),
            latestAdmission: row.admission_id
              ? {
                  id: row.admission_id,
                  admitted: row.admitted,
                  evaluatedAt: row.evaluated_at?.toISOString(),
                }
              : null,
          });
          if (!parsed.success)
            throw new Error("Stored recovery queue item is invalid", {
              cause: parsed.error,
            });
          return parsed.data;
        });
        const [clock] = await tx<
          { now: Date }[]
        >`SELECT clock_timestamp() AS now`;
        if (!clock) throw new Error("Recovery queue clock unavailable");
        const result = BilledToolRecoveryQueueSchema.safeParse({
          applicationId,
          readCompletedAt: clock.now.toISOString(),
          items,
          nextCursor: rows.length > query.limit ? items.at(-1)?.call.id : null,
          dispatchPermissionGranted: false,
        });
        if (!result.success)
          throw new Error("Stored recovery queue is invalid", {
            cause: result.error,
          });
        return result.data;
      },
    );
  }
}
