import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import {
  addTelemetryCounter,
  normalizeError,
  recordOperationalAlert,
  recordTelemetryHistogram,
  resolveOperationalAlert,
  withTelemetrySpan,
  type LanternLogger,
  type OperationalAlertRecorder,
} from "@lantern/observability";
import { mapMemoryRow, type MemoryRow } from "./postgres-memory.js";
import type { DerivedMemoryBackend } from "./types.js";

export type MemoryOutboxTask = {
  id: number;
  memoryId: string | null;
  operation: "retain" | "supersede" | "invalidate" | "rebuild";
  payload: unknown;
  attemptCount: number;
};

export interface MemoryOutboxProjectionStore {
  claim(
    workerId: string,
    limit?: number,
    leaseDurationMs?: number,
  ): Promise<readonly MemoryOutboxTask[]>;
  records(
    task: MemoryOutboxTask,
  ): Promise<readonly ReturnType<typeof mapMemoryRow>[]>;
  acknowledge(id: number, workerId: string): Promise<void>;
  reject(
    id: number,
    workerId: string,
    message: string,
    maxAttempts: number,
    delayMs: number,
  ): Promise<void>;
  health?(): Promise<{
    pending: number;
    deadLettered: number;
    lagSeconds: number | null;
  }>;
}

type TaskRow = {
  id: number;
  memory_id: string | null;
  operation: MemoryOutboxTask["operation"];
  payload: unknown;
  attempt_count: number;
};

export class PostgresMemoryOutboxStore {
  constructor(private readonly sql: Sql) {}

  async claim(
    workerId: string,
    limit = 25,
    leaseDurationMs = 60_000,
  ): Promise<readonly MemoryOutboxTask[]> {
    const lockedUntil = new Date(Date.now() + leaseDurationMs).toISOString();
    const rows = await this.sql<TaskRow[]>`
      WITH candidates AS (
        SELECT id FROM memory_outbox
         WHERE processed_at IS NULL AND dead_lettered_at IS NULL
           AND next_attempt_at <= now()
           AND (locked_until IS NULL OR locked_until <= now())
         ORDER BY next_attempt_at, created_at, id
         FOR UPDATE SKIP LOCKED
         LIMIT ${Math.min(Math.max(limit, 1), 100)}
      )
      UPDATE memory_outbox item
         SET locked_by = ${workerId}, locked_until = ${lockedUntil}
        FROM candidates
       WHERE item.id = candidates.id
      RETURNING item.id, item.memory_id, item.operation, item.payload,
                item.attempt_count
    `;
    return rows.map((row) => ({
      id: row.id,
      memoryId: row.memory_id,
      operation: row.operation,
      payload: row.payload,
      attemptCount: row.attempt_count,
    }));
  }

  async records(
    task: MemoryOutboxTask,
  ): Promise<readonly ReturnType<typeof mapMemoryRow>[]> {
    if (task.memoryId) {
      const rows = await this.sql<
        MemoryRow[]
      >`${memorySelect(this.sql)} WHERE id = ${task.memoryId}`;
      return rows.map(mapMemoryRow);
    }
    const scope = parseRebuildScope(task.payload);
    const rows = await this.sql<MemoryRow[]>`
      ${memorySelect(this.sql)}
       WHERE company_id = ${scope.companyId}
         AND application_id IS NOT DISTINCT FROM ${scope.applicationId}
         AND invalidated_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM memory_records newer
            WHERE newer.supersedes_id = memory_records.id
         )
       ORDER BY created_at, id
    `;
    return rows.map(mapMemoryRow);
  }

  async acknowledge(id: number, workerId: string): Promise<void> {
    const rows = await this.sql<Array<{ id: number }>>`
      UPDATE memory_outbox
         SET processed_at = now(), attempt_count = attempt_count + 1,
             last_error = NULL, locked_by = NULL, locked_until = NULL
       WHERE id = ${id} AND processed_at IS NULL AND locked_by = ${workerId}
      RETURNING id
    `;
    if (!rows[0])
      throw new Error(`Memory outbox lease is stale: ${String(id)}`);
  }

