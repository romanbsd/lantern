import {
  BilledToolRecoveryApplicationIdSchema,
  BilledToolRecoveryPreviewInputSchema,
  validateBilledToolDiagnostic,
} from "@lantern/contracts";
import type { Sql } from "postgres";
import { readBilledToolEvidenceReceipt } from "./billed-tool-evidence-store.js";

export class BilledToolDiagnosticNotFoundError extends Error {
  override readonly name = "BilledToolDiagnosticNotFoundError";
}
export class PostgresBilledToolDiagnosticStore {
  constructor(private readonly sql: Sql) {}

  async get(rawApplicationId: string, rawCallId: string) {
    const applicationId =
      BilledToolRecoveryApplicationIdSchema.parse(rawApplicationId);
    const { billedToolCallId } = BilledToolRecoveryPreviewInputSchema.parse({
      billedToolCallId: rawCallId,
    });
    return this.sql.begin(
      "isolation level repeatable read read only",
      async (tx) => {
        const [row] = await tx<
          {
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
            outcome_recorded: boolean;
            outcome_sha256: string | null;
            outcome_kind: string | null;
            attributed_reservation_id: string | null;
            capability: string | null;
            action_type: string | null;
            attributed_at: Date | null;
          }[]
        >`
        SELECT c.id::text, c.application_id::text, c.run_id::text, c.tool_id, c.connection_id::text,
          c.state, c.estimated_cost_micros::text, c.budget_reservation_id::text, c.created_at, c.updated_at,
          c.outcome IS NOT NULL AS outcome_recorded, c.outcome_sha256,
          CASE WHEN c.outcome IS NULL THEN NULL
            WHEN c.outcome->>'kind' IN ('success', 'failure', 'release') THEN c.outcome->>'kind'
            ELSE 'unrecognized' END AS outcome_kind,
          a.reservation_id::text AS attributed_reservation_id, a.capability, a.action_type, a.created_at AS attributed_at
        FROM billed_tool_calls c LEFT JOIN budget_call_attributions a
          ON a.application_id = c.application_id AND a.billed_tool_call_id = c.id
        WHERE c.application_id = ${applicationId} AND c.id = ${billedToolCallId}`;
        if (!row)
          throw new BilledToolDiagnosticNotFoundError(
            "Billed tool call not found in application",
          );
        // Preserve both references: COALESCE would conceal a legacy attachment conflict.
        const references = [
          ...new Set(
            [row.budget_reservation_id, row.attributed_reservation_id].filter(
              (id): id is string => id !== null,
            ),
          ),
        ];
        const reservations = references.length
          ? await tx<
              {
                id: string;
                application_id: string;
                agent_run_id: string | null;
                tool_id: string;
                estimated_cost_micros: string;
                actual_cost_micros: string | null;
                status: string;
                settled_at: Date | null;
              }[]
            >`SELECT id::text, application_id::text, agent_run_id::text, tool_id,
        estimated_cost_micros::text, actual_cost_micros::text, status, settled_at
        FROM budget_reservations WHERE application_id = ${applicationId} AND id = ANY(${tx.array(references)}::uuid[]) ORDER BY id`
          : [];
        const admissions = await tx<
          { id: string; admitted: boolean; evaluated_at: Date }[]
        >`
        SELECT id::text, admitted, evaluated_at FROM billed_tool_admissions
        WHERE application_id = ${applicationId} AND billed_tool_call_id = ${billedToolCallId}
        ORDER BY evaluated_at DESC, id DESC LIMIT 26`;
        const [recovery] = await tx<
          { receipt: unknown; reservation_id: string; request_id: string }[]
        >`
        SELECT receipt, reservation_id::text, request_id::text FROM billed_tool_recoveries
        WHERE application_id = ${applicationId} AND billed_tool_call_id = ${billedToolCallId}`;
        const [clock] = await tx<
          { now: Date }[]
        >`SELECT clock_timestamp() AS now`;
        if (!clock) throw new Error("Billed-tool diagnostic clock unavailable");
        const result = validateBilledToolDiagnostic(
          {
            applicationId,
            readCompletedAt: clock.now.toISOString(),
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
            attribution: row.attributed_reservation_id
              ? {
                  reservationId: row.attributed_reservation_id,
                  capability: row.capability,
                  actionType: row.action_type,
                  createdAt: row.attributed_at?.toISOString(),
                }
              : null,
            reservations: reservations.map((item) => ({
              applicationId: item.application_id,
              reservationId: item.id,
              agentRunId: item.agent_run_id,
              toolId: item.tool_id,
              estimatedCostMicros: item.estimated_cost_micros,
              actualCostMicros: item.actual_cost_micros,
              status: item.status,
              settledAt: item.settled_at?.toISOString() ?? null,
            })),
            outcome: {
              recorded: row.outcome_recorded,
              sha256: row.outcome_sha256,
              kind: row.outcome_kind,
            },
            admissions: admissions.slice(0, 25).map((item) => ({
              id: item.id,
              applicationId,
              billedToolCallId,
              admitted: item.admitted,
              evaluatedAt: item.evaluated_at.toISOString(),
            })),
            hasOlderAdmissions: admissions.length > 25,
            recoveryReceipt: recovery?.receipt ?? null,
            evidenceReceipt: await readBilledToolEvidenceReceipt(
              tx,
              applicationId,
              billedToolCallId,
            ),
            dispatchPermissionGranted: false,
          },
          applicationId,
          billedToolCallId,
        );
        if (
          recovery &&
          (result.recoveryReceipt?.reservationId !== recovery.reservation_id ||
            result.recoveryReceipt.requestId !== recovery.request_id)
        )
          throw new Error("Recovery receipt identity mismatch");
        return result;
      },
    );
  }
}
