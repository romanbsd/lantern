import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PostgresRunStore, type DeadLetterRecoveryRequest } from "@lantern/db";
import { createLogger } from "@lantern/observability";
import { storeReportCollectionCapability } from "@lantern/contracts";
import { AgentRunCoordinator, schemaHash } from "../src/coordinator.js";
import {
  AgentRunQueue,
  PgBossAgentTransport,
} from "../src/pg-boss-transport.js";
import { AgentWorkerRuntime } from "../src/worker-runtime.js";
import { NonRetryableAgentError } from "../src/execution-error.js";
import { databaseUrlForTests } from "../../../test-support/database-url.js";

const url = databaseUrlForTests();
const describePostgres = url ? describe : describe.skip;
describePostgres(
  "explicit read-only dead-letter recovery with real pg-boss",
  () => {
    const suffix = randomBytes(6).toString("hex");
    const schema = `recovery_${suffix}`,
      queueSchema = `recovery_boss_${suffix}`;
    const applicationId = randomUUID(),
      companyId = randomUUID();
    const logger = createLogger({ service: "recovery-test", level: "silent" });
    let sql: ReturnType<typeof postgres>,
      boss: PgBoss,
      transport: PgBossAgentTransport;
    let runs: PostgresRunStore, coordinator: AgentRunCoordinator;
    let cleanup: ReturnType<typeof postgres>;
    const resources: {
      transport?: PgBossAgentTransport;
      sql?: ReturnType<typeof postgres>;
      cleanup?: ReturnType<typeof postgres>;
    } = {};
    const request = (runId: string): DeadLetterRecoveryRequest => ({
      companyId,
      applicationId,
      runId,
      actorId: "operator-test",
      reason: "Read-only provider configuration repaired",
    });
    const create = (capability = storeReportCollectionCapability) =>
      coordinator.create({
        companyId,
        applicationId,
        role: "collector",
        capability,
        input: {},
        requestedBy: { kind: "human", id: "operator-test" },
        recipient: "collector",
        idempotencyKey: randomUUID(),
        schemaRef: "https://lantern.local/schemas/test/1",
        schemaHash: schemaHash({ type: "object" }),
      });
    const replay = (runId: string) =>
      runs.requeueDeadLetter(request(runId), (tx) =>
        transport.replayDeadLetter(tx, runId),
      );
    async function terminal(
      capability = storeReportCollectionCapability,
      state: "completed" | "failed" | "cancelled" | "active" = "completed",
    ) {
      const run = await create(capability);
      if (state === "failed")
        await boss.update(AgentRunQueue, undefined, {
          id: run.id,
          retryLimit: 0,
        });
      const [job] = await boss.fetch(AgentRunQueue);
      if (job?.id !== run.id)
        throw new Error("Expected owned recovery fixture envelope");
      if (state === "completed") await boss.complete(AgentRunQueue, job);
      if (state === "failed") await boss.fail(AgentRunQueue, job);
      if (state === "cancelled") await boss.cancel(AgentRunQueue, job);
      await runs.fail(
        run.id,
        {
          code: "fixture_failure",
          message: "Provider refused",
          retryable: false,
        },
        true,
      );
      return run;
    }
    beforeAll(async () => {
      if (!url) throw new Error("Disposable database required");
      cleanup = postgres(url, { max: 1, prepare: false });
      resources.cleanup = cleanup;
      await cleanup.unsafe(`CREATE SCHEMA "${schema}"`);
      await cleanup.unsafe(`SET search_path TO "${schema}",public`);
      await cleanup`SELECT pg_advisory_lock(724651987)`;
      try {
        const directory = new URL("../../db/migrations/", import.meta.url);
        await cleanup.unsafe(
          readdirSync(directory)
            .filter((n) => /^\d+.*\.sql$/.test(n))
            .sort()
            .map((n) => readFileSync(new URL(n, directory), "utf8"))
            .join("\n"),
        );
      } finally {
        await cleanup`SELECT pg_advisory_unlock(724651987)`;
      }
      const scopedUrl = new URL(url);
      scopedUrl.searchParams.set("options", `-c search_path=${schema},public`);
      sql = postgres(scopedUrl.toString(), { max: 3, prepare: false });
      resources.sql = sql;
      await sql`INSERT INTO companies (id,slug,name,status) VALUES (${companyId},'recovery-company','Recovery','active')`;
      await sql`INSERT INTO applications (id,company_id,slug,name,status,default_monthly_budget_micros) VALUES (${applicationId},${companyId},'recovery','Recovery','active',1000000)`;
      runs = new PostgresRunStore(sql, logger);
      boss = new PgBoss({
        connectionString: url,
        schema: queueSchema,
        supervise: false,
        pollingIntervalSeconds: 0.5,
      });
      transport = new PgBossAgentTransport(boss, logger);
      resources.transport = transport;
      coordinator = new AgentRunCoordinator(runs, transport);
      await transport.start();
    });
    afterAll(async () => {
      await resources.transport?.stop();
      await resources.sql?.end({ timeout: 5 });
      if (resources.cleanup) {
        await cleanup.unsafe(`DROP SCHEMA IF EXISTS "${queueSchema}" CASCADE`);
        await cleanup.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        await cleanup.end({ timeout: 5 });
      }
    });
    it("recovers an actual non-retryable worker failure behind a completed envelope, preserving history", async () => {
      const runtime = new AgentWorkerRuntime(runs, transport, logger);
      runtime.register(storeReportCollectionCapability, async () => {
        throw new NonRetryableAgentError("Read-only provider refused");
      });
      await transport.work((job) => runtime.execute(job));
      const run = await create();
      await vi.waitFor(
        async () => {
          expect((await runs.get(applicationId, run.id))?.status).toBe(
            "dead_letter",
          );
          expect(
            (await boss.findJobs(AgentRunQueue, { id: run.id }))[0]?.state,
          ).toBe("completed");
        },
        { timeout: 10_000 },
      );
      await boss.offWork(AgentRunQueue);
      const before =
        await sql`SELECT * FROM agent_messages WHERE run_id=${run.id} ORDER BY sequence`;
      expect(before.some((m) => m.kind === "failure")).toBe(true);
      await sql`UPDATE agent_runs SET output='{"saved":true}'::jsonb WHERE id=${run.id}`;
      expect(await replay(run.id)).toMatchObject({
        id: run.id,
        status: "queued",
        output: { saved: true },
        error: { code: "agent_execution_failed" },
      });
      expect(
        (await boss.findJobs(AgentRunQueue, { id: run.id }))[0],
      ).toMatchObject({ state: "created", data: { runId: run.id } });
      const after =
        await sql`SELECT * FROM agent_messages WHERE run_id=${run.id} ORDER BY sequence`;
      expect(after.slice(0, before.length)).toEqual(before);
      expect(after.at(-1)?.payload).toMatchObject({
        eventType: "run.recovery.prepared",
        previousOutput: { saved: true },
        previousError: { code: "agent_execution_failed" },
      });
      expect(
        await sql`SELECT actor_id,application_id,company_id,metadata FROM audit_events WHERE run_id=${run.id} AND event_type='run.dead_letter.replayed'`,
      ).toMatchObject([
        {
          actor_id: "operator-test",
          application_id: applicationId,
          company_id: companyId,
          metadata: { reason: request(run.id).reason },
        },
      ]);
      // Only the explicit recovery queues work. Clean up this fixture before others.
      const [job] = await boss.fetch(AgentRunQueue);
      if (!job) throw new Error("Missing recovered envelope");
      await boss.complete(AgentRunQueue, job);
      await runs.markRunning(run.id);
      expect((await runs.get(applicationId, run.id))?.output).toBeNull();
      expect(
        (
          await sql`SELECT payload FROM agent_messages WHERE run_id=${run.id} ORDER BY sequence DESC LIMIT 1`
        )[0]?.payload,
      ).toMatchObject({
        previousOutput: { saved: true },
        previousError: { code: "agent_execution_failed" },
      });
    });
    it("serializes concurrent recovery so only one request creates an envelope", async () => {
      const run = await terminal();
      const results = await Promise.allSettled([
        replay(run.id),
        replay(run.id),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
      expect(
        await sql`SELECT id FROM audit_events WHERE run_id=${run.id} AND event_type='run.dead_letter.replayed'`,
      ).toHaveLength(1);
      const jobs = await boss.fetch(AgentRunQueue);
      expect(jobs.map((j) => j.id)).toEqual([run.id]);
      await boss.complete(AgentRunQueue, jobs[0]!);
    });
    it("uses supported retry for a failed queue envelope", async () => {
      const run = await terminal(storeReportCollectionCapability, "failed");
      expect(
        (await boss.findJobs(AgentRunQueue, { id: run.id }))[0]?.state,
      ).toBe("failed");
      expect(await replay(run.id)).toMatchObject({
        id: run.id,
        status: "queued",
      });
      expect(
        (await boss.findJobs(AgentRunQueue, { id: run.id }))[0]?.state,
      ).toBe("retry");
      const [job] = await boss.fetch(AgentRunQueue);
      if (!job) throw new Error("Missing retried envelope");
      await boss.complete(AgentRunQueue, job);
    });
    it.each(["applicationId", "companyId"] as const)(
      "refuses foreign %s before queue mutation",
      async (field) => {
        const run = await terminal();
        const callback = vi.fn(async () => true);
        await expect(
          runs.requeueDeadLetter(
            { ...request(run.id), [field]: randomUUID() },
            callback,
          ),
        ).rejects.toThrow("Run not found");
        expect(callback).not.toHaveBeenCalled();
        expect(
          (await boss.findJobs(AgentRunQueue, { id: run.id }))[0]?.state,
        ).toBe("completed");
      },
    );
    it("refuses consequential and model capabilities despite a completed queue envelope", async () => {
      for (const capability of [
        "marketing.plan",
        "store.google-play.listing.publish",
      ]) {
        const run = await terminal(capability);
        await expect(replay(run.id)).rejects.toThrow("supported read-only");
        expect((await runs.get(applicationId, run.id))?.status).toBe(
          "dead_letter",
        );
        expect(
          (await boss.findJobs(AgentRunQueue, { id: run.id }))[0]?.state,
        ).toBe("completed");
      }
    });
    it.each(["active", "cancelled"] as const)(
      "refuses a %s envelope and keeps domain history",
      async (state) => {
        const run = await terminal(storeReportCollectionCapability, state);
        await expect(replay(run.id)).rejects.toThrow(
          "not in a replayable terminal state",
        );
        expect(
          (await boss.findJobs(AgentRunQueue, { id: run.id }))[0]?.state,
        ).toBe(state);
        expect((await runs.get(applicationId, run.id))?.status).toBe(
          "dead_letter",
        );
        if (state === "active") await boss.complete(AgentRunQueue, run.id);
      },
    );
    it("never replays a healthy completed domain run", async () => {
      const run = await terminal();
      await sql`UPDATE agent_runs SET status='completed' WHERE id=${run.id}`;
      await expect(replay(run.id)).rejects.toThrow("Cannot replay");
    });
    it("refuses missing operator intent or a mismatching queue identity", async () => {
      const run = await terminal();
      for (const values of [
        { actorId: " " },
        { reason: " " },
        { reason: "x".repeat(501) },
      ]) {
        await expect(
          runs.requeueDeadLetter(
            { ...request(run.id), ...values },
            async () => true,
          ),
        ).rejects.toThrow("operator and a bounded reason");
      }
      await sql`UPDATE agent_runs SET queue_job_id=${randomUUID()} WHERE id=${run.id}`;
      await expect(replay(run.id)).rejects.toThrow("matching queue identity");
      expect(
        (await boss.findJobs(AgentRunQueue, { id: run.id }))[0]?.state,
      ).toBe("completed");
    });
    it("rolls back envelope replacement and domain state if durable audit fails", async () => {
      const run = await terminal();
      await sql.unsafe(
        `CREATE FUNCTION fail_recovery_audit() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'audit unavailable'; END $$ LANGUAGE plpgsql`,
      );
      await sql.unsafe(
        `CREATE TRIGGER fail_recovery_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fail_recovery_audit()`,
      );
      try {
        await expect(replay(run.id)).rejects.toThrow("audit unavailable");
      } finally {
        await sql.unsafe("DROP TRIGGER fail_recovery_audit ON audit_events");
      }
      expect(
        await sql`SELECT id FROM agent_messages WHERE run_id=${run.id} AND payload->>'eventType'='run.recovery.prepared'`,
      ).toHaveLength(0);
      expect((await runs.get(applicationId, run.id))?.status).toBe(
        "dead_letter",
      );
      expect(
        (await boss.findJobs(AgentRunQueue, { id: run.id }))[0]?.state,
      ).toBe("completed");
    });
  },
);
