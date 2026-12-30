import { describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import {
  PostgresScheduleStore,
  RunScheduleConflictError,
  RunScheduleNotFoundError,
} from "../src/schedule-store.js";

const row = {
  id: "71717171-7171-4717-8717-717171717171",
  company_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  application_id: "81818181-8181-4818-8818-818181818181",
  name: "Every minute",
  cron_expression: "* * * * *",
  timezone: "UTC",
  jitter_seconds: 0,
  misfire_policy: "latest" as const,
  misfire_grace_seconds: 300,
  max_catch_up_runs: 1,
  enabled: true,
  template: {
    role: "analyst",
    capability: "evidence.collect.pagespeed",
    recipient: "worker",
    input: { url: "https://example.test" },
    schemaRef: "urn:lantern:test",
    schemaHash: "a".repeat(64),
  },
  version: 1,
  next_scheduled_at: new Date("2026-01-01T00:01:00.000Z"),
  next_run_at: new Date("2026-01-01T00:01:00.000Z"),
  last_scheduled_at: null,
  last_run_id: null,
  skipped_occurrences: "0",
  created_by: "operator-1",
  created_at: new Date("2026-01-01T00:00:00.000Z"),
  updated_at: new Date("2026-01-01T00:00:00.000Z"),
};

type Handler = (statement: string, values: readonly unknown[]) => unknown;

function fakeSql(handler: Handler): Sql {
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) =>
    handler(strings.join("?"), values)) as unknown as Sql;
  sql.json = ((value: unknown) => value) as Sql["json"];
  sql.begin = (async (callback: (transaction: Sql) => Promise<unknown>) =>
    callback(sql)) as unknown as typeof sql.begin;
  return sql;
}

describe("PostgresScheduleStore", () => {
  it("maps create, scoped reads, lists, and optimistic updates", async () => {
    const sql = fakeSql((statement) => {
      if (statement.includes("SELECT company_id"))
        return [{ company_id: row.company_id }];
      if (statement.includes("INSERT INTO run_schedules")) return [row];
      if (statement.includes("UPDATE run_schedules SET"))
        return [{ ...row, version: 2 }];
      if (statement.includes("SELECT * FROM run_schedules")) return [row];
      return [];
    });
    const store = new PostgresScheduleStore(sql);
    const schedule = await store.create({
      id: row.id as never,
      companyId: row.company_id,
      applicationId: row.application_id as never,
      name: row.name,
      cronExpression: row.cron_expression,
      timezone: row.timezone,
      jitterSeconds: 0,
      misfirePolicy: "latest",
      misfireGraceSeconds: 300,
      maxCatchUpRuns: 1,
      enabled: true,
      template: row.template,
      version: 1,
      nextScheduledAt: row.next_scheduled_at.toISOString(),
      nextRunAt: row.next_run_at.toISOString(),
      lastScheduledAt: null,
      lastRunId: null,
      skippedOccurrences: 0,
      createdBy: row.created_by,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    });
    await expect(store.applicationCompanyId(row.application_id)).resolves.toBe(
      row.company_id,
    );
    await expect(store.get(row.application_id, row.id)).resolves.toEqual(
      schedule,
    );
    await expect(store.list(row.application_id)).resolves.toEqual([schedule]);
    await expect(store.update(schedule, 1)).resolves.toMatchObject({
      version: 2,
    });
  });

  it("distinguishes a missing schedule from an optimistic conflict", async () => {
    let exists = false;
    const store = new PostgresScheduleStore(
      fakeSql((statement) => {
        if (statement.includes("UPDATE run_schedules SET")) return [];
        if (statement.includes("SELECT * FROM run_schedules"))
          return exists ? [row] : [];
        return [];
      }),
    );
    const schedule = await new PostgresScheduleStore(fakeSql(() => [row])).get(
      row.application_id,
      row.id,
    );
    if (!schedule) throw new Error("fixture schedule missing");
    await expect(store.update(schedule, 1)).rejects.toBeInstanceOf(
      RunScheduleNotFoundError,
    );
    exists = true;
    await expect(store.update(schedule, 1)).rejects.toBeInstanceOf(
      RunScheduleConflictError,
    );
  });

  it("materializes, leases, acknowledges, and releases due occurrences", async () => {
    const statements: string[] = [];
    const store = new PostgresScheduleStore(
      fakeSql((statement) => {
        statements.push(statement);
        if (statement.includes("pg_try_advisory_xact_lock"))
          return [{ locked: true }];
        if (statement.includes("SELECT schedule.*")) return [row];
        if (statement.includes("WITH candidates AS")) {
          return [
            {
              application_id: row.application_id,
              schedule_id: row.id,
              scheduled_at: new Date("2026-01-01T00:05:00.000Z"),
              due_at: new Date("2026-01-01T00:05:00.000Z"),
              attempt_count: 1,
              company_id: row.company_id,
              template: row.template,
            },
          ];
        }
        if (statement.includes("WITH updated AS"))
          return [{ schedule_id: row.id }];
        if (statement.includes("RETURNING id")) return [{ id: row.id }];
        return [];
      }),
    );
    const claimed = await store.claimDue(
      new Date("2026-01-01T00:05:30.000Z"),
      "worker-1",
      60_000,
      500,
    );
    expect(claimed).toEqual([
      expect.objectContaining({
        scheduleId: row.id,
        attemptCount: 1,
        idempotencyKey: `schedule:${row.id}:2026-01-01T00:05:00.000Z`,
      }),
    ]);
    expect(
      statements.filter((statement) =>
        statement.includes("INSERT INTO schedule_occurrences"),
      ),
    ).toHaveLength(1);
    expect(
      statements.filter((statement) =>
        statement.includes("controls.model_actions_enabled"),
      ),
    ).toHaveLength(2);
    const occurrence = claimed[0];
    if (!occurrence) throw new Error("expected a claimed occurrence");
    await expect(
      store.markEnqueued(occurrence, "worker-1", row.id),
    ).resolves.toBeUndefined();
    await expect(
      store.releaseClaim(occurrence, "worker-1", "x".repeat(2_000)),
    ).resolves.toBeUndefined();
    await expect(
      store.recordManualRun(row.application_id, row.id, row.id),
    ).resolves.toBeUndefined();
  });

  it("returns immediately when another scheduler owns the generation lock", async () => {
    const store = new PostgresScheduleStore(
      fakeSql((statement) =>
        statement.includes("pg_try_advisory_xact_lock")
          ? [{ locked: false }]
          : [],
      ),
    );
    await expect(
      store.claimDue(new Date(), "worker-2", 60_000, 10),
    ).resolves.toEqual([]);
  });

  it("fails closed when persistence does not acknowledge a mutation", async () => {
    const store = new PostgresScheduleStore(fakeSql(() => []));
    await expect(
      store.applicationCompanyId(row.application_id),
    ).resolves.toBeNull();
    await expect(store.get(row.application_id, row.id)).resolves.toBeNull();
    await expect(store.list(row.application_id)).resolves.toEqual([]);
    await expect(
      store.markEnqueued(
        {
          applicationId: row.application_id,
          scheduleId: row.id,
          scheduledAt: "2026-01-01T00:05:00.000Z",
          dueAt: "2026-01-01T00:05:00.000Z",
          attemptCount: 1,
          companyId: row.company_id,
          template: row.template,
          idempotencyKey: "schedule:test",
        },
        "worker-1",
        row.id,
      ),
    ).rejects.toBeInstanceOf(RunScheduleConflictError);
    await expect(
      store.recordManualRun(row.application_id, row.id, row.id),
    ).rejects.toBeInstanceOf(RunScheduleNotFoundError);
  });
});
