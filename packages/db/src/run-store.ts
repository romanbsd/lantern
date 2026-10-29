import type { AgentMessage, Run } from "@lantern/company-model";
import {
  companySchemaDocument,
  parseCompanyDefinition,
} from "@lantern/company-model";
import {
  ApplicationIdSchema,
  growthMissionCapability,
  ga4CollectionCapability,
  searchConsoleCollectionCapability,
  storeReportCollectionCapability,
} from "@lantern/contracts";
import {
  createLogger,
  normalizeError,
  type LanternLogger,
} from "@lantern/observability";
import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import { PostgresAuditStore } from "./audit-store.js";
import { canonicalSha256 } from "./canonical-json.js";

type RunRow = {
  id: string;
  company_id: string;
  application_id: string;
  parent_run_id: string | null;
  role: string;
  role_revision: string | null;
  capability: string;
  status: Run["status"];
  input: unknown;
  output: unknown;
  error: unknown;
  trace_id: string;
  causation_id: string | null;
  correlation_id: string | null;
  requested_by_kind: Run["createdBy"]["kind"];
  requested_by_id: string;
  created_at: Date;
  started_at: Date | null;
  completed_at: Date | null;
};

export type TransactionalEnqueue = (transaction: Sql) => Promise<string>;
export type TransactionalReplay = (transaction: Sql) => Promise<boolean>;
export type DeadLetterRecoveryRequest = {
  companyId: string;
  applicationId: string;
  runId: string;
  actorId: string;
  reason: string;
};
export type CompletedRunSummary = Pick<
  Run,
  "id" | "applicationId" | "completedAt" | "output" | "capability"
>;

export class RunNotFoundError extends Error {
  override readonly name = "RunNotFoundError";
}

export class InvalidRunTransitionError extends Error {
  override readonly name = "InvalidRunTransitionError";
}

export async function createQueuedInTransaction(
  transaction: Sql,
  run: Run,
  command: AgentMessage,
  idempotencyKey: string,
  enqueue: TransactionalEnqueue,
): Promise<Run> {
  parseCompanyDefinition<Run>("Run", run);
  parseCompanyDefinition<AgentMessage>("AgentMessage", command);
  if (run.status !== "queued" || command.kind !== "command")
    throw new InvalidRunTransitionError(
      "A new run must be queued with a command message",
    );
  if (run.id !== command.runId || run.applicationId !== command.applicationId)
    throw new InvalidRunTransitionError(
      "Run and command identifiers must use the same application scope",
    );
  await transaction`
    INSERT INTO agent_runs (
      id, company_id, application_id, parent_run_id, role, role_revision, capability,
      status, input, idempotency_key, trace_id, causation_id,
      correlation_id, requested_by_kind, requested_by_id, created_at
    ) VALUES (
      ${run.id}, ${run.companyId}, ${run.applicationId}, ${run.parentRunId},
      ${run.role}, ${run.roleRevision ?? null}, ${run.capability}, 'queued',
      ${transaction.json(toJsonValue(run.input))}, ${idempotencyKey}, ${run.traceId},
      ${run.causationId}, ${run.correlationId}, ${run.createdBy.kind},
      ${run.createdBy.id}, ${run.createdAt}
    )
  `;
  await insertMessage(transaction, command);
  const queueJobId = await enqueue(transaction);
  await transaction`UPDATE agent_runs SET queue_job_id = ${queueJobId} WHERE id = ${run.id}`;
  return run;
}

export class PostgresRunStore {
  constructor(
    private readonly sql: Sql,
    private readonly logger: LanternLogger = createLogger({
      service: "lantern-db",
    }),
  ) {}

  async createQueued(
    run: Run,
    command: AgentMessage,
    idempotencyKey: string,
    enqueue: TransactionalEnqueue,
  ): Promise<Run> {
    await this.sql.begin((rawTransaction) =>
      createQueuedInTransaction(
        rawTransaction as unknown as Sql,
        run,
        command,
        idempotencyKey,
        enqueue,
      ),
    );
    return run;
  }

