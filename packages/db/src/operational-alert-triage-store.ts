import type { Sql } from "postgres";
import type postgres from "postgres";
import type { OperationalAlertRecoveryResolveInput } from "@lantern/contracts";

export type OperationalAlertTriageRow = {
  id: string;
  fingerprint: string;
  kind: string;
  severity: string;
  status: "open" | "resolved";
  message: string;
  companyId: string | null;
  applicationId: string | null;
  runId: string | null;
  occurrenceCount: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
  resolvedAt: Date | null;
};

export type OperationalAlertRecoveryCandidate = {
  id: string;
  role: string;
  capability: string;
  completedAt: Date;
};
export type OperationalAlertRecoveryReceipt = {
  id: string;
  occurredAt: Date;
  metadata: Record<string, unknown>;
};

export class OperationalAlertTriageConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OperationalAlertTriageConflictError";
  }
}

async function matchingRecoveries(
  client: Sql | postgres.TransactionSql,
  applicationId: string,
  alertId: string,
  occurrenceCount: number,
  recoveryRunId: string | null = null,
): Promise<OperationalAlertRecoveryCandidate[]> {
  return client<OperationalAlertRecoveryCandidate[]>`
    SELECT recovery.id::text, recovery.role, recovery.capability,
      recovery.completed_at AS "completedAt"
    FROM operational_alerts alert
    JOIN applications owning_application
      ON owning_application.id = alert.application_id
      AND owning_application.company_id = alert.company_id
    JOIN agent_runs failed ON failed.id = alert.run_id
    JOIN agent_runs recovery ON recovery.application_id = failed.application_id
      AND recovery.company_id = failed.company_id
      AND recovery.status = 'completed'
      AND recovery.completed_at > alert.last_seen_at
      AND recovery.capability = failed.capability
      AND recovery.role = failed.role
      AND (
        (jsonb_typeof(failed.input->'missionId') = 'string'
          AND length(btrim(failed.input->>'missionId')) > 0
          AND jsonb_typeof(recovery.input->'missionId') = 'string'
          AND recovery.input->>'missionId' = failed.input->>'missionId')
        OR (NOT (failed.input ? 'missionId')
          AND jsonb_typeof(failed.input) = 'object'
          AND failed.input <> '{}'::jsonb
          AND recovery.input = failed.input)
      )
      AND (${recoveryRunId}::uuid IS NULL OR recovery.id = ${recoveryRunId}::uuid)
    WHERE alert.id = ${alertId}::uuid
      AND alert.application_id = ${applicationId}::uuid
      AND alert.status = 'open'
      AND alert.kind = 'agent_run.permanent_failure'
      AND alert.occurrence_count = ${occurrenceCount}
      AND failed.application_id = ${applicationId}::uuid
      AND failed.company_id = alert.company_id
      AND failed.status IN ('failed', 'dead_letter')
    ORDER BY recovery.completed_at DESC, recovery.id DESC
    LIMIT 50
  `;
}

export class PostgresOperationalAlertTriageStore {
  constructor(private readonly sql: Sql) {}

  async list(applicationId: string): Promise<OperationalAlertTriageRow[]> {
    const rows = await this.sql<OperationalAlertTriageRow[]>`
      SELECT alert.id::text, alert.fingerprint, alert.kind, alert.severity,
        alert.status, alert.message,
        alert.company_id::text AS "companyId",
        alert.application_id::text AS "applicationId",
        alert.run_id::text AS "runId", alert.occurrence_count AS "occurrenceCount",
        alert.first_seen_at AS "firstSeenAt", alert.last_seen_at AS "lastSeenAt",
        alert.resolved_at AS "resolvedAt"
      FROM operational_alerts alert
      JOIN applications owning_application
        ON owning_application.id = alert.application_id
        AND owning_application.company_id = alert.company_id
      WHERE alert.application_id = ${applicationId}::uuid
      ORDER BY CASE WHEN alert.status = 'open' THEN 0 ELSE 1 END,
        CASE alert.severity WHEN 'critical' THEN 0 WHEN 'error' THEN 1 ELSE 2 END,
        alert.last_seen_at DESC, alert.id DESC
      LIMIT 200
    `;
    return rows;
  }

  async candidates(
    applicationId: string,
    alertId: string,
    occurrenceCount: number,
  ): Promise<OperationalAlertRecoveryCandidate[]> {
    return matchingRecoveries(
      this.sql,
      applicationId,
      alertId,
      occurrenceCount,
    );
  }

  async history(
    applicationId: string,
  ): Promise<OperationalAlertRecoveryReceipt[]> {
    return this.sql<OperationalAlertRecoveryReceipt[]>`
      SELECT event.id::text, event.occurred_at AS "occurredAt", event.metadata
      FROM audit_events event
      JOIN applications owning_application
        ON owning_application.id = event.application_id
        AND owning_application.company_id = event.company_id
      WHERE event.application_id = ${applicationId}::uuid
        AND event.event_type = 'operational_alert.recovery_resolved'
      ORDER BY event.occurred_at DESC, event.id DESC
      LIMIT 200
    `;
  }

