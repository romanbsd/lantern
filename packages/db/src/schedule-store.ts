import type { RunSchedule, ScheduleRunTemplate } from "@lantern/contracts";
import {
  RunScheduleSchema,
  ScheduleRunTemplateSchema,
} from "@lantern/contracts";
import { planScheduleTick } from "@lantern/core";
import type { Sql } from "postgres";

type ScheduleRow = {
  id: string;
  company_id: string;
  application_id: string;
  name: string;
  cron_expression: string;
  timezone: string;
  jitter_seconds: number;
  misfire_policy: RunSchedule["misfirePolicy"];
  misfire_grace_seconds: number;
  max_catch_up_runs: number;
  enabled: boolean;
  template: unknown;
  version: number;
  next_scheduled_at: Date;
  next_run_at: Date;
  last_scheduled_at: Date | null;
  last_run_id: string | null;
  skipped_occurrences: string;
  created_by: string;
  created_at: Date;
  updated_at: Date;
};

type ClaimedOccurrenceRow = {
  application_id: string;
  schedule_id: string;
  scheduled_at: Date;
  due_at: Date;
  attempt_count: number;
  company_id: string;
  template: unknown;
};

export type ClaimedScheduleOccurrence = {
  applicationId: string;
  scheduleId: string;
  scheduledAt: string;
  dueAt: string;
  attemptCount: number;
  companyId: string;
  template: ScheduleRunTemplate;
  idempotencyKey: string;
};

export class RunScheduleNotFoundError extends Error {
  override readonly name = "RunScheduleNotFoundError";
}

export class RunScheduleConflictError extends Error {
  override readonly name = "RunScheduleConflictError";
}

export class RunScheduleStateError extends Error {
  override readonly name = "RunScheduleStateError";
}

export interface RunScheduleStore {
  applicationCompanyId(applicationId: string): Promise<string | null>;
  create(schedule: RunSchedule): Promise<RunSchedule>;
  get(applicationId: string, scheduleId: string): Promise<RunSchedule | null>;
  list(applicationId: string): Promise<readonly RunSchedule[]>;
  update(schedule: RunSchedule, expectedVersion: number): Promise<RunSchedule>;
  claimDue(
    now: Date,
    owner: string,
    leaseDurationMs: number,
    limit: number,
  ): Promise<readonly ClaimedScheduleOccurrence[]>;
  markEnqueued(
    occurrence: ClaimedScheduleOccurrence,
    owner: string,
    runId: string,
    now?: Date,
  ): Promise<void>;
  releaseClaim(
    occurrence: ClaimedScheduleOccurrence,
    owner: string,
    error: string,
    now?: Date,
  ): Promise<void>;
  recordManualRun(
    applicationId: string,
    scheduleId: string,
    runId: string,
    now?: Date,
  ): Promise<void>;
}

export class PostgresScheduleStore implements RunScheduleStore {
  constructor(private readonly sql: Sql) {}

  async applicationCompanyId(applicationId: string): Promise<string | null> {
    const rows = await this.sql<Array<{ company_id: string }>>`
      SELECT company_id FROM applications WHERE id = ${applicationId}
    `;
    return rows[0]?.company_id ?? null;
  }

  async create(schedule: RunSchedule): Promise<RunSchedule> {
    const value = RunScheduleSchema.parse(schedule);
    const rows = await this.sql<ScheduleRow[]>`
      INSERT INTO run_schedules (
        id, company_id, application_id, name, cron_expression, timezone,
        jitter_seconds, misfire_policy, misfire_grace_seconds,
        max_catch_up_runs, enabled, template, version, next_scheduled_at,
        next_run_at, last_scheduled_at, last_run_id, skipped_occurrences,
        created_by, created_at, updated_at
      ) VALUES (
        ${value.id}, ${value.companyId}, ${value.applicationId}, ${value.name},
        ${value.cronExpression}, ${value.timezone}, ${value.jitterSeconds},
        ${value.misfirePolicy}, ${value.misfireGraceSeconds},
        ${value.maxCatchUpRuns}, ${value.enabled},
        ${this.sql.json(value.template)}, ${value.version},
        ${value.nextScheduledAt}, ${value.nextRunAt}, ${value.lastScheduledAt},
        ${value.lastRunId}, ${value.skippedOccurrences}, ${value.createdBy},
        ${value.createdAt}, ${value.updatedAt}
      )
      RETURNING *
    `;
    const created = rows[0];
    if (!created) throw new Error("Schedule insert returned no record");
    return mapSchedule(created);
  }

  async get(
    applicationId: string,
    scheduleId: string,
  ): Promise<RunSchedule | null> {
    const rows = await this.sql<ScheduleRow[]>`
      SELECT * FROM run_schedules
       WHERE application_id = ${applicationId} AND id = ${scheduleId}
    `;
    return rows[0] ? mapSchedule(rows[0]) : null;
  }

