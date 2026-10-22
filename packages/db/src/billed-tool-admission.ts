import { randomUUID } from "node:crypto";
import {
  AutonomyEvaluationSchema,
  BilledToolAdmissionSchema,
  CapabilityActionProposalSchema,
  unifapiPublicDataCapability,
  unifapiPublicDataTool,
  unifapiPublicDataScope,
  unifapiProvider,
  type BilledToolCall,
} from "@lantern/contracts";
import { evaluateCapabilityAutonomy } from "@lantern/core";
import type { TransactionSql } from "postgres";
import {
  evaluateWorkspaceSpending,
  type WorkspaceSpendingContext,
} from "./workspace-spending-store.js";
import {
  lockTuple,
  lockKill,
  readCapabilityAutonomyContext,
} from "./capability-autonomy-store.js";

/** Only this existing adapter has a reviewed deterministic public-read profile. */
export async function recordBilledToolAdmission(
  tx: TransactionSql,
  call: BilledToolCall,
  workspace: WorkspaceSpendingContext,
) {
  const capability = unifapiPublicDataCapability;
  await lockTuple(tx, call.applicationId, capability, "billed_tool_call");
  await lockKill(tx, call.applicationId, capability);
  const [stop] = await tx<
    { stopped: boolean }[]
  >`SELECT stopped FROM platform_emergency_stop WHERE singleton FOR SHARE`;
  await tx`SELECT application_id FROM application_controls WHERE application_id = ${call.applicationId} FOR SHARE`;
  const [app] = await tx<
    { status: string }[]
  >`SELECT status FROM applications WHERE id = ${call.applicationId}`;
  const [run] = await tx<
    { status: string }[]
  >`SELECT status FROM agent_runs WHERE application_id = ${call.applicationId} AND id = ${call.runId} FOR SHARE`;
  const [connection] = await tx`SELECT id FROM integration_connections
    WHERE id = ${call.connectionId} AND application_id = ${call.applicationId} AND enabled
      AND provider = ${unifapiProvider} AND capabilities @> ${tx.json([capability])}::jsonb
      AND granted_scopes @> ${tx.json([unifapiPublicDataScope])}::jsonb FOR SHARE`;
  const [reservation] = await tx`SELECT r.id FROM budget_reservations r
    JOIN budget_call_attributions a ON a.application_id = r.application_id AND a.reservation_id = r.id
    WHERE r.application_id = ${call.applicationId} AND r.id = ${call.budgetReservationId}
      AND r.status = 'reserved' AND a.billed_tool_call_id = ${call.id}
      AND a.capability = ${capability} AND a.action_type = 'billed_tool_call'
      AND r.agent_run_id = ${call.runId} AND r.tool_id = ${call.toolId}
      AND r.estimated_cost_micros = ${call.estimatedCostMicros}::bigint FOR SHARE OF r, a`;
  const guards = {
    workspaceSpendingAllowed: (
      await evaluateWorkspaceSpending(tx, workspace, {
        kind: "tool",
        reservationId: call.budgetReservationId ?? undefined,
        runId: call.runId,
      })
    ).allowed,
    supportedTool: call.toolId === unifapiPublicDataTool,
    applicationActive: app?.status === "active",
    runActive: run?.status === "running",
    connectionAuthorized: Boolean(connection),
    reservationHeld: Boolean(reservation),
  };
  const excludedReservationId = guards.reservationHeld
    ? call.budgetReservationId
    : null;
  // Read the clock after all admission locks; waiting cannot revive expired policy.
  const [clock] = await tx<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  if (!clock) throw new Error("Admission clock unavailable");
  const now = clock.now.toISOString();
  const proposal = CapabilityActionProposalSchema.parse({
    capability,
    actionType: "billed_tool_call",
    impactClass: "read_only",
    riskClass: 1,
    reversible: true,
    proposedSpendMicros: call.estimatedCostMicros,
    audienceClass: "internal",
    audienceSize: 0,
    evidence: [],
    requestedAt: now,
  });
  const context = await readCapabilityAutonomyContext(
    tx,
    call.applicationId,
    capability,
    "billed_tool_call",
    {
      asOf: now,
      ...(excludedReservationId
        ? { excludeReservationId: excludedReservationId }
        : {}),
    },
  );
  if (!context) throw new Error("Admission application unavailable");
  const snapshot = context.rollingSpendSnapshots?.find(
    (value) => value.policyRevisionId === context.activeRevisions[0]?.id,
  );
  const base = evaluateCapabilityAutonomy({
    applicationId: call.applicationId,
    proposal,
    activeRevisions: context.activeRevisions,
    capabilityKilled: context.capabilityKilled,
    applicationControls: {
      externalActionsEnabled:
        context.externalActionsEnabled && guards.applicationActive,
    },
    platformEmergencyStop: stop?.stopped ?? true,
    rollingSpendSnapshot: snapshot,
    ...(excludedReservationId
      ? { existingReservationId: excludedReservationId }
      : {}),
  });
  const evaluation = AutonomyEvaluationSchema.parse(
    Object.values(guards).every(Boolean)
      ? base
      : {
          ...base,
          disposition: "deny",
          reasons: [
            ...base.reasons.filter((reason) => reason !== "within_policy"),
            "billed_tool_guard_failed",
          ],
        },
  );
  const id = randomUUID();
  const admitted = evaluation.disposition === "authorize_without_approval";
  const admission = BilledToolAdmissionSchema.parse({
    id,
    applicationId: call.applicationId,
    billedToolCallId: call.id,
    reservationId: call.budgetReservationId,
    requestSha256: call.requestSha256,
    capability,
    proposal,
    evaluation,
    guards,
    admitted,
    evaluatedAt: now,
  });
  await tx`INSERT INTO billed_tool_admissions
    (application_id, id, billed_tool_call_id, reservation_id, request_sha256, capability, policy_revision_id, proposal, evaluation, guards, admitted, evaluated_at)
    VALUES (${call.applicationId}, ${id}, ${call.id}, ${call.budgetReservationId}, ${call.requestSha256}, ${capability}, ${evaluation.policyRevisionId},
      ${tx.json(proposal)}, ${tx.json(evaluation)}, ${tx.json(guards)}, ${admitted}, ${now})`;
  return admission;
}
