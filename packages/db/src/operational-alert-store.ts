import type { Sql } from "postgres";
import type { OperationalAlertInput } from "@lantern/observability";

export class PostgresOperationalAlertStore {
  constructor(private readonly sql: Sql) {}

  async raise(input: OperationalAlertInput): Promise<void> {
    await this.sql`
      INSERT INTO operational_alerts (
        fingerprint, kind, severity, message, company_id, application_id,
        run_id, details
      ) VALUES (
        ${input.fingerprint}, ${input.kind}, ${input.severity}, ${input.message},
        ${input.companyId ?? null}, ${input.applicationId ?? null},
        ${input.runId ?? null}, ${this.sql.json((input.details ?? {}) as never)}
      )
      ON CONFLICT (fingerprint) DO UPDATE SET
        kind = EXCLUDED.kind,
        severity = EXCLUDED.severity,
        message = EXCLUDED.message,
        company_id = EXCLUDED.company_id,
        application_id = EXCLUDED.application_id,
        run_id = EXCLUDED.run_id,
        details = EXCLUDED.details,
        status = 'open',
        occurrence_count = operational_alerts.occurrence_count + 1,
        last_seen_at = clock_timestamp(),
        resolved_at = NULL
    `;
  }

  async resolve(fingerprint: string): Promise<boolean> {
    const rows = await this.sql<Array<{ fingerprint: string }>>`
      UPDATE operational_alerts
         SET status = 'resolved', resolved_at = clock_timestamp()
       WHERE fingerprint = ${fingerprint} AND status = 'open'
      RETURNING fingerprint
    `;
    return rows.length === 1;
  }
}
