import type { ExternalAction } from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import type { Sql } from "postgres";
import { insertCompanyEvent } from "./company-event-store.js";

export type ExternalActionApproval = {
  id: string;
  applicationId: string;
  externalActionId: string;
  requestSha256: string;
  status: "pending" | "approved" | "rejected";
  requestedAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  reason: string | null;
};

type ExternalActionRow = {
  id: string;
  company_id: string;
  application_id: string;
  run_id: string;
  approval_id: string | null;
  action_type: string;
  risk_class: number;
  request: unknown;
  idempotency_key: string;
  request_sha256: string;
  status: ExternalAction["status"];
  created_at: Date;
  trace_id: string;
  causation_id: string | null;
  correlation_id: string | null;
  provenance: ExternalAction["provenance"];
  created_by_kind: ExternalAction["createdBy"]["kind"];
  created_by_id: string;
  provider_reference: string | null;
};

type ApprovalRow = {
  id: string;
  application_id: string;
  external_action_id: string;
  request_sha256: string;
  status: ExternalActionApproval["status"];
  requested_at: Date;
  resolved_at: Date | null;
  resolved_by: string | null;
  reason: string | null;
};

export class ExternalActionConflictError extends Error {
  override readonly name = "ExternalActionConflictError";
}

export class ExternalActionNotFoundError extends Error {
  override readonly name = "ExternalActionNotFoundError";
}

export class ExternalActionApprovalStateError extends Error {
  override readonly name = "ExternalActionApprovalStateError";
}

export class PostgresExternalActionStore {
  constructor(private readonly sql: Sql) {}

