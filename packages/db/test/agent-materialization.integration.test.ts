import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Evidence, ExternalAction } from "@lantern/company-model";
import {
  canonicalSha256,
  PostgresCompanyEventStore,
  PostgresEvidenceStore,
  PostgresExternalActionStore,
  PostgresRunStore,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "11111111-1111-4111-8111-111111111111";
const runId = "22222222-2222-4222-8222-222222222222";

if (!databaseUrl) {
  describe.skip("agent materialization PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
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

  it("resumes a run left running by a terminated worker as a new attempt", async () => {
    const store = new PostgresRunStore(sql);

    await expect(store.markRunning(runId)).resolves.toMatchObject({
      id: runId,
      status: "running",
    });
    const rows = await sql<Array<{ attempt_count: number }>>`
      SELECT attempt_count FROM agent_runs WHERE id = ${runId}
    `;
    expect(rows[0]?.attempt_count).toBe(1);
  });

  it("requeues a dead letter atomically only when pg-boss accepts its retry", async () => {
    const store = new PostgresRunStore(sql);
    await sql`
      UPDATE agent_runs SET status = 'dead_letter', completed_at = now(),
        capability = 'measurement.collect.store_reports', queue_job_id = ${runId},
        error = '{"code":"agent_execution_failed","retryable":false}'
       WHERE id = ${runId}
    `;
    const replay = vi.fn(async () => true);
    const request = {
      companyId,
      applicationId,
      runId,
      actorId: "operator-1",
      reason: "Read-only recovery",
    };
    await expect(
      store.requeueDeadLetter(request, replay),
    ).resolves.toMatchObject({
      status: "queued",
      error: { code: "agent_execution_failed" },
      completedAt: null,
    });
    expect(replay).toHaveBeenCalledOnce();

    await sql`
      UPDATE agent_runs SET status = 'dead_letter', completed_at = now()
       WHERE id = ${runId}
    `;
    await expect(
      store.requeueDeadLetter(request, async () => false),
    ).rejects.toThrow(/not in a replayable terminal state/);
    await expect(store.getById(runId)).resolves.toMatchObject({
      status: "dead_letter",
    });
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

    const interruptedAction: ExternalAction = {
      ...action,
      id: "68686868-6868-4686-8686-686868686868",
      status: "approved",
      riskClass: 0,
      approvalId: null,
      request: { channel: "social", text: "Interrupted delivery" },
      requestSha256: canonicalSha256({
        channel: "social",
        text: "Interrupted delivery",
      }),
      idempotencyKey: `${runId}:action:interrupted`,
    };
    await actionStore.propose(interruptedAction);
    const interruptedClaim = await actionStore.claimNextApproved([
      "social.publish",
    ]);
    expect(interruptedClaim?.action.id).toBe(interruptedAction.id);
    await sql`
      UPDATE external_actions SET execution_lease_expires_at = now() - interval '1 second'
       WHERE id = ${interruptedAction.id}
    `;

    await expect(actionStore.recoverExpiredLeases()).resolves.toBe(1);
    await expect(
      actionStore.claimNextApproved(["social.publish"]),
    ).resolves.toBeNull();

    const scheduledAction: ExternalAction = {
      ...action,
      id: "69696969-6969-4696-8696-696969696969",
      status: "approved",
      riskClass: 0,
      approvalId: null,
      request: { channel: "social", text: "Scheduled delivery" },
      requestSha256: canonicalSha256({
        channel: "social",
        text: "Scheduled delivery",
      }),
      idempotencyKey: `${runId}:action:scheduled`,
    };
    await actionStore.propose(scheduledAction, "2099-01-01T00:00:00.000Z");
    await expect(
      actionStore.claimNextApproved(["social.publish"]),
    ).resolves.toBeNull();
    await sql`
      UPDATE external_actions SET next_attempt_at = now()
       WHERE application_id = ${applicationId} AND id = ${scheduledAction.id}
    `;
    const scheduledClaim = await actionStore.claimNextApproved([
      "social.publish",
    ]);
    expect(scheduledClaim).toMatchObject({
      action: { id: scheduledAction.id },
    });
    await sql`
      UPDATE external_actions SET execution_lease_expires_at = now() - interval '1 second'
       WHERE application_id = ${applicationId} AND id = ${scheduledAction.id}
    `;
    await expect(
      actionStore.recoverExpiredLeases(["social.publish"]),
    ).resolves.toBe(1);
    await expect(
      actionStore.claimNextApproved(["social.publish"]),
    ).resolves.toMatchObject({
      action: { id: scheduledAction.id },
      attempt: 2,
    });
    expect(await actionStore.list(applicationId)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: action.id, status: "succeeded" }),
        expect.objectContaining({
          id: interruptedAction.id,
          status: "reconciling",
        }),
      ]),
    );
    expect((await events.pending()).map((event) => event.eventType)).toEqual(
      expect.arrayContaining([
        "evidence.recorded",
        "external_action.proposed",
        "external_action.approved",
        "external_action.succeeded",
        "external_action.reconciling",
        "external_action.retry_scheduled",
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
