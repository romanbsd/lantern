import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { RunScheduleSchema, growthMissionCapability } from "@lantern/contracts";
import { createLogger } from "@lantern/observability";
import { PostgresScheduleStore } from "../src/schedule-store.js";
import type { AgentMessage, Run } from "@lantern/company-model";
import {
  InvalidRunTransitionError,
  PostgresRunStore,
  RunNotFoundError,
} from "../src/run-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("run store PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_runs_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "91919191-9191-4919-8919-919191919191";
  let sql: ReturnType<typeof postgres>;
  let store: PostgresRunStore;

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
      VALUES (${applicationId}, ${companyId}, 'run-store', 'Run Store', 'active', 1000000)`;
    store = new PostgresRunStore(sql);
  });

  describe("mission child terminal wakes", () => {
    const scheduleIds: string[] = [];
    it("does not lose a wake whose completion timestamp matches a consumed cron occurrence", async () => {
      const { run, schedule } = await fixture();
      const at = new Date(Math.floor(Date.now() / 300000) * 300000),
        schedules = new PostgresScheduleStore(sql);
      await sql`UPDATE run_schedules SET next_scheduled_at=${at},next_run_at=${at} WHERE id=${schedule.id}`;
      const [prior] = await schedules.claimDue(at, "prior-worker", 1000, 100);
      expect(prior?.scheduleId).toBe(schedule.id);
      const tick: Run = {
        ...sampleRun(randomUUID()),
        applicationId: run.applicationId,
        capability: growthMissionCapability,
        input: schedule.template.input,
      };
      await store.createQueued(
        tick,
        commandFor(tick),
        prior!.idempotencyKey,
        async () => tick.id,
      );
      await schedules.markEnqueued(prior!, "prior-worker", tick.id, at);
      await sql.unsafe(
        `CREATE FUNCTION same_millisecond_completion() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id='${run.id}'::uuid THEN NEW.completed_at:='${at.toISOString()}'::timestamptz; END IF; RETURN NEW; END $$`,
      );
      await sql.unsafe(
        "CREATE TRIGGER same_millisecond_completion BEFORE UPDATE OF completed_at ON agent_runs FOR EACH ROW EXECUTE FUNCTION same_millisecond_completion()",
      );
      try {
        const result = await store.completeIfRunning(run.id, {
          summary: "Saved in same clock millisecond",
        });
        expect(result?.completedAt).toBe(at.toISOString());
        const woke = await schedules.get(run.applicationId, schedule.id);
        expect(woke?.nextRunAt).toBe(new Date(at.getTime() + 1).toISOString());
        const next = await schedules.claimDue(
          new Date(at.getTime() + 2),
          "next-worker",
          1000,
          100,
        );
        expect(next).toHaveLength(1);
        expect(next[0]?.idempotencyKey).not.toBe(prior!.idempotencyKey);
      } finally {
        await sql.unsafe(
          "DROP TRIGGER same_millisecond_completion ON agent_runs",
        );
        await sql.unsafe("DROP FUNCTION same_millisecond_completion()");
      }
    });
    it("coalesces simultaneous terminal signals from two database connections", async () => {
      const { run, schedule } = await fixture();
      const second: Run = {
        ...run,
        id: randomUUID(),
        capability: "marketing.aso",
      };
      await store.createQueued(
        second,
        commandFor(second),
        `mission:${(run.input as { missionId: string }).missionId}:0:draft`,
        async () => second.id,
      );
      await store.markRunning(second.id);
      const other = postgres(databaseUrl!, { max: 1, prepare: false });
      await other.unsafe(`SET search_path TO ${quote(schema)}, public`);
      try {
        const results = await Promise.all([
          store.completeIfRunning(run.id, { summary: "Research saved" }),
          new PostgresRunStore(other).completeIfRunning(second.id, {
            summary: "Draft saved",
          }),
        ]);
        expect(results.every((result) => result?.status === "completed")).toBe(
          true,
        );
        const earliest = Math.min(
          ...results.map((result) => Date.parse(result!.completedAt!)),
        );
        const woke = await new PostgresScheduleStore(sql).get(
          run.applicationId,
          schedule.id,
        );
        expect(Date.parse(woke!.nextRunAt)).toBe(earliest);
        expect(woke!.nextScheduledAt).toBe(woke!.nextRunAt);
        const claims = await new PostgresScheduleStore(other).claimDue(
          new Date(Date.now() + 1),
          "wake-worker",
          1000,
          100,
        );
        expect(
          claims.filter((claim) => claim.scheduleId === schedule.id),
        ).toHaveLength(1);
      } finally {
        await other.end({ timeout: 5 });
      }
    });
    afterEach(async () => {
      await sql`UPDATE run_schedules SET enabled=false WHERE id=ANY(${sql.array(scheduleIds)}::uuid[])`;
      scheduleIds.length = 0;
    });
    async function fixture(
      options: {
        enabled?: boolean;
        active?: boolean;
        foreignApplication?: boolean;
        foreignCompany?: boolean;
        matchingMission?: boolean;
        trustedCreator?: boolean;
        jitterSeconds?: number;
        self?: boolean;
      } = {},
    ) {
      const appId = randomUUID(),
        missionId = randomUUID();
      await sql`INSERT INTO applications (id,company_id,slug,name,status,default_monthly_budget_micros) VALUES (${appId},${companyId},${appId},'Wake child',${options.active === false ? "paused" : "active"},1000000)`;
      const scheduleCompanyId = options.foreignCompany
        ? randomUUID()
        : companyId;
      if (options.foreignCompany)
        await sql`INSERT INTO companies (id,slug,name,status) VALUES (${scheduleCompanyId},${scheduleCompanyId},'Foreign','active')`;
      const scheduleAppId =
        options.foreignApplication || options.foreignCompany
          ? randomUUID()
          : appId;
      if (scheduleAppId !== appId)
        await sql`INSERT INTO applications (id,company_id,slug,name,status,default_monthly_budget_micros) VALUES (${scheduleAppId},${scheduleCompanyId},${scheduleAppId},'Foreign mission','active',1000000)`;
      const now = new Date().toISOString(),
        future = new Date(
          Math.ceil(Date.now() / 300000) * 300000 + 3600000,
        ).toISOString();
      const schedule = RunScheduleSchema.parse({
        id: randomUUID(),
        applicationId: scheduleAppId,
        companyId: scheduleCompanyId,
        name: "Growth mission",
        cronExpression: "*/5 * * * *",
        timezone: "UTC",
        jitterSeconds: options.jitterSeconds ?? 0,
        misfirePolicy: "latest",
        misfireGraceSeconds: 3600,
        maxCatchUpRuns: 1,
        enabled: options.enabled ?? true,
        template: {
          role: "growth-mission",
          capability: growthMissionCapability,
          recipient: "worker",
          input: {
            missionId:
              options.matchingMission === false ? randomUUID() : missionId,
            startedAt: now,
            objective: "Measure sustainable application acquisition.",
            intervalDays: 7,
          },
          schemaRef: "https://lantern.local/schemas/company/1.0.0",
          schemaHash: "a".repeat(64),
        },
        version: 1,
        nextScheduledAt: future,
        nextRunAt: future,
        lastScheduledAt: null,
        lastRunId: null,
        skippedOccurrences: 0,
        createdBy: "test-operator",
        createdAt: now,
        updatedAt: now,
      });
      await new PostgresScheduleStore(sql).create(schedule);
      scheduleIds.push(schedule.id);
      const run: Run = {
        ...sampleRun(randomUUID()),
        applicationId: appId,
        createdBy:
          options.trustedCreator === false
            ? { kind: "human", id: "operator" }
            : { kind: "service", id: "growth-mission" },
        capability: options.self
          ? growthMissionCapability
          : "marketing.research",
        input: { missionId, cycle: 0 },
      };
      await store.createQueued(
        run,
        commandFor(run),
        `mission:${missionId}:0:research`,
        async () => run.id,
      );
      await store.markRunning(run.id);
      return { run, schedule };
    }
    it.each(["completed", "failed", "dead_letter", "cancelled"] as const)(
      "brings an enabled mission forward after a child is %s",
      async (status) => {
        const { run, schedule } = await fixture();
        const terminal =
          status === "completed"
            ? await store.completeIfRunning(run.id, {
                summary: "Saved research",
              })
            : status === "cancelled"
              ? await store.requestCancellation(run.id, "operator")
              : await store.fail(
                  run.id,
                  {
                    code: "test_terminal",
                    message: "Test terminal outcome",
                    retryable: false,
                  },
                  status === "dead_letter",
                );
        expect(terminal?.status).toBe(status);
        const woke = await new PostgresScheduleStore(sql).get(
          run.applicationId,
          schedule.id,
        );
        expect(woke).toMatchObject({
          enabled: true,
          nextScheduledAt: terminal!.completedAt,
          nextRunAt: terminal!.completedAt,
          cronExpression: "*/5 * * * *",
        });
        expect(Date.parse(woke!.nextRunAt)).toBeLessThan(
          Date.parse(schedule.nextRunAt),
        );
        expect((await store.getById(run.id))?.status).toBe(status);
      },
    );
    it.each([
      ["disabled schedule", { enabled: false }],
      ["paused application", { active: false }],
      ["foreign application", { foreignApplication: true }],
      ["foreign company", { foreignCompany: true }],
      ["different mission", { matchingMission: false }],
      ["untrusted creator", { trustedCreator: false }],
      ["configured jitter", { jitterSeconds: 30 }],
      ["mission tick itself", { self: true }],
    ] as const)("does not wake a %s", async (_name, options) => {
      const { run, schedule } = await fixture(options);
      await expect(
        store.completeIfRunning(run.id, { summary: "Retained result" }),
      ).resolves.toMatchObject({
        status: "completed",
        output: { summary: "Retained result" },
      });
      expect(
        await new PostgresScheduleStore(sql).get(
          schedule.applicationId,
          schedule.id,
        ),
      ).toMatchObject({
        nextRunAt: schedule.nextRunAt,
        nextScheduledAt: schedule.nextScheduledAt,
        enabled: schedule.enabled,
      });
    });
    it("recovers a wake after restart, coalesces duplicates and returns to the recovery cron", async () => {
      const { run, schedule } = await fixture();
      const result = await store.completeIfRunning(run.id, {
        summary: "Saved",
      });
      const now = new Date(Date.parse(result!.completedAt!) + 1),
        schedules = new PostgresScheduleStore(sql);
      const [first] = await schedules.claimDue(
        now,
        "crashed-worker",
        1000,
        100,
      );
      expect(first).toMatchObject({
        applicationId: run.applicationId,
        scheduleId: schedule.id,
        attemptCount: 1,
      });
      const restart = new PostgresScheduleStore(sql),
        retryNow = new Date(now.getTime() + 1001);
      const [recovered] = await restart.claimDue(
        retryNow,
        "restarted-worker",
        1000,
        100,
      );
      expect(recovered).toMatchObject({
        idempotencyKey: first!.idempotencyKey,
        attemptCount: 2,
      });
      const tick: Run = {
        ...sampleRun(randomUUID()),
        applicationId: run.applicationId,
        capability: growthMissionCapability,
        input: schedule.template.input,
      };
      await store.createQueued(
        tick,
        commandFor(tick),
        recovered!.idempotencyKey,
        async () => tick.id,
      );
      await restart.markEnqueued(
        recovered!,
        "restarted-worker",
        tick.id,
        retryNow,
      );
      const next = await restart.get(run.applicationId, schedule.id);
      expect(Date.parse(next!.nextScheduledAt)).toBeGreaterThan(now.getTime());
      expect(new Date(next!.nextScheduledAt).getUTCMinutes() % 5).toBe(0);
      expect(new Date(next!.nextScheduledAt).getUTCSeconds()).toBe(0);
      expect(
        await store.completeIfRunning(run.id, { summary: "Duplicate" }),
      ).toBeNull();
      expect(
        (await restart.get(run.applicationId, schedule.id))?.nextRunAt,
      ).toBe(next!.nextRunAt);
      expect(
        await restart.claimDue(retryNow, "another-worker", 1000, 100),
      ).toEqual([]);
    });
    it("retains completed output when the wake write fails and leaves recovery intact", async () => {
      const { run, schedule } = await fixture(),
        logger = createLogger({ service: "wake-test", level: "silent" }),
        warn = vi.spyOn(logger, "warn");
      await sql.unsafe(
        `CREATE FUNCTION reject_mission_wake() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'wake fixture failure'; END $$`,
      );
      await sql.unsafe(
        `CREATE TRIGGER reject_mission_wake BEFORE UPDATE OF next_scheduled_at,next_run_at ON run_schedules FOR EACH ROW EXECUTE FUNCTION reject_mission_wake()`,
      );
      try {
        const output = {
          summary: "Provider work already completed",
          actualCostMicros: 123,
        };
        await expect(
          new PostgresRunStore(sql, logger).completeIfRunning(run.id, output),
        ).resolves.toMatchObject({ status: "completed", output });
        expect(await store.getById(run.id)).toMatchObject({
          status: "completed",
          output,
        });
        expect(warn).toHaveBeenCalledWith(
          expect.objectContaining({
            eventType: "growth_mission.wake_failed",
            applicationId: run.applicationId,
            runId: run.id,
          }),
          expect.any(String),
        );
        expect(
          (
            await new PostgresScheduleStore(sql).get(
              run.applicationId,
              schedule.id,
            )
          )?.nextRunAt,
        ).toBe(schedule.nextRunAt);
      } finally {
        await sql.unsafe("DROP TRIGGER reject_mission_wake ON run_schedules");
        await sql.unsafe("DROP FUNCTION reject_mission_wake()");
      }
    });
    it("retains late cancelled output without requesting another wake", async () => {
      const { run, schedule } = await fixture();
      await store.requestCancellation(run.id, "operator");
      const before = await new PostgresScheduleStore(sql).get(
        run.applicationId,
        schedule.id,
      );
      await store.recordCancelledOutput(run.id, {
        summary: "Settled after cancellation",
      });
      expect(await store.getById(run.id)).toMatchObject({
        status: "cancelled",
        output: { summary: "Settled after cancellation" },
      });
      expect(
        (
          await new PostgresScheduleStore(sql).get(
            run.applicationId,
            schedule.id,
          )
        )?.nextRunAt,
      ).toBe(before!.nextRunAt);
    });
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("atomically creates the run, command, and queue identity", async () => {
    const run = sampleRun("11111111-aaaa-4111-8111-111111111111");
    const enqueue = vi.fn(async () => run.id);

    await expect(
      store.createQueued(run, commandFor(run), "create-run-1", enqueue),
    ).resolves.toEqual(run);
    expect(enqueue).toHaveBeenCalledOnce();
    await expect(store.get(applicationId, run.id)).resolves.toMatchObject({
      id: run.id,
      status: "queued",
    });
    await expect(
      store.getByIdempotency(applicationId, run.capability, "create-run-1"),
    ).resolves.toMatchObject({ id: run.id });
    const persisted = await sql<
      Array<{ queue_job_id: string; messages: number }>
    >`
      SELECT r.queue_job_id,
        (SELECT count(*)::int FROM agent_messages m WHERE m.run_id = r.id) AS messages
      FROM agent_runs r WHERE r.id = ${run.id}
    `;
    expect(persisted[0]).toEqual({ queue_job_id: run.id, messages: 1 });

    const rolledBack = sampleRun("22222222-aaaa-4222-8222-222222222222");
    await expect(
      store.createQueued(
        rolledBack,
        commandFor(rolledBack),
        "create-run-2",
        async () => {
          throw new Error("queue unavailable");
        },
      ),
    ).rejects.toThrow("queue unavailable");
    await expect(store.getById(rolledBack.id)).resolves.toBeNull();
  });

  it("recovers scoped mission children after a new store instance without matching other missions", async () => {
    const mission = randomUUID();
    const selected = sampleRun(randomUUID());
    const unrelated = sampleRun(randomUUID());
    await store.createQueued(
      selected,
      commandFor(selected),
      `mission:${mission}:0:collect`,
      async () => selected.id,
    );
    await store.createQueued(
      unrelated,
      commandFor(unrelated),
      `mission:${randomUUID()}:0:collect`,
      async () => unrelated.id,
    );
    const restarted = new PostgresRunStore(sql);
    expect(
      (await restarted.listMissionRuns(applicationId, mission)).map(
        (r) => r.id,
      ),
    ).toEqual([selected.id]);
    expect(await restarted.listMissionRuns(randomUUID(), mission)).toEqual([]);
    expect(
      await restarted.getByIdempotency(
        applicationId,
        selected.capability,
        `mission:${mission}:0:collect`,
      ),
    ).toMatchObject({ id: selected.id });
    await expect(restarted.listMissionRuns("", mission)).rejects.toThrow();
    await expect(
      restarted.listMissionRuns(applicationId, "%"),
    ).rejects.toThrow();
    expect(
      (await restarted.listRecent(applicationId, selected.capability)).every(
        (r) => r.applicationId === applicationId,
      ),
    ).toBe(true);
  });

  it("lists only the five latest completed runs for the requested application and capability", async () => {
    const foreignId = randomUUID();
    await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${foreignId}, ${companyId}, ${`foreign-${foreignId}`}, 'Foreign', 'active', 1000000)`;
    const ids: string[] = [];
    for (let index = 0; index < 10; index += 1) {
      const run: Run = {
        ...sampleRun(randomUUID()),
        applicationId: index === 9 ? foreignId : applicationId,
        role: "researcher",
        capability: index === 8 ? "marketing.plan" : "marketing.research",
      };
      ids.push(run.id);
      await store.createQueued(
        run,
        commandFor(run),
        `recent-${run.id}`,
        async () => run.id,
      );
      await store.markRunning(run.id);
      if (index === 7)
        await store.fail(
          run.id,
          { code: "fixture_failure", message: "failed", retryable: false },
          true,
        );
      else
        await store.completeIfRunning(run.id, {
          summary: `Completed research ${String(index)}`,
        });
      await sql`UPDATE agent_runs SET completed_at = ${new Date(Date.UTC(2026, 9, 27, 0, index))} WHERE id = ${run.id}`;
    }
    const results = await store.listRecentCompleted(
      applicationId,
      "marketing.research",
    );
    expect(results.map((run) => run.id)).toEqual(ids.slice(2, 7).reverse());
    expect(
      results.every(
        (run) =>
          run.applicationId === applicationId && run.status === "completed",
      ),
    ).toBe(true);
    expect(results[0]?.output).toEqual({ summary: "Completed research 6" });
    expect(
      (await store.listRecentCompleted(foreignId, "marketing.research")).map(
        (run) => run.id,
      ),
    ).toEqual([ids[9]]);
    await expect(
      store.listRecentCompleted("", "marketing.research"),
    ).rejects.toThrow();
  });

  it("lists only application-scoped child runs with their pinned role revision", async () => {
    const parent = {
      ...sampleRun("12121212-aaaa-4121-8121-121212121212"),
      roleRevision: "director-revision",
    };
    const child = {
      ...sampleRun("13131313-aaaa-4131-8131-131313131313"),
      parentRunId: parent.id,
      role: "researcher",
      roleRevision: "researcher-revision",
      capability: "marketing.research",
    };
    await store.createQueued(
      parent,
      commandFor(parent),
      "parent-run",
      async () => parent.id,
    );
    await store.createQueued(
      child,
      commandFor(child),
      "child-run",
      async () => child.id,
    );

    await expect(
      store.listChildren(applicationId, parent.id),
    ).resolves.toMatchObject([
      {
        id: child.id,
        parentRunId: parent.id,
        applicationId,
        roleRevision: "researcher-revision",
        status: "queued",
      },
    ]);
    await expect(
      store.listChildren("14141414-aaaa-4141-8141-141414141414", parent.id),
    ).resolves.toEqual([]);
  });

  it("supports crash redelivery, retry, waiting, ordered messages, and completion", async () => {
    const run = sampleRun("33333333-aaaa-4333-8333-333333333333");
    await store.createQueued(
      run,
      commandFor(run),
      "create-run-3",
      async () => run.id,
    );

    await store.markRunning(run.id);
    await store.markRunning(run.id);
    await store.markWaiting(run.id);
    await store.markRetryQueued(run.id);
    await store.markRunning(run.id);
    const progress = await store.appendNextMessage({
      ...messageBase(run),
      kind: "progress",
      payload: { stage: "recovered" },
    });
    expect(progress.sequence).toBe(1);
    await expect(
      store.completeIfRunning(run.id, { outcome: "done" }),
    ).resolves.toMatchObject({
      status: "completed",
      output: { outcome: "done" },
    });
    await expect(store.completeIfRunning(run.id, {})).resolves.toBeNull();
    await expect(store.markRunning(run.id)).rejects.toBeInstanceOf(
      InvalidRunTransitionError,
    );
  });

  it("retains completed provider output after cancellation and handles failures", async () => {
    const cancelled = sampleRun("44444444-aaaa-4444-8444-444444444444");
    await store.createQueued(
      cancelled,
      commandFor(cancelled),
      "create-run-4",
      async () => cancelled.id,
    );
    await store.markRunning(cancelled.id);
    await expect(
      store.requestCancellation(cancelled.id, "operator-1"),
    ).resolves.toMatchObject({ status: "cancelled", error: null });
    await expect(
      store.recordCancelledOutput(cancelled.id, { provider: "completed" }),
    ).resolves.toMatchObject({
      status: "cancelled",
      output: { provider: "completed" },
    });
    await expect(
      store.recordCancelledOutput("55555555-aaaa-4555-8555-555555555555", {}),
    ).rejects.toBeInstanceOf(RunNotFoundError);

    const failed = sampleRun("66666666-aaaa-4666-8666-666666666666");
    failed.capability = "measurement.collect.store_reports";
    await store.createQueued(
      failed,
      commandFor(failed),
      "create-run-6",
      async () => failed.id,
    );
    await expect(
      store.fail(
        failed.id,
        { code: "permanent", message: "failed", retryable: false },
        true,
      ),
    ).resolves.toMatchObject({ status: "dead_letter" });
    await expect(
      store.requeueDeadLetter(recoveryFor(failed.id), async () => true),
    ).resolves.toMatchObject({
      status: "queued",
      error: { code: "permanent" },
    });
  });

  it("rolls back dead-letter replay when the queue job is not failed", async () => {
    const run = sampleRun("77777777-aaaa-4777-8777-777777777777");
    run.capability = "measurement.collect.store_reports";
    await store.createQueued(
      run,
      commandFor(run),
      "create-run-7",
      async () => run.id,
    );
    await store.fail(
      run.id,
      { code: "permanent", message: "failed", retryable: false },
      true,
    );

    await expect(
      store.requeueDeadLetter(recoveryFor(run.id), async () => false),
    ).rejects.toThrow(/not in a replayable terminal state/);
    await expect(store.getById(run.id)).resolves.toMatchObject({
      status: "dead_letter",
    });
    await expect(
      store.requeueDeadLetter(
        recoveryFor("88888888-aaaa-4888-8888-888888888888"),
        async () => true,
      ),
    ).rejects.toBeInstanceOf(RunNotFoundError);
  });
}

