import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RunScheduleSchema } from "@lantern/contracts";
import { PostgresScheduleStore } from "../src/schedule-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("schedule store PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_schedules_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "81818181-8181-4818-8818-818181818181";
  const scheduleId = "71717171-7171-4717-8717-717171717171";
  let sql: ReturnType<typeof postgres> | undefined;
  let sql2: ReturnType<typeof postgres> | undefined;
  let store: PostgresScheduleStore;
  let store2: PostgresScheduleStore;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      const directory = new URL("../migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await sql.unsafe(source);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651987)");
    }
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${applicationId}, ${companyId}, 'scheduled-app', 'Scheduled App', 'active', 1000000)`;
    await sql`INSERT INTO application_controls (application_id, model_actions_enabled)
      VALUES (${applicationId}, true)`;
    store = new PostgresScheduleStore(sql);
    sql2 = postgres(databaseUrl, { max: 1, prepare: false });
    await sql2.unsafe(`SET search_path TO ${quote(schema)}, public`);
    store2 = new PostgresScheduleStore(sql2);
    await store.create(
      RunScheduleSchema.parse({
        id: scheduleId,
        companyId,
        applicationId,
        name: "Every minute",
        cronExpression: "* * * * *",
        timezone: "UTC",
        jitterSeconds: 0,
        misfirePolicy: "latest",
        misfireGraceSeconds: 300,
        maxCatchUpRuns: 1,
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
        nextScheduledAt: "2026-01-01T00:01:00.000Z",
        nextRunAt: "2026-01-01T00:01:00.000Z",
        lastScheduledAt: null,
        lastRunId: null,
        skippedOccurrences: 0,
        createdBy: "operator-1",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    );
  });

  afterAll(async () => {
    if (sql2) await sql2.end({ timeout: 5 });
    if (sql) {
      await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
      await sql.end({ timeout: 5 });
    }
  });

  it("allows only one worker to lease an occurrence", async () => {
    const now = new Date("2026-01-01T00:05:30.000Z");
    const [left, right] = await Promise.all([
      store.claimDue(now, "worker-left", 60_000, 10),
      store2.claimDue(now, "worker-right", 60_000, 10),
    ]);
    expect([...left, ...right]).toHaveLength(1);
    expect([...left, ...right][0]).toMatchObject({
      applicationId,
      scheduleId,
      scheduledAt: "2026-01-01T00:05:00.000Z",
      attemptCount: 1,
    });
    await expect(
      store.claimDue(
        new Date("2026-01-01T00:05:45.000Z"),
        "worker-third",
        60_000,
        10,
      ),
    ).resolves.toEqual([]);
  });

  it("recovers an expired lease once while also admitting the next window", async () => {
    const recovered = await store.claimDue(
      new Date("2026-01-01T00:06:31.000Z"),
      "worker-recovery",
      60_000,
      10,
    );
    expect(recovered).toHaveLength(2);
    expect(recovered).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          attemptCount: 2,
          scheduleId,
          scheduledAt: "2026-01-01T00:05:00.000Z",
        }),
        expect.objectContaining({
          attemptCount: 1,
          scheduleId,
          scheduledAt: "2026-01-01T00:06:00.000Z",
        }),
      ]),
    );
    const rows = await sql!<Array<{ total: number }>>`
      SELECT count(*)::int AS total FROM schedule_occurrences
       WHERE application_id = ${applicationId} AND schedule_id = ${scheduleId}
    `;
    expect(rows[0]?.total).toBe(2);
  });

  it("stops claiming work while the application is paused", async () => {
    await sql!`UPDATE applications SET status = 'paused' WHERE id = ${applicationId}`;
    await expect(
      store.claimDue(
        new Date("2026-01-01T00:10:00.000Z"),
        "worker-paused",
        60_000,
        10,
      ),
    ).resolves.toEqual([]);
  });

  it("does not lease marketing work while model actions are disabled", async () => {
    await sql!`UPDATE applications SET status = 'active' WHERE id = ${applicationId}`;
    await sql!`UPDATE run_schedules
      SET template = ${sql!.json({
        role: "marketing-director",
        capability: "marketing.opportunity_review",
        recipient: "worker",
        input: {},
        schemaRef: "urn:lantern:test",
        schemaHash: "a".repeat(64),
      })}, next_scheduled_at = '2026-01-01T00:07:00.000Z',
          next_run_at = '2026-01-01T00:07:00.000Z'
      WHERE application_id = ${applicationId} AND id = ${scheduleId}`;
    await sql!`UPDATE application_controls SET model_actions_enabled = false
      WHERE application_id = ${applicationId}`;

    await expect(
      store.claimDue(
        new Date("2026-01-01T00:10:00.000Z"),
        "worker-disabled",
        60_000,
        10,
      ),
    ).resolves.toEqual([]);

    await sql!`UPDATE application_controls SET model_actions_enabled = true
      WHERE application_id = ${applicationId}`;
    await expect(
      store.claimDue(
        new Date("2026-01-01T00:10:00.000Z"),
        "worker-enabled",
        60_000,
        10,
      ),
    ).resolves.not.toEqual([]);
  });
}
