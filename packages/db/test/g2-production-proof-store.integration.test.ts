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
    ] as const) {
      await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
        VALUES (${id}, ${companyId}, ${slug}, ${slug}, 'active', 1000000)`;
    }
    for (const [id, appId] of [
      [runId, applicationId],
      [otherRunId, otherApplicationId],
    ] as const) {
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

  async function publicationProof(httpStatus: number, foreignUrl = false) {
    const hypothesisId = randomUUID(),
      experimentId = randomUUID(),
      assetId = randomUUID(),
      draftId = randomUUID();
    const publishId = randomUUID(),
      compensateId = randomUUID();
    const canonicalUrl = "https://mycologist.example/learn/growing";
    const digest = "a".repeat(64);
    await sql`INSERT INTO hypotheses (application_id, id, specification) VALUES (${applicationId}, ${hypothesisId}, '{}')`;
    await sql`INSERT INTO experiments (application_id, id, hypothesis_id, title, status, specification)
      VALUES (${applicationId}, ${experimentId}, ${hypothesisId}, 'W03a', 'approved', '{}')`;
    await sql`INSERT INTO assets (application_id, id, experiment_id, status, channel, format, title, content, call_to_action, risk, content_sha256, author_id)
      VALUES (${applicationId}, ${assetId}, ${experimentId}, 'approved', 'web', 'copy', 'Growing', 'Reviewed body', 'Learn', 'low', ${digest}, 'editor')`;
    const evidenceIds: string[] = [];
    for (const operation of ["publish", "unpublish"] as const) {
      const id = randomUUID();
      evidenceIds.push(id);
      const observedAt =
        operation === "publish"
          ? "2026-09-30T10:06:59Z"
          : "2026-09-30T10:07:59Z";
      const content = {
        kind: "payload_publication_observation",
        provider: "payload",
        operation,
        providerDocumentId: draftId,
        canonicalUrl,
        status: operation === "publish" ? "published" : "draft",
        delivery: {
          observedAt,
          httpStatus: operation === "publish" ? 200 : httpStatus,
          contentType: "text/html",
          bodySha256: digest,
          canonicalUrl: operation === "publish" ? canonicalUrl : null,
          robots: null,
          indexable: operation === "publish",
        },
      };
      await sql`INSERT INTO evidence_records (application_id, id, company_id, source, observed_at, content_sha256, confidence, sensitivity, trace_id, created_by_kind, created_by_id, content)
        VALUES (${applicationId}, ${id}, ${companyId}, 'payload:publication_observation', ${observedAt}, ${digest}, 1, 'internal', ${id}, 'service', 'fixture', ${sql.json(content)})`;
    }
    await sql`INSERT INTO payload_content_drafts (application_id, id, asset_id, locale, document_key, provider_document_id, remote_revision, status, content, content_sha256, request_sha256, last_idempotency_key, preview_url, preview_evidence_id)
      VALUES (${applicationId}, ${draftId}, ${assetId}, 'en-US', ${draftId}, ${draftId}, 'revision-1', 'draft', '{}', ${digest}, ${digest}, ${draftId}, ${canonicalUrl}, ${evidenceIds[0]!})`;
    for (const [id, operation, evidenceId, occurredAt] of [
      [publishId, "publish", evidenceIds[0]!, "2026-09-30T10:07:00Z"],
      [compensateId, "unpublish", evidenceIds[1]!, "2026-09-30T10:08:00Z"],
    ]) {
      await sql`INSERT INTO external_actions (application_id, company_id, trace_id, id, action_type, idempotency_key, request_sha256, approved_request_sha256, request, status, created_at)
        VALUES (${applicationId}, ${companyId}, ${id!}, ${id!}, 'payload_content_publication', ${id!}, ${digest}, ${digest}, ${sql.json({ canonicalUrl: foreignUrl && operation === "unpublish" ? "https://foreign.example/" : canonicalUrl })}, 'succeeded', '2026-09-30T10:00:01Z')`;
      await sql`INSERT INTO payload_publication_events (application_id, id, action_id, draft_id, operation, status, provider_document_id, remote_revision, canonical_url, evidence_id, compensates_action_id, occurred_at)
        VALUES (${applicationId}, ${randomUUID()}, ${id!}, ${draftId}, ${operation!}, ${operation === "publish" ? "published" : "draft"}, ${draftId}, 'revision-1', ${canonicalUrl}, ${evidenceId!}, ${operation === "publish" ? null : publishId}, ${occurredAt!})`;
    }
    const report = await new PostgresG2ProductionProofStore(sql).verify({
      ...refs,
      publishActionId: publishId,
      compensationActionId: compensateId,
    });
    const foreignReport = await new PostgresG2ProductionProofStore(sql).verify({
      ...refs,
      applicationId: otherApplicationId,
      publishActionId: publishId,
      compensationActionId: compensateId,
    });
    expect(foreignReport.checks[2]).toMatchObject({ passed: false });
    return report.checks[2];
  }

  it("hydrates publication delivery and rejects outage or mismatched approved URLs", async () => {
    expect(await publicationProof(404)).toMatchObject({ passed: true });
    expect(await publicationProof(410)).toMatchObject({ passed: true });
    expect(await publicationProof(503)).toMatchObject({ passed: false });
    expect(await publicationProof(404, true)).toMatchObject({ passed: false });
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