  async propose(raw: ExternalAction): Promise<ExternalAction> {
    const action = parseCompanyDefinition<ExternalAction>(
      "ExternalAction",
      raw,
    );
    return this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      const rows = await transaction<ExternalActionRow[]>`
        INSERT INTO external_actions (
          application_id, id, company_id, run_id, approval_id, action_type,
          risk_class, request, idempotency_key, request_sha256, status,
          created_at, trace_id, causation_id, correlation_id, provenance,
          created_by_kind, created_by_id, provider_reference
        ) VALUES (
          ${action.applicationId}, ${action.id}, ${action.companyId}, ${action.runId},
          NULL, ${action.capability}, ${action.riskClass},
          ${transaction.json(action.request)}, ${action.idempotencyKey},
          ${action.requestSha256}, ${action.status}, ${action.createdAt},
          ${action.traceId}, ${action.causationId}, ${action.correlationId},
          ${transaction.json(action.provenance as never)}, ${action.createdBy.kind},
          ${action.createdBy.id}, ${action.providerReference}
        )
        ON CONFLICT (application_id, action_type, idempotency_key) DO NOTHING
        RETURNING id, company_id, application_id, run_id, approval_id,
                  action_type, risk_class, request, idempotency_key,
                  request_sha256, status, created_at, trace_id, causation_id,
                  correlation_id, provenance, created_by_kind, created_by_id,
                  provider_reference
      `;
      let stored = rows[0];
      if (!stored) {
        const existing = await transaction<ExternalActionRow[]>`
          SELECT id, company_id, application_id, run_id, approval_id,
                 action_type, risk_class, request, idempotency_key,
                 request_sha256, status, created_at, trace_id, causation_id,
                 correlation_id, provenance, created_by_kind, created_by_id,
                 provider_reference
            FROM external_actions
           WHERE application_id = ${action.applicationId}
             AND action_type = ${action.capability}
             AND idempotency_key = ${action.idempotencyKey}
        `;
        stored = existing[0];
        if (stored?.request_sha256 !== action.requestSha256) {
          throw new ExternalActionConflictError(
            "External-action idempotency key was reused for a different request",
          );
        }
        return mapAction(stored);
      }

      if (action.approvalId) {
        await transaction`
          INSERT INTO external_action_approvals (
            application_id, id, external_action_id, request_sha256
          ) VALUES (
            ${action.applicationId}, ${action.approvalId}, ${action.id},
            ${action.requestSha256}
          )
        `;
        const updated = await transaction<ExternalActionRow[]>`
          UPDATE external_actions SET approval_id = ${action.approvalId}
           WHERE application_id = ${action.applicationId} AND id = ${action.id}
          RETURNING id, company_id, application_id, run_id, approval_id,
                    action_type, risk_class, request, idempotency_key,
                    request_sha256, status, created_at, trace_id, causation_id,
                    correlation_id, provenance, created_by_kind, created_by_id,
                    provider_reference
        `;
        stored = updated[0];
        if (!stored)
          throw new Error("External action approval update returned no record");
      }

      await insertCompanyEvent(transaction, {
        companyId: action.companyId,
        applicationId: action.applicationId,
        runId: action.runId,
        eventType: "external_action.proposed",
        aggregateType: "external_action",
        aggregateId: action.id,
        idempotencyKey: action.idempotencyKey,
        payload: {
          capability: action.capability,
          riskClass: action.riskClass,
          requestSha256: action.requestSha256,
          status: action.status,
        },
        occurredAt: action.createdAt,
      });
      return mapAction(stored);
    });
  }

  async list(applicationId: string): Promise<readonly ExternalAction[]> {
    const rows = await this.sql<ExternalActionRow[]>`
      SELECT id, company_id, application_id, run_id, approval_id, action_type,
             risk_class, request, idempotency_key, request_sha256, status,
             created_at, trace_id, causation_id, correlation_id, provenance,
             created_by_kind, created_by_id, provider_reference
        FROM external_actions
       WHERE application_id = ${applicationId}
       ORDER BY created_at DESC, id
    `;
    return rows.map(mapAction);
  }

  async pendingApprovals(
    applicationId: string,
  ): Promise<readonly ExternalActionApproval[]> {
    const rows = await this.sql<ApprovalRow[]>`
      SELECT id, application_id, external_action_id, request_sha256, status,
             requested_at, resolved_at, resolved_by, reason
        FROM external_action_approvals
       WHERE application_id = ${applicationId} AND status = 'pending'
       ORDER BY requested_at, id
    `;
    return rows.map(mapApproval);
  }

  async resolve(
    applicationId: string,
    actionId: string,
    status: "approved" | "rejected",
    actorId: string,
    reason: string | null,
  ): Promise<ExternalAction> {
    return this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      const rows = await transaction<ExternalActionRow[]>`
        SELECT id, company_id, application_id, run_id, approval_id, action_type,
               risk_class, request, idempotency_key, request_sha256, status,
               created_at, trace_id, causation_id, correlation_id, provenance,
               created_by_kind, created_by_id, provider_reference
          FROM external_actions
         WHERE application_id = ${applicationId} AND id = ${actionId}
         FOR UPDATE
      `;
      const action = rows[0];
      if (!action)
        throw new ExternalActionNotFoundError("External action not found");
      if (!action.approval_id || action.status !== "pending_approval") {
        throw new ExternalActionApprovalStateError(
          `External action cannot be resolved from ${action.status}`,
        );
      }
      const approvals = await transaction<ApprovalRow[]>`
        UPDATE external_action_approvals
           SET status = ${status}, resolved_at = now(), resolved_by = ${actorId},
               reason = ${reason}
         WHERE application_id = ${applicationId} AND id = ${action.approval_id}
           AND external_action_id = ${actionId} AND status = 'pending'
           AND request_sha256 = ${action.request_sha256}
        RETURNING id, application_id, external_action_id, request_sha256,
                  status, requested_at, resolved_at, resolved_by, reason
      `;
      if (!approvals[0]) {
        throw new ExternalActionApprovalStateError(
          "External action approval is no longer pending or its digest changed",
        );
      }
      const updated = await transaction<ExternalActionRow[]>`
        UPDATE external_actions
           SET status = ${status},
               approved_request_sha256 = ${status === "approved" ? action.request_sha256 : null}
         WHERE application_id = ${applicationId} AND id = ${actionId}
        RETURNING id, company_id, application_id, run_id, approval_id,
                  action_type, risk_class, request, idempotency_key,
                  request_sha256, status, created_at, trace_id, causation_id,
                  correlation_id, provenance, created_by_kind, created_by_id,
                  provider_reference
      `;
      const resolved = updated[0];
      if (!resolved)
        throw new Error("External action resolution returned no record");
      await insertCompanyEvent(transaction, {
        companyId: action.company_id,
        applicationId,
        runId: action.run_id,
        eventType: `external_action.${status}`,
        aggregateType: "external_action",
        aggregateId: actionId,
        idempotencyKey: `${action.idempotency_key}:${status}`,
        payload: { requestSha256: action.request_sha256, actorId, reason },
      });
      return mapAction(resolved);
    });
  }
}

function mapAction(row: ExternalActionRow): ExternalAction {
  return parseCompanyDefinition<ExternalAction>("ExternalAction", {
    id: row.id,
    type: "external_action",
    schemaVersion: "1.0.0",
    companyId: row.company_id,
    applicationId: row.application_id,
    createdAt: row.created_at.toISOString(),
    createdBy: { kind: row.created_by_kind, id: row.created_by_id },
    traceId: row.trace_id,
    causationId: row.causation_id,
    correlationId: row.correlation_id,
    provenance: row.provenance,
    runId: row.run_id,
    capability: row.action_type,
    riskClass: row.risk_class,
    status: row.status,
    request: row.request,
    requestSha256: row.request_sha256,
    idempotencyKey: row.idempotency_key,
    approvalId: row.approval_id,
    providerReference: row.provider_reference,
  });
}

function mapApproval(row: ApprovalRow): ExternalActionApproval {
  return {
    id: row.id,
    applicationId: row.application_id,
    externalActionId: row.external_action_id,
    requestSha256: row.request_sha256,
    status: row.status,
    requestedAt: row.requested_at.toISOString(),
    resolvedAt: row.resolved_at?.toISOString() ?? null,
    resolvedBy: row.resolved_by,
    reason: row.reason,
  };
}