function recoveryFor(runId: string) {
  return {
    companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    applicationId: "91919191-9191-4919-8919-919191919191",
    runId,
    actorId: "operator-1",
    reason: "Upstream read-only configuration repaired",
  };
}

function sampleRun(id: string): Run {
  return {
    id,
    type: "run",
    schemaVersion: "1.0.0",
    companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    applicationId: "91919191-9191-4919-8919-919191919191",
    createdAt: "2026-09-03T10:00:00.000Z",
    createdBy: { kind: "human", id: "operator-1" },
    traceId: id,
    causationId: null,
    correlationId: id,
    provenance: [],
    role: "marketing-director",
    capability: "marketing.plan",
    status: "queued",
    input: { objective: "recover" },
    output: null,
    error: null,
    parentRunId: null,
    startedAt: null,
    completedAt: null,
  };
}

function commandFor(run: Run): AgentMessage {
  return {
    ...messageBase(run),
    id: run.id.replace("aaaa", "bbbb"),
    kind: "command",
    capability: run.capability,
    payload: run.input,
    idempotencyKey: `${run.id}:command:0`,
    sequence: 0,
    createdAt: run.createdAt,
  };
}

function messageBase(run: Run) {
  return {
    type: "agent_message" as const,
    schemaVersion: "1.0.0" as const,
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdBy: run.createdBy,
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.id,
    provenance: [],
    runId: run.id,
    sender: "operator",
    recipient: run.role,
    capability: run.capability,
    schemaRef: "https://lantern.local/schemas/marketing-plan/1.0.0",
    schemaHash: "a".repeat(64),
    replyTo: null,
    deadline: null,
  };
}