  async list(applicationId: string): Promise<readonly RunSchedule[]> {
    const rows = await this.sql<ScheduleRow[]>`
      SELECT * FROM run_schedules
       WHERE application_id = ${applicationId}
       ORDER BY name, id
    `;
    return rows.map(mapSchedule);
  }

  async update(
    schedule: RunSchedule,
    expectedVersion: number,
  ): Promise<RunSchedule> {
    const value = RunScheduleSchema.parse(schedule);
    const rows = await this.sql<ScheduleRow[]>`
      UPDATE run_schedules SET
        name = ${value.name},
        cron_expression = ${value.cronExpression},
        timezone = ${value.timezone},
        jitter_seconds = ${value.jitterSeconds},
        misfire_policy = ${value.misfirePolicy},
        misfire_grace_seconds = ${value.misfireGraceSeconds},
        max_catch_up_runs = ${value.maxCatchUpRuns},
        enabled = ${value.enabled},
        template = ${this.sql.json(value.template)},
        version = version + 1,
        next_scheduled_at = ${value.nextScheduledAt},
        next_run_at = ${value.nextRunAt},
        updated_at = ${value.updatedAt}
       WHERE application_id = ${value.applicationId}
         AND id = ${value.id}
         AND version = ${expectedVersion}
      RETURNING *
    `;
    if (rows[0]) return mapSchedule(rows[0]);
    if (!(await this.get(value.applicationId, value.id))) {
      throw new RunScheduleNotFoundError("Run schedule not found");
    }
    throw new RunScheduleConflictError("Run schedule changed concurrently");
  }