  async reject(
    id: number,
    workerId: string,
    message: string,
    maxAttempts: number,
    delayMs: number,
  ): Promise<void> {
    const nextAttemptAt = new Date(
      Date.now() + Math.max(delayMs, 0),
    ).toISOString();
    const rows = await this.sql<Array<{ id: number }>>`
      UPDATE memory_outbox
         SET attempt_count = attempt_count + 1,
             last_error = ${message.slice(0, 4_000)}, next_attempt_at = ${nextAttemptAt},
             dead_lettered_at = CASE WHEN attempt_count + 1 >= ${maxAttempts}
               THEN now() ELSE dead_lettered_at END,
             locked_by = NULL, locked_until = NULL
       WHERE id = ${id} AND processed_at IS NULL AND locked_by = ${workerId}
      RETURNING id
    `;
    if (!rows[0])
      throw new Error(`Memory outbox lease is stale: ${String(id)}`);
  }

  async health(): Promise<{
    pending: number;
    deadLettered: number;
    lagSeconds: number | null;
  }> {
    const [row] = await this.sql<
      Array<{
        pending: number;
        dead_lettered: number;
        lag_seconds: number | null;
      }>
    >`
      SELECT count(*) FILTER (
               WHERE processed_at IS NULL AND dead_lettered_at IS NULL
             )::int AS pending,
             count(*) FILTER (WHERE dead_lettered_at IS NOT NULL)::int
               AS dead_lettered,
             extract(epoch FROM now() - min(created_at) FILTER (
               WHERE processed_at IS NULL AND dead_lettered_at IS NULL
             ))::float8 AS lag_seconds
        FROM memory_outbox
    `;
    return {
      pending: row?.pending ?? 0,
      deadLettered: row?.dead_lettered ?? 0,
      lagSeconds: row?.lag_seconds ?? null,
    };
  }
}

export class MemoryOutboxProjector {
  private readonly workerId = `memory-projector:${randomUUID()}`;
  private timer: NodeJS.Timeout | undefined;
  private draining = false;

  constructor(
    private readonly store: MemoryOutboxProjectionStore,
    private readonly backend: DerivedMemoryBackend,
    private readonly logger: LanternLogger,
    private readonly options: {
      pollIntervalMs: number;
      leaseDurationMs: number;
      batchSize: number;
      maxAttempts: number;
    },
    private readonly alerts?: OperationalAlertRecorder,
  ) {}

