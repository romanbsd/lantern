import type { MemoryRecord } from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import type { Sql } from "postgres";
import {
  DefaultMemoryRetentionPolicy,
  assertMemoryRetentionAllowed,
  type MemoryRetentionPolicy,
} from "./policy.js";
import type {
  CompanyMemory,
  MemoryRecallQuery,
  MemoryRebuildReport,
  MemoryReflection,
} from "./types.js";

type MemoryRow = {
  id: string;
  company_id: string;
  application_id: string | null;
  memory_class: MemoryRecord["memoryClass"];
  scope: MemoryRecord["scope"];
  scope_id: string | null;
  sensitivity: MemoryRecord["sensitivity"];
  content: string;
  confidence: number;
  valid_from: Date;
  valid_until: Date | null;
  evidence_ids: string[];
  provenance: unknown;
  supersedes_id: string | null;
  invalidated_at: Date | null;
  trace_id: string;
  causation_id: string | null;
  correlation_id: string | null;
  created_by_kind: MemoryRecord["createdBy"]["kind"];
  created_by_id: string;
  created_at: Date;
};

export class MemoryNotFoundError extends Error {
  override readonly name = "MemoryNotFoundError";
}

export class PostgresCompanyMemory implements CompanyMemory {
  constructor(
    private readonly sql: Sql,
    private readonly policyForApplication: (
      applicationId: string | null,
    ) => MemoryRetentionPolicy = () => DefaultMemoryRetentionPolicy,
  ) {}

  async retain(record: MemoryRecord): Promise<MemoryRecord> {
    const parsed = parseCompanyDefinition<MemoryRecord>("MemoryRecord", record);
    assertMemoryRetentionAllowed(
      parsed,
      this.policyForApplication(parsed.applicationId),
    );
    await this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      await insertMemory(transaction, parsed);
      await enqueueMemoryOperation(transaction, parsed.id, "retain", {});
    });
    return parsed;
  }

  async recall(query: MemoryRecallQuery): Promise<readonly MemoryRecord[]> {
    const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);
    const temporal = query.temporalContext ?? new Date().toISOString();
    const permitted = query.permittedSensitivity ?? [
      "public",
      "internal",
      "confidential",
    ];
    const rows = await this.sql<MemoryRow[]>`
      SELECT m.id, m.company_id, m.application_id, m.memory_class, m.scope,
             m.scope_id, m.sensitivity, m.content, m.confidence, m.valid_from,
             m.valid_until, m.evidence_ids, m.provenance, m.supersedes_id,
             m.invalidated_at, m.trace_id, m.causation_id, m.correlation_id,
             m.created_by_kind, m.created_by_id, m.created_at
        FROM memory_records m
       WHERE m.company_id = ${query.companyId}
         AND (
           m.application_id = ${query.applicationId}
           OR (${query.includeCompanyMemory === true} AND m.application_id IS NULL)
         )
         AND (${query.memoryClass ?? null}::memory_class IS NULL OR m.memory_class = ${query.memoryClass ?? null}::memory_class)
         AND (${query.scope ?? null}::memory_scope IS NULL OR m.scope = ${query.scope ?? null}::memory_scope)
         AND (${query.scopeId ?? null}::text IS NULL OR m.scope_id = ${query.scopeId ?? null})
         AND m.sensitivity = ANY(${permitted}::data_sensitivity[])
         AND m.invalidated_at IS NULL
         AND m.valid_from <= ${temporal}
         AND (m.valid_until IS NULL OR m.valid_until > ${temporal})
         AND NOT EXISTS (
           SELECT 1 FROM memory_records newer
            WHERE newer.supersedes_id = m.id AND newer.invalidated_at IS NULL
         )
       ORDER BY m.confidence DESC, m.valid_from DESC, m.id
       LIMIT ${limit}
    `;
    return rows.map(mapMemory);
  }

  async reflect(
    question: string,
    query: MemoryRecallQuery,
  ): Promise<MemoryReflection> {
    if (!question.trim()) throw new Error("A reflection question is required");
    return {
      query: question,
      records: await this.recall(query),
      synthesis: null,
      backend: "postgres",
    };
  }

  async supersede(
    previousId: string,
    replacement: MemoryRecord,
  ): Promise<MemoryRecord> {
    const parsed = parseCompanyDefinition<MemoryRecord>(
      "MemoryRecord",
      replacement,
    );
    if (parsed.supersedesId !== previousId) {
      throw new Error("Replacement must name the memory it supersedes");
    }
    assertMemoryRetentionAllowed(
      parsed,
      this.policyForApplication(parsed.applicationId),
    );
    await this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      const previous = await transaction<
        Array<{ company_id: string; application_id: string | null }>
      >`
        SELECT company_id, application_id FROM memory_records
         WHERE id = ${previousId} AND invalidated_at IS NULL
         FOR UPDATE
      `;
      const current = previous[0];
      if (!current)
        throw new MemoryNotFoundError(`Memory not found: ${previousId}`);
      if (
        current.company_id !== parsed.companyId ||
        current.application_id !== parsed.applicationId
      ) {
        throw new Error(
          "A memory cannot supersede a record from another scope",
        );
      }
      await insertMemory(transaction, parsed);
      await enqueueMemoryOperation(transaction, parsed.id, "supersede", {
        previousId,
      });
    });
    return parsed;
  }

  async invalidate(memoryId: string, reason: string): Promise<void> {
    if (!reason.trim()) throw new Error("Invalidation requires a reason");
    await this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      const updated = await transaction<Array<{ id: string }>>`
        UPDATE memory_records
           SET invalidated_at = now(), invalidation_reason = ${reason}
         WHERE id = ${memoryId} AND invalidated_at IS NULL
        RETURNING id
      `;
      if (!updated[0])
        throw new MemoryNotFoundError(`Memory not found: ${memoryId}`);
      await enqueueMemoryOperation(transaction, memoryId, "invalidate", {
        reason,
      });
    });
  }

  async rebuild(scope: {
    companyId: string;
    applicationId: string | null;
  }): Promise<MemoryRebuildReport> {
    const rows = await this.sql<Array<{ count: number }>>`
      WITH queued AS (
        INSERT INTO memory_outbox (memory_id, operation, payload)
        SELECT id, 'rebuild', ${this.sql.json(toJsonValue(scope))}
          FROM memory_records
         WHERE company_id = ${scope.companyId}
           AND application_id IS NOT DISTINCT FROM ${scope.applicationId}
           AND invalidated_at IS NULL
        RETURNING 1
      ) SELECT count(*)::integer AS count FROM queued
    `;
    return { queued: rows[0]?.count ?? 0, scope };
  }
}