  async resolve(
    applicationId: string,
    input: OperationalAlertRecoveryResolveInput,
    actorId: string,
  ): Promise<{ receiptId: string; resolvedAt: Date; replayed: boolean }> {
    return this.sql.begin(async (tx) => {
      // Serialize a logical request ID across different alert rows as well.
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${applicationId}:${input.requestId}`}, 0))`;
      const prior = await tx<
        Array<{
          id: string;
          metadata: Record<string, unknown>;
          occurred_at: Date;
        }>
      >`
        SELECT id::text, metadata, occurred_at
        FROM audit_events
        WHERE event_type = 'operational_alert.recovery_resolved'
          AND application_id = ${applicationId}::uuid
          AND request_id = ${input.requestId}
        FOR SHARE
      `;
      const priorReceipt = prior[0];
      if (priorReceipt) {
        const metadata = priorReceipt.metadata;
        if (
          metadata.applicationId !== applicationId ||
          metadata.alertId !== input.alertId ||
          metadata.occurrenceCount !== input.occurrenceCount ||
          metadata.recoveryRunId !== input.recoveryRunId ||
          metadata.reason !== input.reason ||
          prior.length !== 1
        )
          throw new OperationalAlertTriageConflictError(
            "Request ID was used for different recovery intent",
          );
        return {
          receiptId: priorReceipt.id,
          resolvedAt: priorReceipt.occurred_at,
          replayed: true,
        };
      }

      const alerts = await tx<
        Array<{
          id: string;
          fingerprint: string;
          company_id: string;
          run_id: string;
          last_seen_at: Date;
          details: Record<string, unknown>;
        }>
      >`
      SELECT id::text, fingerprint, company_id::text, run_id::text,
        last_seen_at
        FROM operational_alerts
        WHERE id = ${input.alertId}::uuid
          AND application_id = ${applicationId}::uuid
          AND company_id = (SELECT company_id FROM applications WHERE id = ${applicationId}::uuid)
          AND status = 'open' AND kind = 'agent_run.permanent_failure'
          AND occurrence_count = ${input.occurrenceCount}
        FOR UPDATE
      `;
      const alert = alerts[0];
      if (!alert?.company_id || !alert.run_id)
        throw new OperationalAlertTriageConflictError(
          "Alert is stale or unavailable",
        );
      const matches = await matchingRecoveries(
        tx,
        applicationId,
        input.alertId,
        input.occurrenceCount,
        input.recoveryRunId,
      );
      if (matches.length !== 1)
        throw new OperationalAlertTriageConflictError(
          "Recovery evidence is stale or does not match the failure",
        );

      const updated = await tx<Array<{ resolved_at: Date }>>`
        UPDATE operational_alerts
        SET status = 'resolved', resolved_at = clock_timestamp(),
          details = details || ${tx.json({
            "lantern.triage": {
              disposition: "recovered",
              recoveryRunId: input.recoveryRunId,
              requestId: input.requestId,
            },
          })}
        WHERE id = ${input.alertId}::uuid
          AND application_id = ${applicationId}::uuid
          AND status = 'open'
          AND occurrence_count = ${input.occurrenceCount}
        RETURNING resolved_at
      `;
      const resolved = updated[0];
      if (!resolved || updated.length !== 1)
        throw new OperationalAlertTriageConflictError(
          "Alert occurrence changed during resolution",
        );
      const metadata = {
        applicationId,
        companyId: alert.company_id,
        alertId: input.alertId,
        originalRunId: alert.run_id,
        recoveryRunId: input.recoveryRunId,
        actorId,
        reason: input.reason,
        occurrenceCount: input.occurrenceCount,
      };
      const receipts = await tx<Array<{ id: string; occurred_at: Date }>>`
        INSERT INTO audit_events (
          occurred_at, event_type, service, message, company_id, application_id, run_id,
          actor_kind, actor_id, request_id, metadata
        ) VALUES (
          ${resolved.resolved_at}, 'operational_alert.recovery_resolved', 'lantern-server',
          'Operational alert recovery verified and resolved',
          ${alert.company_id}::uuid, ${applicationId}::uuid, ${alert.run_id}::uuid,
          'human', ${actorId}, ${input.requestId}, ${tx.json(metadata)}
        ) RETURNING id::text, occurred_at
      `;
      const receipt = receipts[0];
      if (!receipt || receipts.length !== 1)
        throw new Error("Operational alert audit receipt was not persisted");
      return {
        receiptId: receipt.id,
        resolvedAt: resolved.resolved_at,
        replayed: false,
      };
    });
  }
}