  start(): void {
    this.timer = setInterval(
      () =>
        void this.drain().catch((error: unknown) => {
          this.logger.error(
            {
              err: normalizeError(error),
              eventType: "memory.projector_failed",
            },
            "Memory projector failed",
          );
        }),
      this.options.pollIntervalMs,
    );
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async drain(): Promise<number> {
    if (this.draining) return 0;
    this.draining = true;
    try {
      const tasks = await this.store.claim(
        this.workerId,
        this.options.batchSize,
        this.options.leaseDurationMs,
      );
      for (const task of tasks) {
        await withTelemetrySpan(
          "lantern.memory.project",
          { "lantern.memory.operation": task.operation },
          () => this.process(task),
        );
      }
      recordTelemetryHistogram(
        "lantern_memory_projection_batch_size",
        tasks.length,
      );
      if (this.store.health) {
        const health = await this.store.health();
        recordTelemetryHistogram(
          "lantern_memory_projection_pending",
          health.pending,
        );
        recordTelemetryHistogram(
          "lantern_memory_projection_dead_lettered",
          health.deadLettered,
        );
        if (health.lagSeconds !== null) {
          recordTelemetryHistogram(
            "lantern_memory_projection_lag_seconds",
            health.lagSeconds,
          );
        }
      }
      return tasks.length;
    } finally {
      this.draining = false;
    }
  }

  private async process(task: MemoryOutboxTask): Promise<void> {
    const startedAt = process.hrtime.bigint();
    try {
      if (task.operation === "invalidate") {
        if (!task.memoryId) throw new Error("Invalidate task has no memory ID");
        const [record] = await this.store.records(task);
        if (!record) throw new Error("Memory projection record was not found");
        await this.backend.remove(record);
      } else {
        const records = await this.store.records(task);
        if (records.length === 0 && task.operation !== "rebuild")
          throw new Error("Memory projection record was not found");
        if (task.operation === "supersede") {
          const previousId = parsePreviousId(task.payload);
          const [previous] = await this.store.records({
            ...task,
            memoryId: previousId,
          });
          if (!previous)
            throw new Error(
              "Superseded memory projection record was not found",
            );
          await this.backend.remove(previous);
        }
        if (task.operation === "rebuild") {
          await this.backend.replace(parseRebuildScope(task.payload), records);
        } else {
          for (const record of records) await this.backend.index(record);
        }
      }
      await this.store.acknowledge(task.id, this.workerId);
      await resolveOperationalAlert(
        this.alerts,
        this.logger,
        `memory-projection:${String(task.id)}:failed`,
      );
      addTelemetryCounter("lantern_memory_projections_total", 1, {
        operation: task.operation,
        outcome: "succeeded",
      });
    } catch (error) {
      await this.store.reject(
        task.id,
        this.workerId,
        error instanceof Error
          ? error.message
          : "Unknown memory projection failure",
        this.options.maxAttempts,
        Math.min(300_000, 1_000 * 2 ** task.attemptCount),
      );
      this.logger.error(
        {
          err: normalizeError(error),
          eventType: "memory.projection_failed",
          outboxId: task.id,
        },
        "Memory projection failed",
      );
      const deadLettered = task.attemptCount + 1 >= this.options.maxAttempts;
      addTelemetryCounter("lantern_memory_projections_total", 1, {
        operation: task.operation,
        outcome: deadLettered ? "dead_lettered" : "retry",
      });
      await recordOperationalAlert(this.alerts, this.logger, {
        fingerprint: `memory-projection:${String(task.id)}:failed`,
        kind: deadLettered
          ? "memory_projection.dead_lettered"
          : "memory_projection.retrying",
        severity: deadLettered ? "critical" : "warning",
        message:
          error instanceof Error
            ? error.message
            : "Unknown memory projection failure",
        details: {
          outboxId: task.id,
          operation: task.operation,
          attempt: task.attemptCount + 1,
        },
      });
    } finally {
      recordTelemetryHistogram(
        "lantern_memory_projection_duration_milliseconds",
        Number(process.hrtime.bigint() - startedAt) / 1e6,
        { operation: task.operation },
      );
    }
  }
}

function parsePreviousId(payload: unknown): string {
  if (!payload || typeof payload !== "object")
    throw new Error("Invalid supersede payload");
  const previousId = (payload as Record<string, unknown>).previousId;
  if (typeof previousId !== "string")
    throw new Error("Invalid supersede payload");
  return previousId;
}

function memorySelect(sql: Sql) {
  return sql`SELECT id, company_id, application_id, memory_class, scope, scope_id,
    sensitivity, content, confidence, valid_from, valid_until, evidence_ids,
    provenance, supersedes_id, invalidated_at, trace_id, causation_id,
    correlation_id, created_by_kind, created_by_id, created_at FROM memory_records`;
}

function parseRebuildScope(payload: unknown): {
  companyId: string;
  applicationId: string | null;
} {
  if (!payload || typeof payload !== "object")
    throw new Error("Invalid rebuild scope");
  const value = payload as Record<string, unknown>;
  const companyId = value.companyId;
  const applicationId = value.applicationId;
  if (
    typeof companyId !== "string" ||
    (applicationId !== null && typeof applicationId !== "string")
  )
    throw new Error("Invalid rebuild scope");
  return { companyId, applicationId };
}