  async get(applicationId: string, runId: string): Promise<Run | null> {
    const rows = await this.sql<RunRow[]>`
      SELECT id, company_id, application_id, parent_run_id, role, role_revision, capability,
             status, input, output, error, trace_id, causation_id,
             correlation_id, requested_by_kind, requested_by_id, created_at,
             started_at, completed_at
        FROM agent_runs
       WHERE application_id = ${applicationId} AND id = ${runId}
    `;
    return rows[0] ? mapRun(rows[0]) : null;
  }

  async getByIdempotency(
    applicationId: string,
    capability: string,
    idempotencyKey: string,
  ): Promise<Run | null> {
    const rows = await this.sql<RunRow[]>`
      SELECT id, company_id, application_id, parent_run_id, role, role_revision, capability,
             status, input, output, error, trace_id, causation_id,
             correlation_id, requested_by_kind, requested_by_id, created_at,
             started_at, completed_at
        FROM agent_runs
       WHERE application_id = ${applicationId}
         AND capability = ${capability}
         AND idempotency_key = ${idempotencyKey}
    `;
    return rows[0] ? mapRun(rows[0]) : null;
  }

  async getById(runId: string): Promise<Run | null> {
    const rows = await this.sql<RunRow[]>`
      SELECT id, company_id, application_id, parent_run_id, role, role_revision, capability,
             status, input, output, error, trace_id, causation_id,
             correlation_id, requested_by_kind, requested_by_id, created_at,
             started_at, completed_at
        FROM agent_runs WHERE id = ${runId}
    `;
    return rows[0] ? mapRun(rows[0]) : null;
  }

  async listRecentCompleted(
    applicationId: string,
    capability: string,
  ): Promise<Run[]> {
    const scope = ApplicationIdSchema.parse(applicationId);
    if (!capability.trim()) throw new TypeError("Capability is required");
    const rows = await this.sql<RunRow[]>`
      SELECT id, company_id, application_id, parent_run_id, role, role_revision, capability,
             status, input, output, error, trace_id, causation_id,
             correlation_id, requested_by_kind, requested_by_id, created_at,
             started_at, completed_at
        FROM agent_runs
       WHERE application_id = ${scope} AND capability = ${capability} AND status = 'completed'
       ORDER BY completed_at DESC, id DESC
       LIMIT 5
    `;
    return rows.map(mapRun);
  }

  async listRecent(applicationId: string, capability: string): Promise<Run[]> {
    const scope = ApplicationIdSchema.parse(applicationId);
    if (!capability.trim()) throw new TypeError("Capability is required");
    const rows = await this.sql<RunRow[]>`
      SELECT * FROM agent_runs
       WHERE application_id = ${scope} AND capability = ${capability}
       ORDER BY created_at DESC, id DESC LIMIT 5
    `;
    return rows.map(mapRun);
  }

  /** Stable scoped child operations; active jobs sort first so a new cycle cannot overlap. */
  async listMissionRuns(
    applicationId: string,
    missionId: string,
  ): Promise<Run[]> {
    const scope = ApplicationIdSchema.parse(applicationId);
    const mission = ApplicationIdSchema.parse(missionId);
    const rows = await this.sql<RunRow[]>`
      SELECT * FROM agent_runs
       WHERE application_id = ${scope}
         AND idempotency_key LIKE ${`mission:${mission}:%`}
       ORDER BY (status <> 'completed') DESC, created_at DESC, id DESC
       LIMIT 100
    `;
    return rows.map(mapRun);
  }

  async listChildren(
    applicationId: string,
    parentRunId: string,
  ): Promise<Run[]> {
    const rows = await this.sql<RunRow[]>`
      SELECT id, company_id, application_id, parent_run_id, role, role_revision, capability,
             status, input, output, error, trace_id, causation_id,
             correlation_id, requested_by_kind, requested_by_id, created_at,
             started_at, completed_at
        FROM agent_runs
       WHERE application_id = ${applicationId} AND parent_run_id = ${parentRunId}
       ORDER BY created_at, id
    `;
    return rows.map(mapRun);
  }

