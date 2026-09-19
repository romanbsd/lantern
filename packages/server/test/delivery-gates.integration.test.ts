import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PostgresApplicationStore,
  PostgresEvidenceStore,
  EvidenceIdempotencyConflictError,
} from "@lantern/db";
import { canonicalSha256 } from "@lantern/core";
import { OperatorCommandService } from "../src/operator-command-service.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("delivery gate PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_delivery_gates_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  // Seeded by migration 0005: the default Lantern company and its two
  // seeded applications (Spore, Mycologist).
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const sporeId = "11111111-1111-4111-8111-111111111111";
  const mycologistId = "22222222-2222-4222-8222-222222222222";
  const thirdAppId = "93333333-3333-4333-8333-333333333333";
  let sql: ReturnType<typeof postgres>;
  let commands: OperatorCommandService;

  const noopStore = {
    list: async () => [],
  };

  function report(overrides: Record<string, unknown> = {}) {
    const now = new Date().toISOString();
    return {
      requestId: "a1111111-1111-4111-8111-111111111111",
      repository: { url: "https://github.com/example/repo", path: null },
      commitSha: "a".repeat(40),
      ref: "refs/heads/main",
      ci: {
        provider: "github",
        runId: "123",
        runUrl: "https://github.com/example/repo/actions/runs/123",
        workflow: "ci",
        attempt: 1,
        startedAt: now,
        completedAt: now,
      },
      producer: { kind: "bot", id: "ci-bot" },
      reviewer: null,
      sources: [
        {
          kind: "tests",
          status: "passed",
          passed: 10,
          failed: 0,
          skipped: 0,
          errored: 0,
          durationMs: 1_000,
          suiteCount: 2,
        },
      ],
      sourceArtifacts: [],
      completedAt: now,
      ...overrides,
    };
  }

  function policy(overrides: Record<string, unknown> = {}) {
    return {
      policyKey: "default",
      revision: 1,
      maxReportAgeSeconds: 3_600,
      requiredSourceKinds: ["tests"],
      requireIndependentReview: false,
      minTestCount: 1,
      minLineCoverageBps: 0,
      minBranchCoverageBps: 0,
      maxNewFindingsBySeverity: {
        critical: 0,
        high: 0,
        medium: 0,
        low: 0,
        unknown: 0,
      },
      alwaysBlockSeverities: [],
      nonPassingSourceHandling: {
        skipped: "inconclusive",
        cancelled: "inconclusive",
        error: "inconclusive",
        unsupported: "inconclusive",
      },
      baselineEvidenceId: null,
      baselineContentSha256: null,
      allowedTools: [],
      ...overrides,
    };
  }

  beforeAll(async () => {
    const setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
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
    await setup.unsafe(source);
    // companyId/sporeId/mycologistId already exist from migration 0005's seed data.
    await setup`
      INSERT INTO applications
        (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
        (${thirdAppId}, ${companyId}, 'delivery-gate-third-app', 'Third App', 'active', 1000000)
    `;
    await setup`
      INSERT INTO application_controls
        (application_id, external_actions_enabled, publishing_enabled)
      VALUES
        (${thirdAppId}, true, true)
    `;
    await setup`
      INSERT INTO application_configurations (application_id, configuration)
      VALUES
        (${thirdAppId}, ${setup.json({ productSummary: "Third app fixture" })})
    `;
    sql = setup;

    const applications = new PostgresApplicationStore(sql);
    const evidence = new PostgresEvidenceStore(sql);
    commands = new OperatorCommandService(
      applications,
      noopStore as never,
      noopStore as never,
      async () => undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        record: evidence.record.bind(evidence),
        get: evidence.get.bind(evidence),
      },
    );
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end();
  });

  it("records evidence content, provenance, and a company event, and supports a scoped read", async () => {
    const result = await commands.evaluateDeliveryGateReport(
      sporeId,
      { report: report(), policy: policy() },
      "operator-1",
    );

    expect(result.evidenceId).toBeTruthy();
    expect(result.decision.status).toBe("passed");

    const evidenceRows = await sql`
      SELECT source, content_sha256, sensitivity, confidence, content, provenance
        FROM evidence_records
       WHERE application_id = ${sporeId} AND id = ${result.evidenceId}
    `;
    expect(evidenceRows).toHaveLength(1);
    const row = evidenceRows[0];
    expect(row?.source).toBe("engineering:delivery_gate");
    expect(row?.sensitivity).toBe("internal");
    expect(row?.confidence).toBe(1);
    expect(row?.content.decision.status).toBe("passed");
    expect(row?.content.requestId).toBe(report().requestId);
    expect(row?.content.applicationId).toBe(sporeId);
    expect(row?.content_sha256).toBe(canonicalSha256(row?.content));

    const provenance = row?.provenance as Array<{ contentSha256: string }>;
    expect(provenance).toHaveLength(1);
    expect(provenance[0]?.contentSha256).toBe(row?.content_sha256);

    const eventRows = await sql`
      SELECT event_type, payload FROM company_events
       WHERE application_id = ${sporeId} AND aggregate_id = ${result.evidenceId}
    `;
    expect(eventRows).toHaveLength(1);
    expect(eventRows[0]?.event_type).toBe("evidence.recorded");
    expect(eventRows[0]?.payload.contentSha256).toBe(row?.content_sha256);

    const scopedRead = await commands.getDeliveryGateEvaluation(
      sporeId,
      result.evidenceId,
    );
    expect(scopedRead).not.toBeNull();
    expect(scopedRead?.decision.status).toBe("passed");
  });

  it("returns the same logical result without a second evidence row for an equivalent retry", async () => {
    const request = {
      report: report({ requestId: "a2222222-2222-4222-8222-222222222222" }),
      policy: policy(),
    };

    const first = await commands.evaluateDeliveryGateReport(
      mycologistId,
      request,
      "operator-1",
    );
    const second = await commands.evaluateDeliveryGateReport(
      mycologistId,
      request,
      "operator-1",
    );

    expect(second.evidenceId).toBe(first.evidenceId);
    const evidenceRows = await sql`
      SELECT id FROM evidence_records
       WHERE application_id = ${mycologistId} AND id = ${first.evidenceId}
    `;
    expect(evidenceRows).toHaveLength(1);
  });

  it("conflicts on a changed report under the same request id and leaves the original evidence untouched", async () => {
    const requestId = "a3333333-3333-4333-8333-333333333333";

    const first = await commands.evaluateDeliveryGateReport(
      thirdAppId,
      { report: report({ requestId }), policy: policy() },
      "operator-1",
    );

    await expect(
      commands.evaluateDeliveryGateReport(
        thirdAppId,
        {
          report: report({
            requestId,
            commitSha: "b".repeat(40),
          }),
          policy: policy(),
        },
        "operator-1",
      ),
    ).rejects.toThrow(EvidenceIdempotencyConflictError);

    const evidenceRows = await sql`
      SELECT id, content->>'requestId' AS request_id FROM evidence_records
       WHERE application_id = ${thirdAppId} AND id = ${first.evidenceId}
    `;
    expect(evidenceRows).toHaveLength(1);
    expect(evidenceRows[0]?.request_id).toBe(requestId);

    // The rejected second attempt must not have left a partial company event
    // behind: evidence insert and event insert are one transaction, so a
    // conflict on the evidence row rolls back the whole attempt.
    const eventRows = await sql`
      SELECT id FROM company_events
       WHERE application_id = ${thirdAppId} AND aggregate_id = ${first.evidenceId}
    `;
    expect(eventRows).toHaveLength(1);
  });

  it("cannot hydrate a baseline recorded for another application", async () => {
    const baselineResult = await commands.evaluateDeliveryGateReport(
      sporeId,
      {
        report: report({ requestId: "a4444444-4444-4444-8444-444444444444" }),
        policy: policy(),
      },
      "operator-1",
    );

    const crossAppResult = await commands.evaluateDeliveryGateReport(
      mycologistId,
      {
        report: report({ requestId: "a5555555-5555-4555-8555-555555555555" }),
        policy: policy({
          baselineEvidenceId: baselineResult.evidenceId,
          baselineContentSha256: "c".repeat(64),
        }),
      },
      "operator-1",
    );

    expect(crossAppResult.decision.baselineEvidenceId).toBeNull();
    expect(crossAppResult.decision.issues.map((issue) => issue.code)).toContain(
      "baseline.missing",
    );
  });

  it("treats evidence recorded under an unrelated source as not found for a scoped read", async () => {
    const evidence = new PostgresEvidenceStore(sql);
    const content = { note: "not a delivery gate result" };
    const foreignEvidence = await evidence.record({
      id: "a6666666-6666-4666-8666-666666666666",
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId: sporeId,
      createdAt: "2026-09-10T00:00:00.000Z",
      createdBy: { kind: "human", id: "operator-1" },
      traceId: "a7777777-7777-4777-8777-777777777777",
      causationId: null,
      correlationId: null,
      provenance: [],
      source: "engineering:unrelated_source",
      observedAt: "2026-09-10T00:00:00.000Z",
      content,
      contentSha256: canonicalSha256(content),
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    } as never);

    const scopedRead = await commands.getDeliveryGateEvaluation(
      sporeId,
      foreignEvidence.id as never,
    );
    expect(scopedRead).toBeNull();
  });
}
