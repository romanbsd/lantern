import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MarketScoutingPolicyConfigSchema } from "@lantern/contracts";
import {
  canonicalSha256,
  PostgresMarketScoutingStore,
  PostgresScheduleStore,
} from "../src/index.js";
import { applyMigrations } from "../src/migrations.js";
import { databaseUrlForTests } from "../../../test-support/database-url.js";

const databaseUrl = databaseUrlForTests();
if (!databaseUrl) {
  describe.skip("market scouting store PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () => {
      expect(databaseUrl).toBeUndefined();
    });
  });
} else {
  const schema = `lantern_scouting_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "10000000-0000-4000-8000-000000000001";
  const applicationId = "20000000-0000-4000-8000-000000000001";
  const policy = MarketScoutingPolicyConfigSchema.parse({
    schemaVersion: 1,
    cadenceHours: 6,
    sources: [],
    limits: {
      maxSearches: 12,
      maxPageReads: 20,
      maxCandidates: 50,
      maxCycleCostMicros: "500000",
      maxDailyCostMicros: "1000000",
    },
  });
  const policyDigest = canonicalSha256(policy);
  const policyRevision = 1;
  const cycleKey = "2026-11-08T06:00:00.000Z";
  let setup: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;
  let store: PostgresMarketScoutingStore;

  beforeAll(async () => {
    setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const directory = fileURLToPath(new URL("../migrations/", import.meta.url));
    await applyMigrations(setup, directory);
    await setup`
      INSERT INTO companies (id, slug, name, status)
      VALUES (${companyId}, 'scouting-company', 'Scouting Company', 'active')
    `;
    await setup`
      INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${applicationId}, ${companyId}, 'scouting-app', 'Scouting App', 'active', 1000000)
    `;
    await setup`
      INSERT INTO market_scouting_policy_revisions
        (application_id, company_id, revision, config, policy_digest, created_by)
      VALUES
        (${applicationId}, ${companyId}, ${policyRevision}, ${setup.json(policy)}, ${policyDigest}, 'test')
    `;
    sql = postgres(databaseUrl, {
      max: 8,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    store = new PostgresMarketScoutingStore(sql);
  }, 30_000);

  afterAll(async () => {
    await sql.end();
    await setup.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
    await setup.end();
  });

  it("admits one logical cycle across concurrent callers and keeps unknown receipts immutable", async () => {
    const attemptedIds = Array.from({ length: 8 }, () => randomUUID());
    const admitted = await Promise.all(
      attemptedIds.map((id) =>
        store.admitCycle({
          id,
          applicationId,
          companyId,
          policyRevision,
          policyDigest,
          cycleKey,
          runId: null,
          scheduleId: null,
          status: "executing",
          startedAt: cycleKey,
          finishedAt: null,
          nextDueAt: "2026-11-08T12:00:00.000Z",
          progress: {},
        }),
      ),
    );
    expect(admitted.filter(Boolean)).toHaveLength(1);
    const state = await store.getCycleState(
      applicationId,
      policyRevision,
      cycleKey,
    );
    if (!state)
      throw new Error("Admitted market scouting cycle was not persisted");
    expect(state).toMatchObject({ status: "executing" });
    expect(attemptedIds).toContain(state.id);
    await expect(
      store.admitCycle({
        id: "50000000-0000-4000-8000-000000000001",
        applicationId,
        companyId,
        policyRevision,
        policyDigest,
        cycleKey,
        runId: null,
        scheduleId: null,
        status: "executing",
        startedAt: cycleKey,
        finishedAt: null,
        nextDueAt: "2026-11-08T12:00:00.000Z",
        progress: {},
      }),
    ).resolves.toBe(false);

    const receipt = {
      id: state.id,
      applicationId,
      policyRevision,
      cycleKey,
      scheduleId: null,
      runId: null,
      status: "unknown" as const,
      startedAt: cycleKey,
      finishedAt: "2026-11-08T06:01:00.000Z",
      nextDueAt: "2026-11-08T12:00:00.000Z",
      searchCount: 0,
      pageReadCount: 0,
      candidateCount: 0,
      duplicateCount: 0,
      costStatus: "unknown" as const,
      costMicros: null,
      policyDigest,
      sources: [],
    };
    await store.settleCycle(receipt);
    await expect(store.settleCycle(receipt)).rejects.toThrow(
      "Market scouting cycle state is missing",
    );
    const settled = await sql`
      SELECT receipt FROM market_scouting_cycle_receipts
      WHERE application_id = ${applicationId}
    `;
    expect(settled).toHaveLength(1);
    expect(settled[0]?.receipt).toEqual(receipt);
    await expect(
      sql`UPDATE market_scouting_cycle_receipts SET settled_at = now() WHERE cycle_id = ${receipt.id}`,
    ).rejects.toThrow(/immutable/);
  });

  it("serializes concurrent activation requests and preserves revision receipts for retries", async () => {
    const schedules = new PostgresScheduleStore(sql);
    const scheduleId = "70000000-0000-4000-8000-000000000001";
    await schedules.create({
      id: scheduleId as never,
      companyId,
      applicationId: applicationId as never,
      name: "Continuous market scouting",
      cronExpression: "0 */6 * * *",
      timezone: "UTC",
      jitterSeconds: 0,
      misfirePolicy: "latest",
      misfireGraceSeconds: 21600,
      maxCatchUpRuns: 1,
      enabled: true,
      template: {
        role: "growth-scout",
        capability: "marketing.scout",
        recipient: "worker",
        input: { schemaVersion: 1 },
        schemaRef: "urn:lantern:test",
        schemaHash: "b".repeat(64),
      },
      version: 1,
      nextScheduledAt: "2026-11-08T06:00:00.000Z",
      nextRunAt: "2026-11-08T06:00:00.000Z",
      lastScheduledAt: null,
      lastRunId: null,
      skippedOccurrences: 0,
      createdBy: "test",
      createdAt: "2026-11-08T05:00:00.000Z",
      updatedAt: "2026-11-08T05:00:00.000Z",
    });
    const activation = {
      applicationId,
      companyId,
      config: policy,
      policyDigest,
      previewDigest: "c".repeat(64),
      requestId: "80000000-0000-4000-8000-000000000001",
      scheduleId,
      nextDueAt: "2026-11-08T06:00:00.000Z",
      actorId: "operator-1",
      now: "2026-11-08T05:00:00.000Z",
    };
    const intent = await store.prepareActivationIntent({
      applicationId,
      companyId,
      config: policy,
      policyDigest,
      previewDigest: activation.previewDigest,
      requestId: activation.requestId,
      actorId: activation.actorId,
      expectedRevision: null,
      expectedLifecycle: null,
      now: activation.now,
    });
    expect(intent.status).toBe("pending");
    expect(
      await store.linkActivationIntentSchedule({
        applicationId,
        requestId: activation.requestId,
        scheduleId,
        now: activation.now,
      }),
    ).toBe(true);
    const [first, retry] = await Promise.all([
      store.activatePolicy(activation),
      store.activatePolicy(activation),
    ]);
    expect(first.revision).toBe(2);
    expect(retry.revision).toBe(first.revision);
    expect(
      await store.getActivationIntent(applicationId, activation.requestId),
    ).toMatchObject({ status: "pending", policyRevision: first.revision });
    expect(
      await store.getActivationRequest(applicationId, activation.requestId),
    ).toMatchObject({
      revision: first.revision,
      previewDigest: activation.previewDigest,
    });
    await expect(
      store.activatePolicy({ ...activation, previewDigest: "d".repeat(64) }),
    ).rejects.toThrow("reused with a different preview");
    const revisions = await sql`
      SELECT revision FROM market_scouting_policy_revisions
      WHERE application_id = ${applicationId} ORDER BY revision
    `;
    expect(revisions.map((row) => Number(row.revision))).toEqual([1, 2]);
    const requests = await sql`
      SELECT request_id FROM market_scouting_activation_requests
      WHERE application_id = ${applicationId}
    `;
    expect(requests).toHaveLength(1);
    expect(
      await store.completeActivationIntent({
        applicationId,
        requestId: activation.requestId,
        policyRevision: first.revision,
        now: activation.now,
      }),
    ).toBe(true);
    expect(
      await store.getActivationIntent(applicationId, activation.requestId),
    ).toMatchObject({ status: "completed", policyRevision: first.revision });
  });
}
