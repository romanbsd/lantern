import {
  ApplicationIdSchema,
  BilledToolAdmissionDiagnosticSchema,
  BilledToolAdmissionHistoryQuerySchema,
  BilledToolAdmissionHistorySchema,
  unifapiPublicDataCapability,
  type BilledToolAdmissionDiagnostic,
} from "@lantern/contracts";
import type { Sql, TransactionSql } from "postgres";

export class BilledToolAdmissionNotFoundError extends Error {
  override readonly name = "BilledToolAdmissionNotFoundError";
}

type Row = {
  id: string;
  application_id: string;
  billed_tool_call_id: string;
  reservation_id: string | null;
  request_sha256: string;
  capability: string;
  proposal: unknown;
  evaluation: unknown;
  guards: unknown;
  admitted: boolean;
  evaluated_at: Date;
  run_id: string;
  tool_id: string;
  connection_id: string;
  state: string;
  call_estimate: string;
  call_reservation_id: string | null;
  call_updated_at: Date;
  reservation_status: string | null;
  reservation_estimate: string | null;
  actual_cost: string | null;
  settled_at: Date | null;
};

/** Shared read seam for API and Payload; never calls admission or provider services. */
export class PostgresBilledToolAdmissionReadStore {
  constructor(private readonly sql: Sql) {}

  async list(rawApplicationId: string, rawQuery: unknown = {}) {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const query = BilledToolAdmissionHistoryQuerySchema.parse(rawQuery);
    return this.sql.begin(
      "isolation level repeatable read read only",
      async (tx) => {
        const [application] =
          await tx`SELECT id FROM applications WHERE id = ${applicationId}`;
        if (!application)
          throw new BilledToolAdmissionNotFoundError(
            "Application or cursor not found",
          );
        const filter = tx`a.application_id = ${applicationId} AND a.capability = ${unifapiPublicDataCapability}
        ${query.decision ? tx`AND a.admitted = ${query.decision === "allowed"}` : tx``}
        ${query.billedToolCallId ? tx`AND a.billed_tool_call_id = ${query.billedToolCallId}` : tx``}`;
        // Hydrate the cursor's exact database timestamp: JS Date truncates sub-ms precision.
        // It must belong to this scope and filter, not merely be a syntactically valid UUID.
        if (query.cursor) {
          const [cursor] = await tx`SELECT a.id FROM billed_tool_admissions a
          WHERE ${filter} AND a.id = ${query.cursor}`;
          if (!cursor)
            throw new BilledToolAdmissionNotFoundError(
              "Application or cursor not found",
            );
        }
        const rows = await tx<
          Row[]
        >`SELECT a.*, c.run_id, c.tool_id, c.connection_id, c.state,
        c.estimated_cost_micros::text AS call_estimate, c.budget_reservation_id AS call_reservation_id,
        c.updated_at AS call_updated_at, r.status AS reservation_status,
        r.estimated_cost_micros::text AS reservation_estimate, r.actual_cost_micros::text AS actual_cost, r.settled_at
        FROM billed_tool_admissions a
        JOIN billed_tool_calls c ON c.application_id = a.application_id AND c.id = a.billed_tool_call_id
        LEFT JOIN budget_reservations r ON r.application_id = a.application_id AND r.id = a.reservation_id
        WHERE ${filter} ${
          query.cursor
            ? tx`AND (a.evaluated_at, a.id) <
          (SELECT evaluated_at, id FROM billed_tool_admissions WHERE application_id = ${applicationId} AND id = ${query.cursor})`
            : tx``
        }
        ORDER BY a.evaluated_at DESC, a.id DESC LIMIT ${query.limit + 1}`;
        const items = rows.slice(0, query.limit).map(mapDiagnostic);
        return BilledToolAdmissionHistorySchema.parse({
          applicationId,
          readCompletedAt: await readClock(tx),
          items,
          nextCursor:
            rows.length > query.limit ? items.at(-1)?.admission.id : null,
          dispatchPermissionGranted: false,
        });
      },
    );
  }
}

async function readClock(tx: TransactionSql): Promise<string> {
  const [clock] = await tx<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  if (!clock) throw new Error("Admission history clock unavailable");
  return clock.now.toISOString();
}

function mapDiagnostic(row: Row): BilledToolAdmissionDiagnostic {
  const parsed = BilledToolAdmissionDiagnosticSchema.safeParse({
    admission: {
      id: row.id,
      applicationId: row.application_id,
      billedToolCallId: row.billed_tool_call_id,
      reservationId: row.reservation_id,
      requestSha256: row.request_sha256,
      capability: row.capability,
      proposal: row.proposal,
      evaluation: row.evaluation,
      guards: row.guards,
      admitted: row.admitted,
      evaluatedAt: row.evaluated_at.toISOString(),
    },
    currentCall: {
      id: row.billed_tool_call_id,
      applicationId: row.application_id,
      runId: row.run_id,
      toolId: row.tool_id,
      connectionId: row.connection_id,
      state: row.state,
      estimatedCostMicros: row.call_estimate,
      budgetReservationId: row.call_reservation_id,
      updatedAt: row.call_updated_at.toISOString(),
    },
    currentReservation:
      row.reservation_id === null
        ? null
        : {
            id: row.reservation_id,
            status: row.reservation_status,
            estimatedCostMicros: row.reservation_estimate,
            actualCostMicros: row.actual_cost,
            settledAt: row.settled_at?.toISOString() ?? null,
          },
  });
  if (!parsed.success)
    throw new Error("Stored billed-tool admission diagnostic is invalid", {
      cause: parsed.error,
    });
  return parsed.data;
}
