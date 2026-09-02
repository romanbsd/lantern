import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import {
  currentLogContext,
  sanitizeForLogging,
  type AuditEvent,
  type AuditActor,
  type AuditEventInput,
  type AuditEventPage,
  type AuditEventQuery,
  type AuditStore,
} from "@lantern/observability";

type AuditRow = {
  id: string;
  occurred_at: Date;
  level: AuditEvent["level"];
  event_type: string;
  service: string;
  message: string;
  company_id: string | null;
  application_id: string | null;
  run_id: string | null;
  actor_kind: AuditActor["kind"] | null;
  actor_id: string | null;
  request_id: string | null;
  trace_id: string | null;
  correlation_id: string | null;
  source: string | null;
  metadata: Record<string, unknown>;
};

export class PostgresAuditStore implements AuditStore {
  constructor(private readonly sql: Sql) {}

  async record(input: AuditEventInput): Promise<void> {
    const context = currentLogContext();
    const metadata = sanitizeForLogging(input.metadata ?? {});
    await this.sql`
      INSERT INTO audit_events (
        id, level, event_type, service, message, company_id, application_id,
        run_id, actor_kind, actor_id, request_id, trace_id, correlation_id,
        source, metadata
      ) VALUES (
        ${randomUUID()}, ${input.level ?? "info"}, ${input.eventType},
        ${input.service}, ${input.message}, ${input.companyId ?? context.companyId ?? null},
        ${input.applicationId ?? context.applicationId ?? null},
        ${input.runId ?? context.runId ?? null},
        ${input.actor?.kind ?? context.actorKind ?? null},
        ${input.actor?.id ?? context.actorId ?? null},
        ${input.requestId ?? context.requestId ?? null},
        ${input.traceId ?? context.traceId ?? null},
        ${input.correlationId ?? context.correlationId ?? null},
        ${input.source ?? null}, ${this.sql.json(metadata as never)}
      )
    `;
  }

  async search(query: AuditEventQuery): Promise<AuditEventPage> {
    const trimmedText = query.text?.trim();
    const text = trimmedText === "" ? null : (trimmedText ?? null);
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    const rows = await this.sql<AuditRow[]>`
      SELECT id::text, occurred_at, level, event_type, service, message,
             company_id::text, application_id::text, run_id::text,
             actor_kind, actor_id, request_id, trace_id, correlation_id,
             source, metadata
        FROM audit_events
       WHERE (${text}::text IS NULL OR search_document @@ websearch_to_tsquery('simple', ${text ?? ""}))
         AND (${query.level ?? null}::text IS NULL OR level = ${query.level ?? null})
         AND (${query.eventType ?? null}::text IS NULL OR event_type = ${query.eventType ?? null})
         AND (${query.applicationId ?? null}::uuid IS NULL OR application_id = ${query.applicationId ?? null})
         AND (${query.runId ?? null}::uuid IS NULL OR run_id = ${query.runId ?? null})
         AND (${query.from ?? null}::timestamptz IS NULL OR occurred_at >= ${query.from ?? null})
         AND (${query.to ?? null}::timestamptz IS NULL OR occurred_at <= ${query.to ?? null})
         AND (${cursor?.occurredAt ?? null}::timestamptz IS NULL OR
              (occurred_at, id) < (${cursor?.occurredAt ?? null}::timestamptz, ${cursor?.id ?? null}::uuid))
       ORDER BY occurred_at DESC, id DESC
       LIMIT ${query.limit + 1}
    `;
    const hasMore = rows.length > query.limit;
    const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
    return {
      events: pageRows.map(mapAuditEvent),
      nextCursor: hasMore ? encodeCursor(pageRows.at(-1)) : null,
    };
  }

  async purgeOlderThan(retentionDays: number): Promise<number> {
    if (!Number.isInteger(retentionDays) || retentionDays < 1) {
      throw new Error("Audit retention must be a positive number of days");
    }
    const rows = await this.sql<Array<{ deleted_count: string }>>`
      WITH deleted AS (
        DELETE FROM audit_events
         WHERE occurred_at < clock_timestamp() - make_interval(days => ${retentionDays})
        RETURNING 1
      )
      SELECT count(*)::text AS deleted_count FROM deleted
    `;
    return Number(rows[0]?.deleted_count ?? 0);
  }
}

function encodeCursor(row: AuditRow | undefined): string | null {
  if (!row) return null;
  return Buffer.from(
    JSON.stringify({ occurredAt: row.occurred_at.toISOString(), id: row.id }),
    "utf8",
  ).toString("base64url");
}

function decodeCursor(cursor: string): { occurredAt: string; id: string } {
  try {
    const value = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    if (
      typeof value.occurredAt !== "string" ||
      Number.isNaN(Date.parse(value.occurredAt)) ||
      typeof value.id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        value.id,
      )
    ) {
      throw new Error("Invalid audit cursor contents");
    }
    return { occurredAt: value.occurredAt, id: value.id };
  } catch (error) {
    throw new Error("Invalid audit event cursor", { cause: error });
  }
}

function mapAuditEvent(row: AuditRow): AuditEvent {
  return {
    id: row.id,
    occurredAt: row.occurred_at.toISOString(),
    level: row.level,
    eventType: row.event_type,
    service: row.service,
    message: row.message,
    companyId: row.company_id,
    applicationId: row.application_id,
    runId: row.run_id,
    actor:
      row.actor_kind && row.actor_id
        ? { kind: row.actor_kind, id: row.actor_id }
        : null,
    requestId: row.request_id,
    traceId: row.trace_id,
    correlationId: row.correlation_id,
    source: row.source,
    metadata: row.metadata,
  };
}