async function insertMemory(sql: Sql, record: MemoryRecord): Promise<void> {
  await sql`
    INSERT INTO memory_records (
      id, company_id, application_id, memory_class, scope, scope_id,
      sensitivity, content, confidence, valid_from, valid_until,
      evidence_ids, provenance, supersedes_id, invalidated_at, trace_id,
      causation_id, correlation_id, created_by_kind, created_by_id, created_at
    ) VALUES (
      ${record.id}, ${record.companyId}, ${record.applicationId},
      ${record.memoryClass}, ${record.scope}, ${record.scopeId ?? null},
      ${record.sensitivity}, ${record.content}, ${record.confidence},
      ${record.validFrom}, ${record.validUntil}, ${record.evidenceIds},
      ${sql.json(toJsonValue(record.provenance))}, ${record.supersedesId},
      ${record.invalidatedAt}, ${record.traceId}, ${record.causationId},
      ${record.correlationId}, ${record.createdBy.kind}, ${record.createdBy.id},
      ${record.createdAt}
    )
  `;
}

async function enqueueMemoryOperation(
  sql: Sql,
  memoryId: string | null,
  operation: "retain" | "supersede" | "invalidate" | "rebuild",
  payload: unknown,
): Promise<void> {
  await sql`
    INSERT INTO memory_outbox (memory_id, operation, payload)
    VALUES (${memoryId}, ${operation}, ${sql.json(toJsonValue(payload))})
  `;
}

function mapMemory(row: MemoryRow): MemoryRecord {
  return parseCompanyDefinition<MemoryRecord>("MemoryRecord", {
    id: row.id,
    type: "memory_record",
    schemaVersion: "1.0.0",
    companyId: row.company_id,
    applicationId: row.application_id,
    createdAt: row.created_at.toISOString(),
    createdBy: { kind: row.created_by_kind, id: row.created_by_id },
    traceId: row.trace_id,
    causationId: row.causation_id,
    correlationId: row.correlation_id,
    provenance: row.provenance,
    memoryClass: row.memory_class,
    scope: row.scope,
    scopeId: row.scope_id,
    sensitivity: row.sensitivity,
    content: row.content,
    confidence: row.confidence,
    validFrom: row.valid_from.toISOString(),
    validUntil: row.valid_until?.toISOString() ?? null,
    evidenceIds: row.evidence_ids,
    supersedesId: row.supersedes_id,
    invalidatedAt: row.invalidated_at?.toISOString() ?? null,
  });
}

function toJsonValue(value: unknown): never {
  return JSON.parse(JSON.stringify(value)) as never;
}
