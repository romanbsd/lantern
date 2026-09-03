import type { Sql } from "postgres";
import type { DerivedMemoryBackend } from "./types.js";
import { PostgresCompanyMemory } from "./postgres-memory.js";

export type MemoryProjectionStatus = {
  pending: number;
  deadLetters: number;
  oldestPendingSeconds: number | null;
  averageLatencyMs: number | null;
  indexSize: number;
  lastRebuildAt: string | null;
  backendReady: boolean;
  consistent: boolean;
  missingIds: readonly string[];
  staleIds: readonly string[];
};

export class MemoryProjectionOperations {
  private readonly memory: PostgresCompanyMemory;
  constructor(
    private readonly sql: Sql,
    private readonly backend: DerivedMemoryBackend,
  ) {
    this.memory = new PostgresCompanyMemory(sql);
  }

  async status(applicationId: string): Promise<MemoryProjectionStatus> {
    const scope = await this.scope(applicationId);
    const [rows, canonicalRows, indexResult, health] = await Promise.all([
      this.sql<
        Array<{
          pending: number;
          dead_letters: number;
          oldest_pending_seconds: number | null;
          average_latency_ms: number | null;
          last_rebuild_at: Date | null;
        }>
      >`
        SELECT count(*) FILTER (WHERE processed_at IS NULL AND dead_lettered_at IS NULL)::int AS pending,
          count(*) FILTER (WHERE dead_lettered_at IS NOT NULL)::int AS dead_letters,
          extract(epoch FROM now() - min(created_at) FILTER (WHERE processed_at IS NULL AND dead_lettered_at IS NULL))::float8 AS oldest_pending_seconds,
          avg(extract(epoch FROM processed_at - created_at) * 1000) FILTER (WHERE processed_at IS NOT NULL)::float8 AS average_latency_ms,
          max(processed_at) FILTER (WHERE operation = 'rebuild') AS last_rebuild_at
        FROM memory_outbox o
        WHERE EXISTS (SELECT 1 FROM memory_records m WHERE m.id = o.memory_id AND m.application_id = ${applicationId})
           OR (o.operation = 'rebuild' AND o.payload ->> 'applicationId' = ${applicationId})
      `,
      this.sql<Array<{ id: string }>>`
        SELECT m.id FROM memory_records m
         WHERE m.company_id = ${scope.companyId} AND m.application_id = ${applicationId}
           AND m.invalidated_at IS NULL
           AND m.valid_from <= now() AND (m.valid_until IS NULL OR m.valid_until > now())
           AND NOT EXISTS (SELECT 1 FROM memory_records newer WHERE newer.supersedes_id = m.id)
      `,
      this.backend.inspect(scope).then(
        (value) => ({ available: true as const, value }),
        () => ({
          available: false as const,
          value: { ids: [] as readonly string[], indexSize: 0 },
        }),
      ),
      this.backend.health(),
    ]);
    const row = rows[0];
    const canonicalIds = new Set(canonicalRows.map((record) => record.id));
    const indexIds = new Set(indexResult.value.ids);
    const missingIds = [...canonicalIds].filter((id) => !indexIds.has(id));
    const staleIds = [...indexIds].filter((id) => !canonicalIds.has(id));
    return {
      pending: row?.pending ?? 0,
      deadLetters: row?.dead_letters ?? 0,
      oldestPendingSeconds: row?.oldest_pending_seconds ?? null,
      averageLatencyMs: row?.average_latency_ms ?? null,
      indexSize: indexResult.value.indexSize,
      lastRebuildAt: row?.last_rebuild_at?.toISOString() ?? null,
      backendReady: health.ready && indexResult.available,
      consistent:
        indexResult.available &&
        missingIds.length === 0 &&
        staleIds.length === 0,
      missingIds,
      staleIds,
    };
  }

  async retry(applicationId: string): Promise<{ retried: number }> {
    const rows = await this.sql<Array<{ id: number }>>`
      UPDATE memory_outbox o SET dead_lettered_at = NULL, last_error = NULL,
        attempt_count = 0, next_attempt_at = now(), locked_by = NULL, locked_until = NULL
       WHERE dead_lettered_at IS NOT NULL AND (
         EXISTS (SELECT 1 FROM memory_records m WHERE m.id = o.memory_id AND m.application_id = ${applicationId})
         OR (o.operation = 'rebuild' AND o.payload ->> 'applicationId' = ${applicationId})
       ) RETURNING id
    `;
    return { retried: rows.length };
  }

  async rebuild(applicationId: string) {
    return this.memory.rebuild(await this.scope(applicationId));
  }

  private async scope(applicationId: string) {
    const rows = await this.sql<Array<{ company_id: string }>>`
      SELECT company_id FROM applications WHERE id = ${applicationId}
    `;
    if (!rows[0]) throw new Error(`Application ${applicationId} not found`);
    return { companyId: rows[0].company_id, applicationId };
  }
}
