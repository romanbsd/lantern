import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresEveBudgetPort } from "../src/eve-host.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("Eve budget PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_eve_budget_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "91919191-9191-4919-8919-919191919191";
  const runId = "81818181-8181-4818-8818-818181818181";
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const source = readdirSync(new URL("../../db/migrations/", import.meta.url))
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) =>
        readFileSync(
          new URL(`../../db/migrations/${name}`, import.meta.url),
          "utf8",
        ),
      )
      .join("\n");
    await sql.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      await sql.unsafe(source);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651987)");
    }
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${applicationId}, ${companyId}, 'eve-budget', 'Eve Budget', 'active', 1000000)`;
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id
    ) VALUES (
      ${runId}, ${companyId}, ${applicationId}, 'fixture', 'marketing.fixture',
      'running', '{}', 'eve-budget-run', ${runId}, 'human', 'operator-1'
    )`;
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("reserves and settles Eve model spend in the authoritative ledger", async () => {
    const budget = createPostgresEveBudgetPort(sql);
    const input = {
      applicationId,
      agentRunId: runId,
      model: "gpt-5-mini",
      estimatedCostMicros: "10000",
      idempotencyKey: `eve:${runId}:fixture-v1`,
    };
    const first = await budget.reserve(input);
    const replay = await budget.reserve(input);
    expect(replay).toEqual(first);
    await budget.settle(applicationId, first.reservationId, "1250");

    const rows = await sql<
      Array<{
        agent_run_id: string;
        tool_id: string;
        status: string;
        estimated_cost_micros: string;
        actual_cost_micros: string;
      }>
    >`
      SELECT agent_run_id, tool_id, status,
             estimated_cost_micros::text, actual_cost_micros::text
        FROM budget_reservations
       WHERE id = ${first.reservationId}
    `;
    expect(rows[0]).toEqual({
      agent_run_id: runId,
      tool_id: "eve:gpt-5-mini",
      status: "settled",
      estimated_cost_micros: "10000",
      actual_cost_micros: "1250",
    });
  });
}