  async markRunning(runId: string): Promise<Run> {
    // pg-boss can redeliver after a worker dies while the durable run is still
    // marked running. Treat that state as a new attempt; terminal states remain
    // protected by the transition predicate.
    return this.transition(runId, ["queued", "running"], "running", {
      started: true,
      incrementAttempt: true,
    });
  }

  async requeueDeadLetter(
    request: DeadLetterRecoveryRequest,
    replay: TransactionalReplay,
  ): Promise<Run> {
    const { companyId, applicationId, runId } = request;
    ApplicationIdSchema.parse(applicationId);
    ApplicationIdSchema.parse(companyId);
    ApplicationIdSchema.parse(runId);
    const actorId = request.actorId.trim();
    const reason = request.reason.trim();
    if (!actorId || actorId.length > 200 || !reason || reason.length > 500)
      throw new InvalidRunTransitionError(
        "Recovery requires an operator and a bounded reason",
      );
    const run = await this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      const locked = await transaction<
        Array<RunRow & { queue_job_id: string | null }>
      >`
        SELECT r.* FROM agent_runs r JOIN applications a ON a.id = r.application_id
         WHERE r.id = ${runId} AND r.application_id = ${applicationId}
           AND r.company_id = ${companyId} AND a.company_id = ${companyId}
         FOR UPDATE OF r
      `;
      if (!locked[0]) throw new RunNotFoundError(`Run not found: ${runId}`);
      if (locked[0].status !== "dead_letter") {
        throw new InvalidRunTransitionError(
          `Cannot replay run ${runId} from ${locked[0].status}`,
        );
      }
      if (
        ![
          ga4CollectionCapability,
          searchConsoleCollectionCapability,
          storeReportCollectionCapability,
        ].includes(locked[0].capability) ||
        locked[0].queue_job_id !== runId
      )
        throw new InvalidRunTransitionError(
          "Only explicitly supported read-only collection runs with a matching queue identity can be recovered",
        );
      if (!(await replay(transaction))) {
        throw new InvalidRunTransitionError(
          `Queue job ${runId} is not in a replayable terminal state`,
        );
      }
      // Attempt startup clears live output/error. Preserve the terminal snapshot
      // in scoped message history first, never in operational/audit logs.
      const sequences = await transaction<
        Array<{ next_sequence: number | string }>
      >`
        SELECT COALESCE(MAX(sequence), -1) + 1 AS next_sequence
          FROM agent_messages WHERE run_id = ${runId}
      `;
      const sequence = Number(sequences[0]?.next_sequence ?? 0);
      const previous = mapRun(locked[0]);
      const recoveryMessage = parseCompanyDefinition<AgentMessage>(
        "AgentMessage",
        {
          type: "agent_message",
          schemaVersion: "1.0.0",
          id: randomUUID(),
          companyId,
          applicationId,
          createdAt: new Date().toISOString(),
          createdBy: { kind: "human", id: actorId },
          traceId: previous.traceId,
          causationId: runId,
          correlationId: previous.correlationId,
          provenance: [],
          runId,
          sender: actorId,
          recipient: "lantern",
          kind: "progress",
          capability: previous.capability,
          payload: {
            eventType: "run.recovery.prepared",
            previousOutput: previous.output,
            previousError: previous.error,
            previousCompletedAt: previous.completedAt,
            reason,
          },
          schemaRef: "https://lantern.local/schemas/company/1.0.0",
          schemaHash: canonicalSha256(companySchemaDocument()),
          idempotencyKey: `${runId}:recovery:${String(sequence)}`,
          sequence,
          deadline: null,
          replyTo: null,
        },
      );
      await insertMessage(transaction, recoveryMessage);
      const rows = await transaction<RunRow[]>`
        UPDATE agent_runs
           SET status = 'queued', completed_at = NULL
         WHERE id = ${runId} AND application_id = ${applicationId}
           AND company_id = ${companyId} AND status = 'dead_letter'
        RETURNING id, company_id, application_id, parent_run_id, role,
                  role_revision, capability, status, input, output, error, trace_id,
                  causation_id, correlation_id, requested_by_kind,
                  requested_by_id, created_at, started_at, completed_at
      `;
      if (!rows[0]) throw new Error("Dead-letter replay lost its row lock");
      // Keep previous output/error, failure messages and accounting. Audit must
      // commit with recovery, not become a best-effort post-commit side effect.
      await new PostgresAuditStore(transaction).record({
        eventType: "run.dead_letter.replayed",
        service: "lantern-db",
        message: "Read-only dead-letter run returned to its durable queue",
        companyId,
        applicationId,
        runId,
        actor: { kind: "human", id: actorId },
        metadata: {
          reason,
          capability: rows[0].capability,
          previousStatus: "dead_letter",
        },
      });
      return mapRun(rows[0]);
    });
    this.logger.info(
      {
        eventType: "run.dead_letter.replayed",
        companyId,
        applicationId,
        runId,
        actor: { kind: "human", id: actorId },
      },
      "Read-only dead-letter run returned to its durable queue",
    );
    return run;
  }

  async markWaiting(runId: string): Promise<Run> {
    return this.transition(runId, ["running"], "waiting");
  }

  async markRetryQueued(runId: string): Promise<Run> {
    return this.transition(runId, ["running", "waiting"], "queued");
  }

  async completeIfRunning(runId: string, output: unknown): Promise<Run | null> {
    const rows = await this.sql<RunRow[]>`
      UPDATE agent_runs
         SET output = ${this.sql.json(toJsonValue(output))},
             status = 'completed', completed_at = now()
       WHERE id = ${runId} AND status IN ('running', 'waiting')
      RETURNING id, company_id, application_id, parent_run_id, role,
                role_revision, capability, status, input, output, error, trace_id,
                causation_id, correlation_id, requested_by_kind,
                requested_by_id, created_at, started_at, completed_at
    `;
    if (!rows[0]) return null;
    await this.requestMissionWake(rows[0]);
    return mapRun(rows[0]);
  }

  async recordCancelledOutput(runId: string, output: unknown): Promise<Run> {
    const rows = await this.sql<RunRow[]>`
      UPDATE agent_runs SET output = ${this.sql.json(toJsonValue(output))}
       WHERE id = ${runId} AND status = 'cancelled'
      RETURNING id, company_id, application_id, parent_run_id, role,
                role_revision, capability, status, input, output, error, trace_id,
                causation_id, correlation_id, requested_by_kind,
                requested_by_id, created_at, started_at, completed_at
    `;
    if (!rows[0]) {
      const current = await this.requireRun(runId);
      throw new InvalidRunTransitionError(
        `Cannot record cancelled output for run ${runId} from ${current.status}`,
      );
    }
    return mapRun(rows[0]);
  }

  async fail(
    runId: string,
    error: { code: string; message: string; retryable: boolean },
    deadLetter = false,
  ): Promise<Run> {
    return this.transition(
      runId,
      ["queued", "running", "waiting"],
      deadLetter ? "dead_letter" : "failed",
      { error, completed: true },
    );
  }

  async requestCancellation(runId: string, actorId: string): Promise<Run> {
    const rows = await this.sql<RunRow[]>`
      UPDATE agent_runs
         SET status = 'cancelled', cancel_requested_at = now(),
             completed_at = now(), cancelled_by = ${actorId}, error = NULL
       WHERE id = ${runId}
         AND status IN ('queued', 'running', 'waiting')
      RETURNING id, company_id, application_id, parent_run_id, role,
                role_revision, capability, status, input, output, error, trace_id,
                causation_id, correlation_id, requested_by_kind,
                requested_by_id, created_at, started_at, completed_at
    `;
    if (!rows[0]) return this.requireRun(runId);
    await this.requestMissionWake(rows[0]);
    return mapRun(rows[0]);
  }

  async appendMessage(message: AgentMessage): Promise<void> {
    parseCompanyDefinition<AgentMessage>("AgentMessage", message);
    await insertMessage(this.sql, message);
  }

  async appendNextMessage(
    message: Omit<
      AgentMessage,
      "id" | "idempotencyKey" | "sequence" | "createdAt"
    >,
    now = new Date(),
  ): Promise<AgentMessage> {
    return this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      const locked = await transaction<Array<{ id: string }>>`
        SELECT id FROM agent_runs WHERE id = ${message.runId} FOR UPDATE
      `;
      if (!locked[0])
        throw new RunNotFoundError(`Run not found: ${message.runId}`);
      const sequences = await transaction<
        Array<{ next_sequence: number | string }>
      >`
        SELECT COALESCE(MAX(sequence), -1) + 1 AS next_sequence
          FROM agent_messages WHERE run_id = ${message.runId}
      `;
      // PostgreSQL returns bigint aggregates as strings; normalize before the
      // canonical message validator and idempotency-key construction.
      const nextSequence = Number(sequences[0]?.next_sequence ?? 0);
      const next: AgentMessage = {
        ...message,
        id: randomUUID(),
        idempotencyKey: `${message.runId}:${message.kind}:${String(nextSequence)}`,
        sequence: nextSequence,
        createdAt: now.toISOString(),
      };
      parseCompanyDefinition<AgentMessage>("AgentMessage", next);
      await insertMessage(transaction, next);
      return next;
    });
  }

  private async transition(
    runId: string,
    allowed: readonly Run["status"][],
    status: Run["status"],
    changes: {
      output?: unknown;
      error?: unknown;
      started?: boolean;
      completed?: boolean;
      incrementAttempt?: boolean;
    } = {},
  ): Promise<Run> {
    const rows = await this.sql<RunRow[]>`
      UPDATE agent_runs
         SET status = ${status},
             output = ${changes.output === undefined ? null : this.sql.json(toJsonValue(changes.output))},
             error = ${changes.error === undefined ? null : this.sql.json(toJsonValue(changes.error))},
             started_at = CASE WHEN ${changes.started ?? false} THEN now() ELSE started_at END,
             completed_at = CASE WHEN ${changes.completed ?? false} THEN now() ELSE completed_at END,
             attempt_count = attempt_count + ${changes.incrementAttempt ? 1 : 0}
       WHERE id = ${runId} AND status = ANY(${this.sql.array([...allowed])}::agent_run_status[])
      RETURNING id, company_id, application_id, parent_run_id, role,
                role_revision, capability, status, input, output, error, trace_id,
                causation_id, correlation_id, requested_by_kind,
                requested_by_id, created_at, started_at, completed_at
    `;
    if (!rows[0]) {
      const current = await this.requireRun(runId);
      throw new InvalidRunTransitionError(
        `Cannot transition run ${runId} from ${current.status} to ${status}`,
      );
    }
    if (changes.completed) await this.requestMissionWake(rows[0]);
    return mapRun(rows[0]);
  }

  private async requestMissionWake(run: RunRow): Promise<void> {
    if (
      run.requested_by_kind !== "service" ||
      run.requested_by_id !== "growth-mission" ||
      run.capability === growthMissionCapability ||
      !run.completed_at ||
      run.input === null ||
      typeof run.input !== "object" ||
      !("missionId" in run.input) ||
      typeof run.input.missionId !== "string"
    )
      return;
    const missionId = run.input.missionId;
    try {
      // Persist terminal work BEFORE this optional wake. If the process dies or
      // the wake fails, the normal cron recovers from the durable child result;
      // provider work must never be retried because a handoff failed.
      // Advancing both cursors preserves next_run_at >= next_scheduled_at. The
      // existing planner emits one off-cycle occurrence, then returns to cron.
      // Stay beyond a consumed occurrence by a full millisecond; a smaller
      // offset would be lost when the scheduler converts timestamps to Date.
      const schedules = await this.sql<Array<{ id: string }>>`
        UPDATE run_schedules schedule
           SET next_scheduled_at = GREATEST(${run.completed_at}, schedule.last_scheduled_at + interval '1 millisecond'),
               next_run_at = GREATEST(${run.completed_at}, schedule.last_scheduled_at + interval '1 millisecond'), updated_at = now()
          FROM applications application
         WHERE schedule.application_id = ${run.application_id}
           AND schedule.company_id = ${run.company_id}
           AND application.id = schedule.application_id
           AND application.company_id = schedule.company_id
           AND application.status = 'active'
           AND schedule.enabled AND schedule.jitter_seconds = 0
           AND schedule.template->>'capability' = ${growthMissionCapability}
           AND schedule.template #>> '{input,missionId}' = ${missionId}
           AND schedule.next_scheduled_at > GREATEST(${run.completed_at}, schedule.last_scheduled_at + interval '1 millisecond')
        RETURNING schedule.id
      `;
      for (const schedule of schedules)
        this.logger.info(
          {
            eventType: "growth_mission.wake_requested",
            companyId: run.company_id,
            applicationId: run.application_id,
            runId: run.id,
            missionId,
            scheduleId: schedule.id,
            actor: { kind: "service", id: "growth-mission" },
            terminalStatus: run.status,
          },
          "Mission child outcome saved; existing schedule brought forward",
        );
    } catch (error) {
      this.logger.warn(
        {
          eventType: "growth_mission.wake_failed",
          companyId: run.company_id,
          applicationId: run.application_id,
          runId: run.id,
          missionId,
          actor: { kind: "service", id: "growth-mission" },
          errorCode: "wake_update_failed",
          err: normalizeError(error),
        },
        "Mission child outcome is saved; normal schedule will recover the handoff",
      );
    }
  }

  private async requireRun(runId: string): Promise<Run> {
    const rows = await this.sql<RunRow[]>`
      SELECT id, company_id, application_id, parent_run_id, role, role_revision, capability,
             status, input, output, error, trace_id, causation_id,
             correlation_id, requested_by_kind, requested_by_id, created_at,
             started_at, completed_at
        FROM agent_runs WHERE id = ${runId}
    `;
    if (!rows[0]) throw new RunNotFoundError(`Run not found: ${runId}`);
    return mapRun(rows[0]);
  }
}

