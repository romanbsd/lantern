import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { PostgresOperationalAlertTriageStore } from "../src/operational-alert-triage-store.js";

const databaseUrl = databaseUrlForTests();
const schema = `lantern_alert_triage_${randomBytes(6).toString("hex")}`;
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "91919191-9191-4919-8919-919191919191";
const otherApplicationId = "96969696-9696-4969-8969-969696969696";
const otherCompanyId = "97979797-9797-4979-8979-979797979797";
const alertId = "92929292-9292-4929-8929-929292929292";
let sql: ReturnType<typeof postgres>;
let concurrentSql: ReturnType<typeof postgres>;
let store: PostgresOperationalAlertTriageStore;
let concurrentStore: PostgresOperationalAlertTriageStore;

describe.skipIf(!databaseUrl)(
  "operational alert triage PostgreSQL integration",
  () => {
    beforeAll(async () => {
      sql = postgres(databaseUrl!, { max: 1, prepare: false });
      await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
      await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
      await sql.unsafe("SELECT pg_advisory_lock(724651987)");
      try {
        const migrations = new URL("../migrations/", import.meta.url);
        const source = readdirSync(migrations)
          .filter((name) => /^\d+.*\.sql$/.test(name))
          .sort()
          .map((name) => readFileSync(new URL(name, migrations), "utf8"))
          .join("\n");
        await sql.unsafe(source);
      } finally {
        await sql.unsafe("SELECT pg_advisory_unlock(724651987)");
      }
      concurrentSql = postgres(databaseUrl!, { max: 1, prepare: false });
      await concurrentSql.unsafe(`SET search_path TO ${quote(schema)}, public`);
      await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${applicationId}, ${companyId}, 'alert-triage-test', 'Alert triage test', 'active', 1000000)`;
      await sql`INSERT INTO companies (id, slug, name, status)
      VALUES (${otherCompanyId}, 'alert-triage-other', 'Other company', 'active')`;
      await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${otherApplicationId}, ${companyId}, 'alert-triage-other-app', 'Other app', 'active', 1000000)`;
      store = new PostgresOperationalAlertTriageStore(sql);
      concurrentStore = new PostgresOperationalAlertTriageStore(concurrentSql);
    }, 120_000);

    beforeEach(async () => {
      await sql`DELETE FROM audit_events WHERE application_id = ANY(${[applicationId, otherApplicationId]}::uuid[])`;
      await sql`DELETE FROM operational_alerts`;
      await sql`DELETE FROM agent_runs`;
    });

    afterAll(async () => {
      await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
      await concurrentSql.end({ timeout: 5 });
      await sql.end({ timeout: 5 });
    });

    async function run(
      input: unknown,
      status: string,
      completedAt: Date | null,
      options: {
        applicationId?: string;
        companyId?: string;
        role?: string;
        capability?: string;
      } = {},
    ) {
      const id = randomUUID();
      await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id,
      completed_at
    ) VALUES (
      ${id}::uuid, ${options.companyId ?? companyId}::uuid, ${options.applicationId ?? applicationId}::uuid,
      ${options.role ?? "researcher"}, ${options.capability ?? "research"},
      ${status}::agent_run_status, ${sql.json(input as Parameters<typeof sql.json>[0])}, ${randomUUID()},
      ${randomUUID()}::uuid, 'human', 'test-operator', ${completedAt}
    )`;
      return id;
    }

    async function alertFor(
      runId: string,
      scope: {
        alertId?: string;
        applicationId?: string;
        companyId?: string;
      } = {},
    ) {
      await sql`INSERT INTO operational_alerts (
      id, fingerprint, kind, severity, message, company_id, application_id,
      run_id, status, occurrence_count, first_seen_at, last_seen_at
    ) VALUES (
      ${scope.alertId ?? alertId}::uuid, ${randomUUID()}, 'agent_run.permanent_failure', 'error',
      'run failed', ${scope.companyId ?? companyId}::uuid,
      ${scope.applicationId ?? applicationId}::uuid, ${runId}::uuid,
      'open', 1, clock_timestamp() - interval '1 hour', clock_timestamp() - interval '10 minutes'
    )`;
    }

    it("requires related context, commits alert and audit atomically, replays exact intent and preserves old episodes after reopen", async () => {
      const failedInput = {
        missionId: "mission-1",
        logical: { query: "safe" },
      };
      const failed = await run(failedInput, "failed", new Date());
      await alertFor(failed);
      const input = { missionId: "mission-1", logical: { query: "safe" } };
      const recovery = await run(
        input,
        "completed",
        new Date(Date.now() + 1_000),
      );
      const [candidate] = await store.candidates(applicationId, alertId, 1);
      expect(candidate?.id).toBe(recovery);
      const requestId = randomUUID();
      const intent = {
        alertId,
        occurrenceCount: 1,
        recoveryRunId: recovery,
        requestId,
        reason: "Verified",
      };
      const first = await store.resolve(
        applicationId,
        intent,
        "payload-user:1",
      );
      const duplicates = await Promise.all([
        store.resolve(applicationId, intent, "payload-user:1"),
        concurrentStore.resolve(applicationId, intent, "payload-user:1"),
      ]);
      expect(
        duplicates.map((receipt) => ({
          receiptId: receipt.receiptId,
          resolvedAt: receipt.resolvedAt,
        })),
      ).toEqual([
        { receiptId: first.receiptId, resolvedAt: first.resolvedAt },
        { receiptId: first.receiptId, resolvedAt: first.resolvedAt },
      ]);
      expect(duplicates.every((receipt) => receipt.replayed)).toBe(true);
      await sql`UPDATE operational_alerts SET status='open', resolved_at=NULL,
      occurrence_count=occurrence_count+1, last_seen_at=clock_timestamp() WHERE id=${alertId}::uuid`;
      await expect(
        store.resolve(applicationId, intent, "payload-user:1"),
      ).resolves.toMatchObject({
        receiptId: first.receiptId,
        resolvedAt: first.resolvedAt,
        replayed: true,
      });
      const state =
        await sql`SELECT status, occurrence_count FROM operational_alerts WHERE id=${alertId}::uuid`;
      expect(state[0]).toMatchObject({ status: "open", occurrence_count: 2 });
      expect(await store.history(applicationId)).toHaveLength(1);
      await expect(
        store.resolve(
          applicationId,
          { ...intent, recoveryRunId: failed },
          "payload-user:1",
        ),
      ).rejects.toThrow(/different recovery intent/);
    });

    it("rejects empty identical input even when scope, role, capability, status and recency all match", async () => {
      const failed = await run({}, "failed", new Date());
      await alertFor(failed);
      const recovery = await run({}, "completed", new Date(Date.now() + 1_000));
      expect(await store.candidates(applicationId, alertId, 1)).toEqual([]);
      await expect(
        store.resolve(
          applicationId,
          {
            alertId,
            occurrenceCount: 1,
            recoveryRunId: recovery,
            requestId: randomUUID(),
            reason: "Must refuse empty context",
          },
          "payload-user:1",
        ),
      ).rejects.toThrow(/does not match/);
      const state =
        await sql`SELECT status FROM operational_alerts WHERE id=${alertId}::uuid`;
      expect(state[0]?.status).toBe("open");
    });

    it("does not use identical-input fallback when a present mission ID is blank", async () => {
      const failed = await run({ missionId: "" }, "failed", new Date());
      await alertFor(failed);
      const recovery = await run(
        { missionId: "" },
        "completed",
        new Date(Date.now() + 1_000),
      );
      expect(await store.candidates(applicationId, alertId, 1)).toEqual([]);
      await expect(
        store.resolve(
          applicationId,
          {
            alertId,
            occurrenceCount: 1,
            recoveryRunId: recovery,
            requestId: randomUUID(),
            reason: "Blank mission ID must not authorize fallback",
          },
          "operator",
        ),
      ).rejects.toThrow(/does not match/);
      expect(await store.history(applicationId)).toEqual([]);
    });

    it("rejects alerts whose company does not own the requested application", async () => {
      const failed = await run(
        { missionId: "mission-wrong-company" },
        "failed",
        new Date(),
        {
          companyId: otherCompanyId,
        },
      );
      await alertFor(failed, { companyId: otherCompanyId });
      const recovery = await run(
        { missionId: "mission-wrong-company" },
        "completed",
        new Date(Date.now() + 1_000),
        { companyId: otherCompanyId },
      );
      expect(await store.list(applicationId)).toEqual([]);
      expect(await store.candidates(applicationId, alertId, 1)).toEqual([]);
      await expect(
        store.resolve(
          applicationId,
          {
            alertId,
            occurrenceCount: 1,
            recoveryRunId: recovery,
            requestId: randomUUID(),
            reason: "Wrong owning company",
          },
          "operator",
        ),
      ).rejects.toThrow(/stale or unavailable/);
      expect(await store.history(applicationId)).toEqual([]);
      expect(
        (
          await sql`SELECT status FROM operational_alerts WHERE id=${alertId}::uuid`
        )[0]?.status,
      ).toBe("open");
    });

    it("compares canonical JSON object input independent of key order", async () => {
      const failed = await run(
        { logical: { query: "safe", page: 2 }, version: 1 },
        "failed",
        new Date(),
      );
      await alertFor(failed);
      const recovery = await run(
        { version: 1, logical: { page: 2, query: "safe" } },
        "completed",
        new Date(Date.now() + 1_000),
      );
      expect(
        (await store.candidates(applicationId, alertId, 1)).map(
          (item) => item.id,
        ),
      ).toEqual([recovery]);
    });

    it("keeps old open alerts ahead of newer resolved alerts at the read limit", async () => {
      const failed = await run(
        { missionId: "still-open" },
        "failed",
        new Date(),
      );
      await alertFor(failed);
      await sql`INSERT INTO operational_alerts (
        fingerprint, kind, severity, message, company_id, application_id,
        status, first_seen_at, last_seen_at, resolved_at
      ) SELECT 'resolved-history-' || series::text, 'historical.failure', 'error',
        'Resolved historical alert', ${companyId}::uuid, ${applicationId}::uuid,
        'resolved', clock_timestamp(), clock_timestamp(), clock_timestamp()
        FROM generate_series(1, 201) series`;
      const alerts = await store.list(applicationId);
      expect(alerts).toHaveLength(200);
      expect(alerts[0]?.id).toBe(alertId);
      expect(alerts[0]?.status).toBe("open");
    });

    it("compares recovery and alert timestamps at PostgreSQL precision", async () => {
      const failed = await run(
        { missionId: "mission-micros" },
        "failed",
        new Date(),
      );
      await alertFor(failed);
      const recovery = await run(
        { missionId: "mission-micros" },
        "completed",
        new Date("2030-01-01T00:00:00.123Z"),
      );
      await sql`UPDATE operational_alerts SET last_seen_at='2030-01-01T00:00:00.123456Z' WHERE id=${alertId}::uuid`;
      await sql`UPDATE agent_runs SET completed_at='2030-01-01T00:00:00.123200Z' WHERE id=${recovery}::uuid`;
      expect(await store.candidates(applicationId, alertId, 1)).toEqual([]);
      await expect(
        store.resolve(
          applicationId,
          {
            alertId,
            occurrenceCount: 1,
            recoveryRunId: recovery,
            requestId: randomUUID(),
            reason: "Must compare full PostgreSQL precision",
          },
          "operator",
        ),
      ).rejects.toThrow(/does not match/);
      expect(await store.history(applicationId)).toEqual([]);
      const [state] =
        await sql`SELECT status FROM operational_alerts WHERE id=${alertId}::uuid`;
      expect(state?.status).toBe("open");
    });

    it("rejects unrelated, mismatched-scope, role/capability, incomplete, and older recovery evidence", async () => {
      const failed = await run(
        { logical: { task: "same" } },
        "failed",
        new Date(),
      );
      await alertFor(failed);
      const tooOld = new Date(Date.now() - 20 * 60_000);
      const mismatches = await Promise.all([
        run(
          { logical: { task: "different" } },
          "completed",
          new Date(Date.now() + 1_000),
        ),
        run(
          { logical: { task: "same" } },
          "completed",
          new Date(Date.now() + 1_000),
          { role: "director" },
        ),
        run(
          { logical: { task: "same" } },
          "completed",
          new Date(Date.now() + 1_000),
          { capability: "planning" },
        ),
        run({ logical: { task: "same" } }, "queued", null),
        run({ logical: { task: "same" } }, "completed", tooOld),
        run(
          { logical: { task: "same" } },
          "completed",
          new Date(Date.now() + 1_000),
          { applicationId: otherApplicationId },
        ),
        run(
          { logical: { task: "same" } },
          "completed",
          new Date(Date.now() + 1_000),
          { companyId: otherCompanyId },
        ),
      ]);
      expect(await store.candidates(applicationId, alertId, 1)).toEqual([]);
      for (const recoveryRunId of mismatches) {
        await expect(
          store.resolve(
            applicationId,
            {
              alertId,
              occurrenceCount: 1,
              recoveryRunId,
              requestId: randomUUID(),
              reason: "Must refuse unrelated recovery",
            },
            "payload-user:1",
          ),
        ).rejects.toThrow(/does not match/);
        const state =
          await sql`SELECT status FROM operational_alerts WHERE id=${alertId}::uuid`;
        expect(state[0]?.status).toBe("open");
      }
    });

    it("serializes the same request ID across different alerts and commits only one intent", async () => {
      const recoveryTime = new Date(Date.now() + 1_000);
      const failedA = await run(
        { missionId: "mission-a" },
        "failed",
        new Date(),
      );
      await alertFor(failedA);
      const failedB = await run(
        { missionId: "mission-b" },
        "failed",
        new Date(),
      );
      const alertB = randomUUID();
      await sql`INSERT INTO operational_alerts (
      id, fingerprint, kind, severity, message, company_id, application_id,
      run_id, status, occurrence_count, first_seen_at, last_seen_at
    ) VALUES (${alertB}::uuid, ${randomUUID()}, 'agent_run.permanent_failure', 'error',
      'second run failed', ${companyId}::uuid, ${applicationId}::uuid, ${failedB}::uuid,
      'open', 1, clock_timestamp() - interval '1 hour', clock_timestamp() - interval '10 minutes')`;
      const [recoveryA, recoveryB] = await Promise.all([
        run({ missionId: "mission-a" }, "completed", recoveryTime),
        run({ missionId: "mission-b" }, "completed", recoveryTime),
      ]);
      const requestId = randomUUID();
      const outcomes = await Promise.allSettled([
        store.resolve(
          applicationId,
          {
            alertId,
            occurrenceCount: 1,
            recoveryRunId: recoveryA,
            requestId,
            reason: "intent A",
          },
          "operator",
        ),
        concurrentStore.resolve(
          applicationId,
          {
            alertId: alertB,
            occurrenceCount: 1,
            recoveryRunId: recoveryB,
            requestId,
            reason: "intent B",
          },
          "operator",
        ),
      ]);
      expect(
        outcomes.filter((outcome) => outcome.status === "fulfilled"),
      ).toHaveLength(1);
      expect(
        outcomes.filter((outcome) => outcome.status === "rejected"),
      ).toHaveLength(1);
      const receipts = await store.history(applicationId);
      expect(receipts).toHaveLength(1);
      const resolved =
        await sql`SELECT id::text FROM operational_alerts WHERE status='resolved'`;
      expect(resolved).toHaveLength(1);
    });

    it("allows an identical UUID to identify independent intents in different applications", async () => {
      const failedA = await run(
        { missionId: "application-a" },
        "failed",
        new Date(),
      );
      await alertFor(failedA);
      const failedB = await run(
        { missionId: "application-b" },
        "failed",
        new Date(),
        { applicationId: otherApplicationId },
      );
      const alertB = randomUUID();
      await alertFor(failedB, {
        alertId: alertB,
        applicationId: otherApplicationId,
      });
      const [recoveryA, recoveryB] = await Promise.all([
        run(
          { missionId: "application-a" },
          "completed",
          new Date(Date.now() + 1_000),
        ),
        run(
          { missionId: "application-b" },
          "completed",
          new Date(Date.now() + 1_000),
          { applicationId: otherApplicationId },
        ),
      ]);
      const requestId = randomUUID();
      const [receiptA, receiptB] = await Promise.all([
        store.resolve(
          applicationId,
          {
            alertId,
            occurrenceCount: 1,
            recoveryRunId: recoveryA,
            requestId,
            reason: "Application A",
          },
          "operator",
        ),
        concurrentStore.resolve(
          otherApplicationId,
          {
            alertId: alertB,
            occurrenceCount: 1,
            recoveryRunId: recoveryB,
            requestId,
            reason: "Application B",
          },
          "operator",
        ),
      ]);
      expect(receiptA.receiptId).not.toBe(receiptB.receiptId);
      expect(await store.history(applicationId)).toHaveLength(1);
      expect(await store.history(otherApplicationId)).toHaveLength(1);
    });

    it("refuses stale occurrence previews and unsupported policy alerts", async () => {
      const failed = await run(
        { missionId: "mission-stale" },
        "failed",
        new Date(),
      );
      await alertFor(failed);
      const recovery = await run(
        { missionId: "mission-stale" },
        "completed",
        new Date(Date.now() + 1_000),
      );
      await expect(
        store.resolve(
          applicationId,
          {
            alertId,
            occurrenceCount: 2,
            recoveryRunId: recovery,
            requestId: randomUUID(),
            reason: "Stale occurrence must refuse",
          },
          "operator",
        ),
      ).rejects.toThrow(/stale or unavailable/);
      await sql`UPDATE operational_alerts SET kind='policy.rejected' WHERE id=${alertId}::uuid`;
      await expect(
        store.resolve(
          applicationId,
          {
            alertId,
            occurrenceCount: 1,
            recoveryRunId: recovery,
            requestId: randomUUID(),
            reason: "Policy alerts are inspect only",
          },
          "operator",
        ),
      ).rejects.toThrow(/stale or unavailable/);
      expect(
        (
          await sql`SELECT status FROM operational_alerts WHERE id=${alertId}::uuid`
        )[0]?.status,
      ).toBe("open");
    });

    it("rolls back resolution when immutable audit persistence fails", async () => {
      const failed = await run(
        { missionId: "mission-audit" },
        "failed",
        new Date(),
      );
      await alertFor(failed);
      const recovery = await run(
        { missionId: "mission-audit" },
        "completed",
        new Date(Date.now() + 1_000),
      );
      await sql.unsafe(`CREATE FUNCTION ${quote(schema)}.reject_alert_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.event_type = 'operational_alert.recovery_resolved' THEN RAISE EXCEPTION 'injected audit failure'; END IF; RETURN NEW; END $$`);
      await sql.unsafe(
        `CREATE TRIGGER reject_alert_audit BEFORE INSERT ON ${quote(schema)}.audit_events FOR EACH ROW EXECUTE FUNCTION ${quote(schema)}.reject_alert_audit()`,
      );
      try {
        await expect(
          store.resolve(
            applicationId,
            {
              alertId,
              occurrenceCount: 1,
              recoveryRunId: recovery,
              requestId: randomUUID(),
              reason: "Audit failure must roll back",
            },
            "operator",
          ),
        ).rejects.toThrow(/injected audit failure/);
      } finally {
        await sql.unsafe(
          `DROP TRIGGER reject_alert_audit ON ${quote(schema)}.audit_events`,
        );
        await sql.unsafe(`DROP FUNCTION ${quote(schema)}.reject_alert_audit()`);
      }
      expect(
        (
          await sql`SELECT status FROM operational_alerts WHERE id=${alertId}::uuid`
        )[0]?.status,
      ).toBe("open");
      expect(await store.history(applicationId)).toEqual([]);
    });
  },
);
