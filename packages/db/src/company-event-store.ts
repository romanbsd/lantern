import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";

export type CompanyEventInput = {
  companyId: string;
  applicationId: string | null;
  runId: string | null;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  idempotencyKey: string;
  payload: unknown;
  occurredAt?: string;
};

export type CompanyEvent = CompanyEventInput & {
  id: string;
  occurredAt: string;
  publishedAt: string | null;
  publishAttemptCount: number;
  lastError: string | null;
};

type CompanyEventRow = {
  id: string;
  company_id: string;
  application_id: string | null;
  run_id: string | null;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  idempotency_key: string;
  payload: unknown;
  occurred_at: Date;
  published_at: Date | null;
  publish_attempt_count: number;
  last_error: string | null;
};

export async function insertCompanyEvent(
  sql: Sql,
  event: CompanyEventInput,
): Promise<CompanyEvent> {
  const rows = await sql<CompanyEventRow[]>`
    INSERT INTO company_events (
      id, company_id, application_id, run_id, event_type, aggregate_type,
      aggregate_id, idempotency_key, payload, occurred_at
    ) VALUES (
      ${randomUUID()}, ${event.companyId}, ${event.applicationId}, ${event.runId},
      ${event.eventType}, ${event.aggregateType}, ${event.aggregateId},
      ${event.idempotencyKey}, ${sql.json(toJsonValue(event.payload))},
      ${event.occurredAt ?? new Date().toISOString()}
    )
    ON CONFLICT (company_id, event_type, idempotency_key)
    DO UPDATE SET payload = EXCLUDED.payload
    RETURNING id, company_id, application_id, run_id, event_type,
              aggregate_type, aggregate_id, idempotency_key, payload,
              occurred_at, published_at, publish_attempt_count, last_error
  `;
  const row = rows[0];
  if (!row) throw new Error("Company event insert returned no record");
  return mapEvent(row);
}

export class PostgresCompanyEventStore {
  constructor(private readonly sql: Sql) {}

  append(event: CompanyEventInput): Promise<CompanyEvent> {
    return insertCompanyEvent(this.sql, event);
  }

  async pending(limit = 100): Promise<readonly CompanyEvent[]> {
    const rows = await this.sql<CompanyEventRow[]>`
      SELECT id, company_id, application_id, run_id, event_type,
             aggregate_type, aggregate_id, idempotency_key, payload,
             occurred_at, published_at, publish_attempt_count, last_error
        FROM company_events
       WHERE published_at IS NULL
       ORDER BY occurred_at, id
       LIMIT ${Math.min(Math.max(limit, 1), 1000)}
    `;
    return rows.map(mapEvent);
  }

  async markPublished(id: string): Promise<void> {
    await this.sql`
      UPDATE company_events
         SET published_at = now(), publish_attempt_count = publish_attempt_count + 1,
             last_error = NULL
       WHERE id = ${id} AND published_at IS NULL
    `;
  }

  async markFailed(id: string, message: string): Promise<void> {
    await this.sql`
      UPDATE company_events
         SET publish_attempt_count = publish_attempt_count + 1,
             last_error = ${message.slice(0, 4000)}
       WHERE id = ${id} AND published_at IS NULL
    `;
  }
}

function mapEvent(row: CompanyEventRow): CompanyEvent {
  return {
    id: row.id,
    companyId: row.company_id,
    applicationId: row.application_id,
    runId: row.run_id,
    eventType: row.event_type,
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    idempotencyKey: row.idempotency_key,
    payload: row.payload,
    occurredAt: row.occurred_at.toISOString(),
    publishedAt: row.published_at?.toISOString() ?? null,
    publishAttemptCount: row.publish_attempt_count,
    lastError: row.last_error,
  };
}

function toJsonValue(value: unknown): never {
  return JSON.parse(JSON.stringify(value)) as never;
}