async function insertMessage(sql: Sql, message: AgentMessage): Promise<void> {
  await sql`
    INSERT INTO agent_messages (
      id, company_id, application_id, run_id, sender, recipient, kind,
      capability, payload, schema_ref, schema_hash, idempotency_key,
      sequence, deadline, reply_to, trace_id, causation_id, correlation_id,
      created_by_kind, created_by_id, created_at
    ) VALUES (
      ${message.id}, ${message.companyId}, ${message.applicationId},
      ${message.runId}, ${message.sender}, ${message.recipient},
      ${message.kind}, ${message.capability}, ${sql.json(toJsonValue(message.payload))},
      ${message.schemaRef}, ${message.schemaHash}, ${message.idempotencyKey},
      ${message.sequence}, ${message.deadline}, ${message.replyTo},
      ${message.traceId}, ${message.causationId}, ${message.correlationId},
      ${message.createdBy.kind}, ${message.createdBy.id}, ${message.createdAt}
    )
  `;
}

function toJsonValue(value: unknown): never {
  return JSON.parse(JSON.stringify(value)) as never;
}

function mapRun(row: RunRow): Run {
  return parseCompanyDefinition<Run>("Run", {
    id: row.id,
    type: "run",
    schemaVersion: "1.0.0",
    companyId: row.company_id,
    applicationId: row.application_id,
    createdAt: row.created_at.toISOString(),
    createdBy: { kind: row.requested_by_kind, id: row.requested_by_id },
    traceId: row.trace_id,
    causationId: row.causation_id,
    correlationId: row.correlation_id,
    provenance: [],
    role: row.role,
    roleRevision: row.role_revision,
    capability: row.capability,
    status: row.status,
    input: row.input,
    output: row.output,
    error: row.error,
    parentRunId: row.parent_run_id,
    startedAt: row.started_at?.toISOString() ?? null,
    completedAt: row.completed_at?.toISOString() ?? null,
  });
}
