import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type { Run } from "@lantern/company-model";
import { PostgresEvidenceStore, PostgresLifecycleStore } from "@lantern/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMarketClaimHandler } from "../src/market-claim.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("market claim PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_market_claim_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "81818181-8181-4181-8181-818181818181";
  const otherApplicationId = "82828282-8282-4282-8282-828282828282";
  const runId = "83838383-8383-4383-8383-838383838383";
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      const directory = new URL("../../db/migrations/", import.meta.url);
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
      VALUES
      (${applicationId}, ${companyId}, 'market-spore', 'Market Spore', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'market-other', 'Market Other', 'active', 1000000)`;
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id, started_at
    ) VALUES (
      ${runId}, ${companyId}, ${applicationId}, 'customer-researcher',
      'evidence.record.market_claim', 'running', '{}', 'market-claim-integration',
      ${runId}, 'human', 'operator-1', now()
    )`;
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("persists and replays one scoped evidence-observation pair", async () => {
    const evidenceStore = new PostgresEvidenceStore(sql);
    const lifecycleStore = new PostgresLifecycleStore(sql);
    const handler = createMarketClaimHandler({
      evidenceStore,
      lifecycleStore,
      loadCompanyId: async (id) => {
        const rows = await sql<Array<{ company_id: string }>>`
          SELECT company_id::text FROM applications WHERE id = ${id}
        `;
        return rows[0]?.company_id ?? null;
      },
      now: () => new Date("2026-09-05T08:01:00.000Z"),
    });
    const run = {
      id: runId,
      type: "run",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: "2026-09-05T08:00:00.000Z",
      createdBy: { kind: "human", id: "operator-1" },
      traceId: runId,
      causationId: null,
      correlationId: null,
      provenance: [],
      role: "customer-researcher",
      capability: "evidence.record.market_claim",
      status: "running",
      input: {
        competitorName: "Cap Club",
        productName: null,
        claim: "The source says users can track daily microdoses.",
        sourceUrl: "https://competitor.example/features",
        sourceTitle: null,
        observedAt: "2026-09-05T08:00:00.000Z",
        sourcePublishedAt: null,
        confidence: 0.7,
        freshnessDays: 30,
      },
      parentRunId: null,
      startedAt: "2026-09-05T08:00:30.000Z",
      completedAt: null,
      output: null,
      error: null,
    } satisfies Run;
    const execute = () =>
      handler({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      });

    await expect(execute()).resolves.toMatchObject({ reused: false });
    await expect(execute()).resolves.toMatchObject({ reused: true });
    const counts = await sql<
      Array<{
        evidence: string;
        observations: string;
        links: string;
        other: string;
      }>
    >`
      SELECT
        (SELECT count(*)::text FROM evidence_records WHERE application_id = ${applicationId}) AS evidence,
        (SELECT count(*)::text FROM observations WHERE application_id = ${applicationId}) AS observations,
        (SELECT count(*)::text FROM observation_evidence WHERE application_id = ${applicationId}) AS links,
        (SELECT count(*)::text FROM evidence_records WHERE application_id = ${otherApplicationId}) AS other
    `;
    expect(counts[0]).toEqual({
      evidence: "1",
      observations: "1",
      links: "1",
      other: "0",
    });
    // This is historical immutable evidence, not a request for current belief.
    const [evidence] = await sql`SELECT content, expires_at AS "expiresAt"
      FROM evidence_records WHERE application_id = ${applicationId}`;
    expect(evidence).toMatchObject({
      content: { epistemicStatus: "source_claim", untrusted: true },
      expiresAt: new Date("2026-10-05T08:00:00.000Z"),
    });
  });
}
