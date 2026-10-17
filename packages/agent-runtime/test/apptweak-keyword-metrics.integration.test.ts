import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";

import type { IntegrationConnection, Run } from "@lantern/company-model";
import {
  PostgresEvidenceStore,
  PostgresLifecycleStore,
  PostgresAppTweakCreditStore,
} from "@lantern/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAppTweakKeywordMetricsHandler } from "../src/apptweak-keyword-metrics.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("AppTweak keyword metrics PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_apptweak_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "81818181-8181-4181-8181-818181818181";
  const otherApplicationId = "82828282-8282-4282-8282-828282828282";
  const runId = "83838383-8383-4383-8383-838383838383";
  const connectionId = "84848484-8484-4484-8484-848484848484";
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
      (${applicationId}, ${companyId}, 'apptweak-spore', 'AppTweak Spore', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'apptweak-other', 'AppTweak Other', 'active', 1000000)`;
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id, started_at
    ) VALUES (
      ${runId}, ${companyId}, ${applicationId}, 'aso-release-manager',
      'aso.keyword_metrics.collect.apptweak', 'running', '{}',
      'apptweak-integration', ${runId}, 'human', 'operator-1', now()
    )`;
    await sql`INSERT INTO application_controls(application_id, external_actions_enabled) VALUES (${applicationId},true)`;
    await sql`INSERT INTO application_configurations(application_id,configuration) VALUES (${applicationId},'{"productSummary":"AppTweak credit integration fixture","appTweakMonthlyCreditLimit":200}')`;
    await sql`INSERT INTO integration_connections(id,company_id,application_id,scope,provider,display_name,
      capabilities,secret_ref,granted_scopes,account_identity,manifest_revision,created_by,enabled,health_status)
      VALUES (${connectionId},${companyId},${applicationId},'application','apptweak','AppTweak',
        '["aso.keyword_metrics.collect.apptweak"]','LANTERN_APPTWEAK_API_KEY','["apptweak.keyword_metrics.read"]',
        'accounts/lantern','apptweak-keyword-metrics-v1','operator-1',true,'healthy')`;
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("persists and replays one scoped evidence batch with two observations", async () => {
    const evidenceStore = new PostgresEvidenceStore(sql);
    const lifecycleStore = new PostgresLifecycleStore(sql);
    let providerCalls = 0;
    let failEvidenceOnce = true;
    const connection: IntegrationConnection = {
      id: connectionId,
      type: "integration_connection",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: "2026-09-08T10:00:00.000Z",
      createdBy: { kind: "human", id: "operator-1" },
      traceId: runId,
      causationId: null,
      correlationId: null,
      provenance: [],
      scope: "application",
      provider: "apptweak",
      displayName: "Lantern AppTweak",
      capabilities: ["aso.keyword_metrics.collect.apptweak"],
      secretRef: "LANTERN_APPTWEAK_API_KEY",
      grantedScopes: ["apptweak.keyword_metrics.read"],
      accountIdentity: "accounts/lantern",
      manifestRevision: "apptweak-keyword-metrics-v1",
      enabled: true,
      health: { status: "healthy", code: null, message: null, retryAt: null },
      lastCheckedAt: "2026-09-08T10:00:00.000Z",
      updatedAt: "2026-09-08T10:00:00.000Z",
    };
    const handler = createAppTweakKeywordMetricsHandler({
      timeoutMs: 30_000,
      credits: new PostgresAppTweakCreditStore(sql),
      connections: { get: async () => connection },
      evidence: {
        record: async (evidence) => {
          if (failEvidenceOnce) {
            failEvidenceOnce = false;
            throw new Error("Evidence fixture unavailable after billing");
          }
          return evidenceStore.record(evidence);
        },
      },
      lifecycle: lifecycleStore,
      collect: async () => {
        providerCalls += 1;
        return {
          provider: "apptweak",
          observedAt: "2026-09-08T10:01:00.000Z",
          country: "us",
          language: "en",
          device: "iphone",
          metrics: [
            {
              keyword: "microdosing",
              volume: { value: 42, date: "2026-09-08" },
              searchPopularity: { value: 37, date: "2026-09-08" },
              difficulty: { value: 61, date: "2026-09-08" },
              results: { value: 1540, date: "2026-09-08" },
            },
            {
              keyword: "mushroom growing",
              volume: { value: null, date: "2026-09-08" },
              searchPopularity: null,
              difficulty: { value: 28, date: "2026-09-08" },
              results: null,
            },
          ],
          creditsCharged: 61,
          maximumCredits: 81,
        };
      },
      now: () => new Date("2026-09-08T10:02:00.000Z"),
    });
    const run = {
      id: runId,
      type: "run",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: "2026-09-08T10:00:00.000Z",
      createdBy: { kind: "human", id: "operator-1" },
      traceId: runId,
      causationId: null,
      correlationId: null,
      provenance: [],
      role: "aso-release-manager",
      capability: "aso.keyword_metrics.collect.apptweak",
      status: "running",
      input: {
        connectionId,
        idempotencyKey: "apptweak-integration",
        accountIdentity: "accounts/lantern",
        keywords: ["microdosing", "mushroom growing"],
        country: "us",
        language: "en",
        device: "iphone",
        maxCreditCost: 100,
        freshnessDays: 14,
      },
      parentRunId: null,
      startedAt: "2026-09-08T10:00:30.000Z",
      completedAt: null,
      output: null,
      error: null,
    } satisfies Run;
    await sql`UPDATE agent_runs SET input=${sql.json(run.input)} WHERE id=${runId}`;
    const execute = () =>
      handler({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      });

    await expect(execute()).rejects.toThrow(
      "Evidence fixture unavailable after billing",
    );
    expect(
      await new PostgresAppTweakCreditStore(sql).summary(applicationId),
    ).toMatchObject({ usedCredits: "61", heldCredits: "0" });
    // Historical repair never rechecks credentials or invokes the provider.
    connection.enabled = false;
    await sql`UPDATE integration_connections SET enabled=false WHERE id=${connectionId}`;
    await expect(execute()).resolves.toMatchObject({
      observationIds: expect.any(Array),
    });
    await expect(execute()).resolves.toMatchObject({
      observationIds: expect.any(Array),
    });
    expect(providerCalls).toBe(1);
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
      observations: "2",
      links: "2",
      other: "0",
    });
    const [evidence] =
      await sql`SELECT source, content, expires_at AS "expiresAt"
      FROM evidence_records WHERE application_id = ${applicationId}`;
    expect(evidence).toMatchObject({
      source: "aso:apptweak:keyword_metrics",
      expiresAt: new Date("2026-09-22T10:01:00.000Z"),
      content: { epistemicStatus: "source_claim", untrusted: true },
    });
  });
}
