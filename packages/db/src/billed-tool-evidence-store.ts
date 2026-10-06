import {
  BilledToolCallSchema,
  BilledToolEvidenceProjectionInputSchema,
  BilledToolEvidenceReceiptSchema,
  ObservationSchema,
  unifapiPublicDataCapability,
  unifapiPublicDataTool,
  type BilledToolEvidenceProjectionInput,
} from "@lantern/contracts";
import type { Sql, TransactionSql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";

export class BilledToolEvidenceConflictError extends Error {
  override readonly name = "BilledToolEvidenceConflictError";
}

/** Called inside diagnostic's existing read transaction; no second pool. */
export async function readBilledToolEvidenceReceipt(
  tx: TransactionSql,
  applicationId: string,
  billedToolCallId: string,
) {
  const [row] = await tx<{ receipt: unknown; receipt_sha256: string }[]>`
    SELECT receipt, receipt_sha256 FROM billed_tool_evidence_receipts
    WHERE application_id = ${applicationId} AND billed_tool_call_id = ${billedToolCallId}`;
  if (!row) return null;
  const receipt = BilledToolEvidenceReceiptSchema.parse(row.receipt);
  if (
    receipt.applicationId !== applicationId ||
    receipt.billedToolCallId !== billedToolCallId ||
    canonicalSha256(receipt) !== row.receipt_sha256
  )
    throw new Error("Evidence receipt scope or digest mismatch");
  const links = await tx<{ evidence_id: string; observation_id: string }[]>`
    SELECT evidence_id::text, observation_id::text FROM billed_tool_evidence_links
    WHERE application_id = ${applicationId} AND billed_tool_call_id = ${billedToolCallId}`;
  if (
    links.length !== receipt.links.length ||
    receipt.links.some(
      (link) =>
        !links.some(
          (item) =>
            item.evidence_id === link.evidenceId &&
            item.observation_id === link.observationId,
        ),
    )
  )
    throw new Error("Evidence receipt canonical links mismatch");
  return receipt;
}

export class PostgresBilledToolEvidenceStore {
  constructor(private readonly sql: Sql) {}

  async record(raw: BilledToolEvidenceProjectionInput) {
    const input = BilledToolEvidenceProjectionInputSchema.parse(raw);
    const { applicationId, billedToolCallId } = input;
    const inputSha256 = canonicalSha256(input);
    return this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${applicationId}:billed-evidence:${billedToolCallId}`}, 0))`;
      const [existing] = await tx<{ input_sha256: string }[]>`
        SELECT input_sha256 FROM billed_tool_evidence_receipts
        WHERE application_id = ${applicationId} AND billed_tool_call_id = ${billedToolCallId}`;
      if (existing) {
        if (existing.input_sha256 !== inputSha256)
          throw new BilledToolEvidenceConflictError(
            "Billed evidence projection replay changed",
          );
        const receipt = await readBilledToolEvidenceReceipt(
          tx,
          applicationId,
          billedToolCallId,
        );
        if (!receipt)
          throw new Error("Evidence receipt disappeared during replay");
        return receipt;
      }
      const [row] = await tx<
        {
          specification: unknown;
          settled_at: Date;
          actual_cost_micros: string;
        }[]
      >`
        SELECT jsonb_build_object(
          'id', c.id, 'applicationId', c.application_id, 'runId', c.run_id,
          'sessionId', c.session_id, 'callId', c.call_id, 'toolId', c.tool_id,
          'connectionId', c.connection_id, 'requestSha256', c.request_sha256,
          'estimatedCostMicros', c.estimated_cost_micros::text,
          'budgetReservationId', c.budget_reservation_id, 'state', c.state,
          'outcomeSha256', c.outcome_sha256, 'outcome', c.outcome,
          'ambiguityReason', c.ambiguity_reason,
          'createdAt', to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'updatedAt', to_char(c.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        ) AS specification, r.settled_at, r.actual_cost_micros::text
        FROM billed_tool_calls c
        JOIN budget_call_attributions a ON a.application_id = c.application_id AND a.billed_tool_call_id = c.id
        JOIN budget_reservations r ON r.application_id = a.application_id AND r.id = a.reservation_id
        WHERE c.application_id = ${applicationId} AND c.id = ${billedToolCallId}
          AND c.budget_reservation_id = r.id AND c.state = 'succeeded' AND r.status = 'settled'
          AND r.settled_at IS NOT NULL AND r.actual_cost_micros IS NOT NULL
          AND c.tool_id = ${unifapiPublicDataTool} AND a.capability = ${unifapiPublicDataCapability}
          AND a.action_type = 'billed_tool_call' AND r.agent_run_id = c.run_id AND r.tool_id = c.tool_id
        FOR SHARE OF c, a, r`;
      if (!row)
        throw new Error(
          "Evidence projection requires canonical successful settled call",
        );
      const call = BilledToolCallSchema.parse(row.specification);
      if (
        call.outcome?.kind !== "success" ||
        call.outcome.actualCostMicros !== row.actual_cost_micros ||
        canonicalSha256(call.outcome) !== call.outcomeSha256 ||
        !call.budgetReservationId
      )
        throw new Error("Evidence projection outcome or settlement mismatch");
      const result = call.outcome.result;
      if (
        !result ||
        typeof result !== "object" ||
        Array.isArray(result) ||
        !Array.isArray(result.results) ||
        result.results.length !== input.links.length + input.skippedResultCount
      )
        throw new Error("Evidence projection result count mismatch");
      for (const link of input.links) {
        const [evidence] = await tx<
          { content: unknown; content_sha256: string }[]
        >`
          SELECT content, content_sha256 FROM evidence_records
          WHERE application_id = ${applicationId} AND id = ${link.evidenceId}
            AND causation_id = ${billedToolCallId} AND source = 'market_claim:unifapi:seo_serp' FOR SHARE`;
        const [observation] = await tx<{ specification: unknown }[]>`
          SELECT o.specification FROM observations o JOIN observation_evidence e
            ON e.application_id = o.application_id AND e.observation_id = o.id
          WHERE o.application_id = ${applicationId} AND o.id = ${link.observationId}
            AND e.evidence_id = ${link.evidenceId} FOR SHARE OF o, e`;
        if (
          !evidence ||
          !observation ||
          evidence.content_sha256 !== link.evidenceSha256 ||
          canonicalSha256(evidence.content) !== link.evidenceSha256
        )
          throw new Error(
            "Evidence projection canonical evidence link mismatch",
          );
        const value = ObservationSchema.parse(observation.specification);
        if (
          value.applicationId !== applicationId ||
          value.id !== link.observationId ||
          !value.evidenceIds.some((id) => id === link.evidenceId) ||
          canonicalSha256(value) !== link.observationSha256
        )
          throw new Error("Evidence projection canonical observation mismatch");
      }
      const [clock] = await tx<
        { now: Date }[]
      >`SELECT clock_timestamp() AS now`;
      if (!clock) throw new Error("Evidence projection clock unavailable");
      const receipt = BilledToolEvidenceReceiptSchema.parse({
        ...input,
        schemaVersion: "1.0.0",
        runId: call.runId,
        reservationId: call.budgetReservationId,
        toolId: call.toolId,
        capability: unifapiPublicDataCapability,
        outcomeSha256: call.outcomeSha256,
        actualCostMicros: row.actual_cost_micros,
        settledAt: row.settled_at.toISOString(),
        projectedAt: clock.now.toISOString(),
        dispatchPermissionGranted: false,
      });
      await tx`INSERT INTO billed_tool_evidence_receipts
        (application_id, billed_tool_call_id, reservation_id, input_sha256, receipt_sha256, receipt)
        VALUES (${applicationId}, ${billedToolCallId}, ${call.budgetReservationId}, ${inputSha256},
          ${canonicalSha256(receipt)}, ${tx.json(receipt)})`;
      for (const link of input.links)
        await tx`INSERT INTO billed_tool_evidence_links (application_id, billed_tool_call_id, evidence_id, observation_id)
          VALUES (${applicationId}, ${billedToolCallId}, ${link.evidenceId}, ${link.observationId})`;
      return receipt;
    });
  }
}
