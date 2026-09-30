import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { databaseUrlForTests } from "../../../test-support/database-url.js";
import {
  PostgresG2ProductionProofStore,
  type G2ProductionProofReferences,
} from "../src/g2-production-proof-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("G2 proof PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_g2_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = randomUUID();
  const otherApplicationId = randomUUID();
  const runId = randomUUID();
  const otherRunId = randomUUID();
  const startedAt = "2026-09-30T10:00:00.000Z";
  const refs: G2ProductionProofReferences = {
    applicationId,
    startedAt,
    eveRunId: randomUUID(),
    restartRunId: runId,
    restartAuditEventId: randomUUID(),
    restartAgentKey: "researcher",
    publishActionId: randomUUID(),
    compensationActionId: randomUUID(),
    collectorRunId: randomUUID(),
  };
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const migrations = readdirSync(new URL("../migrations/", import.meta.url))
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) =>
        readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"),
      )
      .join("\n");
    await sql.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      await sql.unsafe(migrations);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651987)");
    }
    for (const [id, slug] of [
      [applicationId, "g2-proof"],
      [otherApplicationId, "g2-other"],
    ]) {
      await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
        VALUES (${id}, ${companyId}, ${slug}, ${slug}, 'active', 1000000)`;
    }
    for (const [id, appId] of [
      [runId, applicationId],
      [otherRunId, otherApplicationId],
    ]) {
      await sql`INSERT INTO agent_runs (id, company_id, application_id, role, capability, status,
        input, idempotency_key, trace_id, requested_by_kind, requested_by_id, created_at, started_at, completed_at)
        VALUES (${id}, ${companyId}, ${appId}, 'researcher', 'marketing.fixture', 'completed', '{}',
          ${id}, ${id}, 'human', 'operator', '2026-09-30T10:00:30Z',
          '2026-09-30T10:01:00Z', '2026-09-30T10:03:00Z')`;
    }
    await sql`INSERT INTO eve_run_bindings (application_id, run_id, agent_id, agent_revision,
      request_sha256, session_id, turn_id, status, model_class, updated_at)
      VALUES (${applicationId}, ${runId}, 'researcher', 'v1', ${"a".repeat(64)},
        'g2-session', 'g2-turn', 'completed', 'default', '2026-09-30T10:03:00Z')`;
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  async function audit(scope: {
    applicationId?: string;
    runId?: string;
    serviceName: string;
  }) {
    const id = randomUUID();
    await sql`INSERT INTO audit_events (id, occurred_at, event_type, service, message,
      company_id, application_id, run_id, metadata)
      VALUES (${id}, '2026-09-30T10:02:00Z', 'agent.runtime.restarted', 'eve-fleet',
        'Restarted Eve agent', ${companyId}, ${scope.applicationId ?? null},
        ${scope.runId ?? null}, ${sql.json({ key: "researcher", serviceName: scope.serviceName })})`;
    return id;
  }

  it("accepts a global fleet restart tied to the same service and run window", async () => {
    const restartAuditEventId = await audit({ serviceName: "eve-researcher" });
    const report = await new PostgresG2ProductionProofStore(sql).verify({
      ...refs,
      restartAuditEventId,
    });
    expect(report.checks[1]).toMatchObject({ passed: true });
    expect(report.passed).toBe(false); // Other three live lineages are deliberately absent.
  });

  it("rejects an audit explicitly scoped to another application or run", async () => {
    for (const scope of [
      { applicationId: otherApplicationId, serviceName: "eve-researcher" },
      { runId: otherRunId, serviceName: "eve-researcher" },
      { serviceName: "eve-director" },
    ]) {
      const restartAuditEventId = await audit(scope);
      const report = await new PostgresG2ProductionProofStore(sql).verify({
        ...refs,
        restartAuditEventId,
      });
      expect(report.checks[1]).toMatchObject({ passed: false });
    }
  });
}