  async claimDue(
    now: Date,
    owner: string,
    leaseDurationMs: number,
    limit: number,
  ): Promise<readonly ClaimedScheduleOccurrence[]> {
    return this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      const locks = await transaction<Array<{ locked: boolean }>>`
        SELECT pg_try_advisory_xact_lock(1280199489, 1) AS locked
      `;
      if (!locks[0]?.locked) return [];

      const schedules = await transaction<ScheduleRow[]>`
        SELECT schedule.*
          FROM run_schedules schedule
          JOIN applications application ON application.id = schedule.application_id
          LEFT JOIN application_controls controls ON controls.application_id = schedule.application_id
         WHERE schedule.enabled
           AND application.status = 'active'
           AND (
             schedule.template->>'capability' NOT LIKE 'marketing.%'
             OR controls.model_actions_enabled
           )
           AND schedule.next_run_at <= ${now}
         ORDER BY schedule.next_run_at, schedule.id
         FOR UPDATE OF schedule SKIP LOCKED
         LIMIT 100
      `;
      for (const row of schedules) {
        const schedule = mapSchedule(row);
        const plan = planScheduleTick(schedule, now);
        for (const occurrence of plan.occurrences) {
          await transaction`
            INSERT INTO schedule_occurrences (
              application_id, schedule_id, scheduled_at, due_at
            ) VALUES (
              ${schedule.applicationId}, ${schedule.id},
              ${occurrence.scheduledAt}, ${occurrence.dueAt}
            )
            ON CONFLICT (application_id, schedule_id, scheduled_at) DO NOTHING
          `;
        }
        await transaction`
          UPDATE run_schedules
             SET next_scheduled_at = ${plan.nextScheduledAt},
                 next_run_at = ${plan.nextRunAt},
                 last_scheduled_at = ${
                   plan.occurrences.at(-1)?.scheduledAt ??
                   schedule.lastScheduledAt
                 },
                 skipped_occurrences = skipped_occurrences + ${plan.skippedOccurrences},
                 updated_at = ${now}
           WHERE application_id = ${schedule.applicationId} AND id = ${schedule.id}
        `;
      }

      const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);
      const claimed = await transaction<ClaimedOccurrenceRow[]>`
        WITH candidates AS (
          SELECT occurrence.application_id, occurrence.schedule_id,
                 occurrence.scheduled_at
            FROM schedule_occurrences occurrence
            JOIN run_schedules schedule
              ON schedule.application_id = occurrence.application_id
             AND schedule.id = occurrence.schedule_id
            JOIN applications application ON application.id = occurrence.application_id
            LEFT JOIN application_controls controls ON controls.application_id = occurrence.application_id
           WHERE schedule.enabled
             AND application.status = 'active'
             AND (
               schedule.template->>'capability' NOT LIKE 'marketing.%'
               OR controls.model_actions_enabled
             )
             AND occurrence.due_at <= ${now}
             AND (
               occurrence.state = 'pending'
               OR (occurrence.state = 'leasing' AND occurrence.lease_expires_at <= ${now})
             )
           ORDER BY occurrence.due_at, occurrence.schedule_id
           FOR UPDATE OF occurrence SKIP LOCKED
           LIMIT ${Math.min(Math.max(limit, 1), 100)}
        )
        UPDATE schedule_occurrences occurrence
           SET state = 'leasing', lease_owner = ${owner},
               lease_expires_at = ${leaseExpiresAt},
               attempt_count = occurrence.attempt_count + 1,
               last_error = NULL, updated_at = ${now}
          FROM candidates, run_schedules schedule
         WHERE occurrence.application_id = candidates.application_id
           AND occurrence.schedule_id = candidates.schedule_id
           AND occurrence.scheduled_at = candidates.scheduled_at
           AND schedule.application_id = occurrence.application_id
           AND schedule.id = occurrence.schedule_id
        RETURNING occurrence.application_id, occurrence.schedule_id,
                  occurrence.scheduled_at, occurrence.due_at,
                  occurrence.attempt_count, schedule.company_id,
                  schedule.template
      `;
      return claimed.map(mapClaimedOccurrence);
    });
  }

  async markEnqueued(
    occurrence: ClaimedScheduleOccurrence,
    owner: string,
    runId: string,
    now = new Date(),
  ): Promise<void> {
    const rows = await this.sql<Array<{ schedule_id: string }>>`
      WITH updated AS (
        UPDATE schedule_occurrences SET
          state = 'enqueued', run_id = ${runId}, lease_owner = NULL,
          lease_expires_at = NULL, updated_at = ${now}
         WHERE application_id = ${occurrence.applicationId}
           AND schedule_id = ${occurrence.scheduleId}
           AND scheduled_at = ${occurrence.scheduledAt}
           AND state = 'leasing' AND lease_owner = ${owner}
        RETURNING schedule_id
      )
      UPDATE run_schedules schedule SET
        last_run_id = ${runId}, updated_at = ${now}
       FROM updated
       WHERE schedule.application_id = ${occurrence.applicationId}
         AND schedule.id = updated.schedule_id
      RETURNING schedule.id AS schedule_id
    `;
    if (!rows[0])
      throw new RunScheduleConflictError("Schedule occurrence lease was lost");
  }

  async releaseClaim(
    occurrence: ClaimedScheduleOccurrence,
    owner: string,
    error: string,
    now = new Date(),
  ): Promise<void> {
    await this.sql`
      UPDATE schedule_occurrences SET
        state = 'pending', lease_owner = NULL, lease_expires_at = NULL,
        last_error = ${error.slice(0, 1_000)}, updated_at = ${now}
       WHERE application_id = ${occurrence.applicationId}
         AND schedule_id = ${occurrence.scheduleId}
         AND scheduled_at = ${occurrence.scheduledAt}
         AND state = 'leasing' AND lease_owner = ${owner}
    `;
  }

  async recordManualRun(
    applicationId: string,
    scheduleId: string,
    runId: string,
    now = new Date(),
  ): Promise<void> {
    const rows = await this.sql<Array<{ id: string }>>`
      UPDATE run_schedules SET last_run_id = ${runId}, updated_at = ${now}
       WHERE application_id = ${applicationId} AND id = ${scheduleId}
      RETURNING id
    `;
    if (!rows[0]) throw new RunScheduleNotFoundError("Run schedule not found");
  }
}

function mapSchedule(row: ScheduleRow): RunSchedule {
  return RunScheduleSchema.parse({
    id: row.id,
    companyId: row.company_id,
    applicationId: row.application_id,
    name: row.name,
    cronExpression: row.cron_expression,
    timezone: row.timezone,
    jitterSeconds: row.jitter_seconds,
    misfirePolicy: row.misfire_policy,
    misfireGraceSeconds: row.misfire_grace_seconds,
    maxCatchUpRuns: row.max_catch_up_runs,
    enabled: row.enabled,
    template: row.template,
    version: row.version,
    nextScheduledAt: row.next_scheduled_at.toISOString(),
    nextRunAt: row.next_run_at.toISOString(),
    lastScheduledAt: row.last_scheduled_at?.toISOString() ?? null,
    lastRunId: row.last_run_id,
    skippedOccurrences: Number(row.skipped_occurrences),
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

function mapClaimedOccurrence(
  row: ClaimedOccurrenceRow,
): ClaimedScheduleOccurrence {
  return {
    applicationId: row.application_id,
    scheduleId: row.schedule_id,
    scheduledAt: row.scheduled_at.toISOString(),
    dueAt: row.due_at.toISOString(),
    attemptCount: row.attempt_count,
    companyId: row.company_id,
    template: ScheduleRunTemplateSchema.parse(row.template),
    idempotencyKey: `schedule:${row.schedule_id}:${row.scheduled_at.toISOString()}`,
  };
}
