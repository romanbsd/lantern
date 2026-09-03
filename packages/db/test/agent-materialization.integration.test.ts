import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Evidence, ExternalAction } from "@lantern/company-model";
import {
  canonicalSha256,
  PostgresCompanyEventStore,
  PostgresEvidenceStore,
  PostgresExternalActionStore,
} from "../src/index.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "11111111-1111-4111-8111-111111111111";
const runId = "22222222-2222-4222-8222-222222222222";

if (!databaseUrl) {
  describe.skip("agent materialization PostgreSQL integration", () => {
    it("requires TEST_DATABASE_URL", () => expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_materialize_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    // Migration files share one test database across parallel suites and
    // CREATE EXTENSION is not atomic under concurrency; serialize application.
    await sql.unsafe(`SELECT pg_advisory_lock(724651987)`);
    try {
      const directory = new URL("../migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await sql.unsafe(source);
    } finally {
      await sql.unsafe(`SELECT pg_advisory_unlock(724651987)`);
    }
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id, started_at
    ) VALUES (${runId}, ${companyId}, ${applicationId}, 'marketing-director',
      'marketing.plan', 'running', '{}', 'materialize-run-1',
      '44444444-4444-4444-8444-444444444444', 'human', 'operator-1', now())`;
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("persists evidence, exact-digest approval, and durable events", async () => {
    const evidenceStore = new PostgresEvidenceStore(sql);
    const actionStore = new PostgresExternalActionStore(sql);
    const events = new PostgresCompanyEventStore(sql);
    const now = "2026-09-02T12:00:00Z";
    const evidenceContent = { metric: "activation", value: 0.42 };
    const evidence: Evidence = {
      id: "55555555-5555-4555-8555-555555555555",
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: now,
      createdBy: { kind: "agent", id: "researcher" },
      traceId: "44444444-4444-4444-8444-444444444444",
      causationId: runId,
      correlationId: runId,
      provenance: [],
      source: "integration-test",
      observedAt: now,
      content: evidenceContent,
      contentSha256: canonicalSha256(evidenceContent),
      confidence: 0.9,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    };
    await evidenceStore.record(evidence);
    await expect(
      evidenceStore.get(applicationId, evidence.id),
    ).resolves.toMatchObject({
      id: evidence.id,
      content: evidenceContent,
      contentSha256: evidence.contentSha256,
    });
    await expect(evidenceStore.list(applicationId, 1)).resolves.toEqual([
      expect.objectContaining({
        id: evidence.id,
        content: evidenceContent,
        contentSha256: evidence.contentSha256,
      }),
    ]);
    await expect(
      evidenceStore.record({
        ...evidence,
        id: "56565656-5656-4656-8656-565656565656",
        contentSha256: "e".repeat(64),
      }),
    ).rejects.toThrow(/digest does not match/);
    await expect(
      evidenceStore.requireAll(applicationId, [evidence.id]),
    ).resolves.toBeUndefined();
    const request = { channel: "social", text: "Bounded draft" };
    const action: ExternalAction = {
      id: "66666666-6666-4666-8666-666666666666",
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: now,
      createdBy: { kind: "agent", id: "marketer" },
      traceId: evidence.traceId,
      causationId: runId,
      correlationId: runId,
      provenance: [],
      runId,
      capability: "social.publish",
      riskClass: 2,
      status: "pending_approval",
      request,
      requestSha256: canonicalSha256(request),
      idempotencyKey: `${runId}:action:0`,
      approvalId: "77777777-7777-4777-8777-777777777777",
      providerReference: null,
    };
    await actionStore.propose(action);
    expect(await actionStore.pendingApprovals(applicationId)).toHaveLength(1);
    await expect(
      actionStore.resolve(
        applicationId,
        action.id,
        "approved",
        "operator-1",
        null,
      ),
    ).resolves.toMatchObject({
      status: "approved",
      requestSha256: action.requestSha256,
    });
    await sql`
      UPDATE application_controls SET external_actions_enabled = true
       WHERE application_id = ${applicationId}
    `;
    const claim = await actionStore.claimNextApproved(["social.publish"]);
    expect(claim).toMatchObject({
      action: { id: action.id, status: "executing" },
      attempt: 1,
    });
    if (!claim) throw new Error("Expected an external-action claim");
    await expect(
      actionStore.succeed(claim, {
        response: { delivered: true },
        providerReference: "provider-42",
      }),
    ).resolves.toMatchObject({
      status: "succeeded",
      providerReference: "provider-42",
    });
    expect((await events.pending()).map((event) => event.eventType)).toEqual(
      expect.arrayContaining([
        "evidence.recorded",
        "external_action.proposed",
        "external_action.approved",
        "external_action.succeeded",
      ]),
    );
    const claimedEvents = await events.claimPending("integration-projector", [
      "external_action.succeeded",
    ]);
    expect(claimedEvents.map((event) => event.eventType)).toEqual([
      "external_action.succeeded",
    ]);
    await events.acknowledge(
      claimedEvents[0]?.id ?? "missing-event",
      "integration-projector",
    );
    expect(
      (await events.pending()).map((event) => event.eventType),
    ).not.toContain("external_action.succeeded");
  });
}
