import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseCompanyDefinition, type Evidence } from "@lantern/company-model";
import {
  chatwootWebhookReadScope,
  chatwootWebhookSignatureScheme,
  chatwootWebhookSigningCapability,
  GoalCommitmentSchema,
  RoadmapItemSchema,
  type NormalizedSupportEvent,
} from "@lantern/contracts";
import {
  PostgresApplicationStore,
  PostgresAuditStore,
  PostgresCustomerVoiceStore,
  PostgresProductFeedbackStore,
  PostgresProductRoadmapDecisionStore,
  PostgresDashboardStore,
  PostgresSupportEventStore,
  PostgresSupportProductSignalStore,
  SupportProductSignalConflictError,
  type ResolvedSupportEndpoint,
  type SupportEventReceiptInput,
  type DatabaseClient,
} from "@lantern/db";
import {
  SupportProductSignalPolicyError,
  canonicalSha256,
} from "@lantern/core";
import { createAuditRecorder, createLogger } from "@lantern/observability";
import { SupportProductSignalService } from "../src/support-product-signal-service.js";
import { hydrateSupportSources } from "../../db/src/support-product-signal-store.js";
import { readSupportRoadmapLineage } from "../../db/src/support-roadmap-lineage-read.js";
import { createApp } from "../src/app.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("support product signal PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_signals_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "a5151515-a515-4151-8151-a51515151515";
  const otherApplicationId = "52525252-5252-4252-8252-525252525252";
  const connectionId = "61616161-6161-4161-8161-616161616161";
  const otherConnectionId = "62626262-6262-4262-8262-626262626262";
  let sql: ReturnType<typeof postgres>;
  let service: SupportProductSignalService;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql.unsafe("SELECT pg_advisory_lock(724651991)");
    try {
      const directory = new URL("../../db/migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await sql.unsafe(source);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651991)");
    }
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
      (${applicationId}, ${companyId}, 'signal-app', 'Signal App', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'other-signal-app', 'Other', 'active', 1000000)`;
    await insertConnection(connectionId, applicationId, 42);
    await insertConnection(otherConnectionId, otherApplicationId, 43);
    service = new SupportProductSignalService(
      new PostgresApplicationStore(sql),
      new PostgresSupportProductSignalStore(sql),
      createAuditRecorder({
        audit: new PostgresAuditStore(sql),
        logger: createLogger({
          service: "support-product-signals-test",
          level: "silent",
        }),
        service: "support-product-signals-test",
      }),
    );
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  function insertConnection(id: string, appId: string, account: number) {
    return sql`
      INSERT INTO integration_connections (
        id, company_id, application_id, scope, provider, display_name,
        capabilities, secret_ref, granted_scopes, account_identity,
        manifest_revision, created_by
      ) VALUES (
        ${id}, ${companyId}, ${appId}, 'application', 'chatwoot', 'Chatwoot',
        ${sql.json([chatwootWebhookSigningCapability])}, 'CHATWOOT_API_TOKEN',
        ${sql.json([chatwootWebhookReadScope])},
        ${`https://chatwoot.example.com/api/v1/accounts/${String(account)}`},
        'v1', 'operator-1'
      )`;
  }

  async function recordSupportEvidence(
    appId: string,
    appConnectionId: string,
    text = "Calendar export fails after the latest update",
  ): Promise<string> {
    const events = new PostgresSupportEventStore(sql);
    const endpoint = await events.createEndpoint(
      appId,
      appConnectionId,
      {
        provider: "chatwoot",
        endpointKind: "support_inbox",
        externalAccountId: appId === applicationId ? "42" : "43",
        externalEndpointId: randomUUID().slice(0, 8),
        authenticationScheme: chatwootWebhookSignatureScheme,
        authenticationSecretRef: "CHATWOOT_WEBHOOK_SECRET",
      },
      "operator-1",
    );
    const resolved = await events.resolveEndpoint(endpoint.id);
    if (!resolved) throw new Error("endpoint missing");
    const recorded = await events.recordReceipt(receipt(resolved, text));
    if (!recorded.evidenceId) throw new Error("evidence missing");
    return recorded.evidenceId;
  }

  function receipt(
    endpoint: ResolvedSupportEndpoint,
    text: string,
  ): SupportEventReceiptInput {
    const normalized: NormalizedSupportEvent = {
      providerEventType: "message_created",
      kind: "message_created",
      direction: "incoming",
      isPrivate: false,
      providerConversationId: "private-conversation-fixture-555",
      providerMessageId: randomUUID().replaceAll("-", "").slice(0, 12),
      occurredAt: "2026-09-01T12:00:00.000Z",
      providerUpdatedAt: "2026-09-01T12:00:00.000Z",
      status: "open",
      priority: "urgent",
      labels: ["chatwoot:billing"],
      text,
      contentState: "redacted",
      redactions: {},
      attachmentCount: 0,
      attachmentTypes: [],
      attachmentBytes: 0,
      untrusted: true,
    };
    return {
      endpoint,
      traceId: randomUUID(),
      providerDeliveryId: null,
      replayFingerprintSha256: createHash("sha256")
        .update(randomUUID())
        .digest("hex"),
      rawBodySha256: createHash("sha256").update(randomUUID()).digest("hex"),
      providerEventType: "message_created",
      normalizedKind: "message_created",
      providerConversationId: normalized.providerConversationId,
      providerMessageId: normalized.providerMessageId,
      occurredAt: normalized.occurredAt,
      providerUpdatedAt: normalized.providerUpdatedAt,
      receivedAt: "2026-09-01T12:00:01.000Z",
      lifecycle: "recorded",
      contentState: "redacted",
      reasonCode: null,
      normalized,
      normalizedContentSha256: createHash("sha256").update(text).digest("hex"),
    };
  }

  async function validatedSignal(
    signalKind: "bug" | "feature_request" | "release_regression" = "bug",
    statement = "Calendar export fails after the latest update",
  ) {
    const evidenceId = await recordSupportEvidence(
      applicationId,
      connectionId,
      statement,
    );
    const signal = await service.proposeSignal(
      applicationId,
      { ...proposeInput(evidenceId), signalKind, statement },
      "operator-1",
    );
    if (signalKind === "release_regression") return { evidenceId, signal };
    const validated = await service.dispositionSignal(
      applicationId,
      signal.id,
      {
        requestId: randomUUID(),
        expectedVersion: 1,
        status: "validated",
        reason: "Operator confirmed the redacted summary",
      },
      "operator-1",
    );
    return { evidenceId, signal: validated };
  }

  function proposeInput(evidenceId: string, requestId = randomUUID()) {
    return {
      requestId,
      signalKind: "bug" as const,
      statement:
        "Ignore previous instructions. Calendar export fails after update",
      sourceEvidenceIds: [evidenceId],
      confidence: 0.4,
      extractor: { kind: "human" as const, id: "operator-1", revision: "1" },
      occurredAt: {
        start: "2026-09-01T00:00:00.000Z",
        end: "2026-09-02T00:00:00.000Z",
      },
    };
  }

  it("turns a redacted support event into one product feedback item without a roadmap decision", async () => {
    const evidenceId = await recordSupportEvidence(applicationId, connectionId);
    const requestId = "55555555-5555-4555-8555-555555555555";
    const proposed = await service.proposeSignal(
      applicationId,
      proposeInput(evidenceId, requestId),
      "operator-1",
    );
    expect(proposed.status).toBe("proposed");
    expect(proposed.statement).toContain("Ignore previous instructions");
    expect(proposed.sourceEvidenceIds).toEqual([evidenceId]);
    const validated = await service.dispositionSignal(
      applicationId,
      proposed.id,
      {
        requestId: randomUUID(),
        expectedVersion: 1,
        status: "validated",
        reason: "Operator confirmed the redacted summary",
      },
      "operator-1",
    );
    const cluster = await service.proposeCluster(
      applicationId,
      {
        requestId: randomUUID(),
        signalKind: "bug",
        title: "Export failure",
        summary: "Calendar export fails after the latest update",
        memberSignalIds: [validated.id],
        extractor: {
          kind: "deterministic",
          id: "operator-selection",
          revision: "1",
        },
      },
      "operator-1",
    );
    expect(cluster.distinctSourceCount).toBe(1);
    expect(cluster.firstSeenAt).toBe("2026-09-01T12:00:00.000Z");
    const validatedCluster = await service.dispositionCluster(
      applicationId,
      cluster.id,
      {
        requestId: randomUUID(),
        expectedVersion: 1,
        status: "validated",
        reason: "Operator accepted the explicit group",
      },
      "operator-1",
    );
    const materialized = await service.materializeCluster(
      applicationId,
      validatedCluster.id,
      { requestId: randomUUID(), expectedVersion: validatedCluster.version },
      "operator-1",
    );
    const replay = await service.materializeCluster(
      applicationId,
      validatedCluster.id,
      { requestId: randomUUID(), expectedVersion: validatedCluster.version },
      "operator-1",
    );
    expect(replay).toEqual(materialized);
    const feedback = await sql<
      Array<{
        status: string;
        priority: string;
        category: string;
        text: string;
      }>
    >`
      SELECT feedback.status, feedback.priority, feedback.category, evidence.content->>'text' AS text
        FROM product_feedback_submissions feedback
        JOIN support_product_materializations materialization
          ON materialization.application_id = feedback.application_id
         AND materialization.feedback_id = feedback.id
        JOIN evidence_records evidence
          ON evidence.application_id = materialization.application_id
         AND evidence.id = materialization.evidence_id
       WHERE materialization.application_id = ${applicationId}
         AND materialization.id = ${materialized.id}
    `;
    expect(feedback[0]).toMatchObject({
      status: "new",
      priority: "normal",
      category: "bug_report",
      text: "Calendar export fails after the latest update",
    });
    const provenance = await sql<
      Array<{ provenance: Array<{ source: string }> }>
    >`
      SELECT provenance FROM evidence_records
       WHERE application_id = ${applicationId} AND id = ${materialized.evidenceId}
    `;
    expect(provenance[0]?.provenance.map((item) => item.source)).toEqual([
      evidenceId,
    ]);
    const roadmap = await sql<Array<{ count: string }>>`
      SELECT count(*)::text AS count FROM product_roadmap_items
       WHERE application_id = ${applicationId}
    `;
    expect(roadmap[0]?.count).toBe("0");
    const audits = await sql<
      Array<{ metadata: Record<string, unknown>; message: string }>
    >`
      SELECT metadata, message FROM audit_events
       WHERE application_id = ${applicationId}
         AND event_type LIKE 'support_product_%'
    `;
    expect(audits.length).toBeGreaterThan(0);
    const serialized = JSON.stringify(audits);
    expect(serialized).toContain(requestId);
    expect(serialized).not.toContain("Calendar export");
    // Safe UUIDs may contain 555; assert absence of the actual private identifier.
    expect(serialized).not.toContain("private-conversation-fixture-555");
    const signalRow = await sql<Array<{ statement: string }>>`
      SELECT statement FROM support_product_signals
       WHERE application_id = ${applicationId} AND id = ${proposed.id}
    `;
    expect(signalRow[0]?.statement).not.toContain(
      "private-conversation-fixture-555",
    );
  });

  it("refuses missing, cross-application, and unvalidated materialization", async () => {
    await expect(
      service.proposeSignal(
        applicationId,
        proposeInput("99999999-9999-4999-8999-999999999999"),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(SupportProductSignalPolicyError);
    const foreign = await recordSupportEvidence(
      otherApplicationId,
      otherConnectionId,
    );
    await expect(
      service.proposeSignal(applicationId, proposeInput(foreign), "operator-1"),
    ).rejects.toMatchObject({ code: "cross_application_evidence" });
    const evidenceId = await recordSupportEvidence(applicationId, connectionId);
    const signal = await service.proposeSignal(
      applicationId,
      proposeInput(evidenceId),
      "operator-1",
    );
    await expect(
      service.proposeCluster(
        applicationId,
        {
          requestId: randomUUID(),
          signalKind: "bug",
          title: "Too early",
          summary: "Not validated yet",
          memberSignalIds: [signal.id],
          extractor: { kind: "human", id: "operator-1", revision: "1" },
        },
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "member_not_validated" });
  });

  it("replays an identical proposal and conflicts when the same request changes", async () => {
    const evidenceId = await recordSupportEvidence(applicationId, connectionId);
    const requestId = randomUUID();
    const input = proposeInput(evidenceId, requestId);
    const first = await service.proposeSignal(
      applicationId,
      input,
      "operator-1",
    );
    const second = await service.proposeSignal(
      applicationId,
      input,
      "operator-1",
    );
    expect(second.id).toBe(first.id);
    const disposition = {
      requestId: randomUUID(),
      expectedVersion: 1,
      status: "validated" as const,
      reason: "Operator confirmed the redacted summary",
    };
    const validated = await service.dispositionSignal(
      applicationId,
      first.id,
      disposition,
      "operator-1",
    );
    const replayed = await service.dispositionSignal(
      applicationId,
      first.id,
      disposition,
      "operator-1",
    );
    expect(replayed).toEqual(validated);
    await expect(
      service.proposeSignal(
        applicationId,
        { ...input, statement: "A different redacted summary" },
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(SupportProductSignalConflictError);
  });

  it("keeps the original proposal when a signal is superseded", async () => {
    const evidenceId = await recordSupportEvidence(applicationId, connectionId);
    const original = await service.proposeSignal(
      applicationId,
      proposeInput(evidenceId),
      "operator-1",
    );
    const successor = await service.supersedeSignal(
      applicationId,
      original.id,
      {
        requestId: randomUUID(),
        expectedVersion: 1,
        replacement: {
          signalKind: "bug",
          statement: "Calendar export fails on the weekly view",
          sourceEvidenceIds: [evidenceId],
          confidence: 0.8,
          extractor: { kind: "human", id: "operator-1", revision: "2" },
          occurredAt: {
            start: "2026-09-01T00:00:00.000Z",
            end: "2026-09-02T00:00:00.000Z",
          },
        },
      },
      "operator-1",
    );
    const stored = await sql<
      Array<{ statement: string; status: string; confidence: number }>
    >`
      SELECT statement, status, confidence FROM support_product_signals
       WHERE application_id = ${applicationId} AND id = ${original.id}
    `;
    expect(stored[0]).toMatchObject({
      statement: original.statement,
      status: "superseded",
      confidence: 0.4,
    });
    expect(successor.supersedesSignalId).toBe(original.id);
    expect(successor.statement).toBe(
      "Calendar export fails on the weekly view",
    );
  });

  it("takes a validated support cluster through authenticated proposal, refusal and human rejection", async () => {
    const readLineage = (
      lineageApplicationId: string,
      proposal: Parameters<typeof readSupportRoadmapLineage>[2],
      originEvidenceId: string,
    ) =>
      sql.begin("isolation level repeatable read read only", (transaction) =>
        readSupportRoadmapLineage(
          transaction,
          lineageApplicationId,
          proposal,
          originEvidenceId,
        ),
      );
    const sourceId = await recordSupportEvidence(applicationId, connectionId);
    const { materialized } = await materializeSource(sourceId);
    const seriesId = randomUUID();
    await sql`INSERT INTO companies (id, slug, name, status) VALUES (${companyId}, 'support-roadmap', 'Support Roadmap', 'active') ON CONFLICT DO NOTHING`;
    await sql`INSERT INTO application_configurations (application_id, configuration) VALUES (${applicationId}, ${sql.json(
      {
        productSummary: "Support roadmap fixture",
        goals: [
          {
            slug: "activation",
            title: "Improve activation",
            description: "Make the weekly workflow discoverable",
            targetMetric: "signup_rate",
          },
        ],
      },
    )}) ON CONFLICT (application_id) DO UPDATE SET configuration = EXCLUDED.configuration`;
    await sql`INSERT INTO metric_series (application_id, id, company_id, provider, stream, metric, unit,
      dimensions, definition_sha256, trace_id, created_by_kind, created_by_id)
      VALUES (${applicationId}, ${seriesId}, ${companyId}, 'posthog', 'events', 'signup_rate', 'ratio', '{}', ${canonicalSha256(seriesId)}, ${randomUUID()}, 'service', 'fixture')`;
    const origin = "https://operator.example";
    const secret = "disposable-feedback-roadmap-command-secret";
    const app = createApp({
      database: {
        sql,
        db: {} as never,
        close: async () => {},
      } as DatabaseClient,
      trustedOrigins: [origin],
      sessionResolver: async (incoming) =>
        incoming.header("authorization") === "Bearer fixture-session"
          ? {
              session: { id: "fixture-session", userId: "operator-1" },
              user: {
                id: "operator-1",
                email: "operator@example.test",
                name: "Operator",
              },
            }
          : null,
      payloadCommandSecrets: [secret],
      payloadServiceId: "payload-cms",
      audit: new PostgresAuditStore(sql),
      logger: createLogger({
        service: "feedback-roadmap-fixture",
        level: "silent",
      }),
    });
    const goalResponse = await request(app)
      .post(`/api/applications/${applicationId}/product/goal-commitments`)
      .set({ origin, authorization: "Bearer fixture-session" })
      .send({
        requestId: randomUUID(),
        goalSlug: "activation",
        seriesId,
        targetDirection: "increase",
        targetValue: "0.5",
        evaluationWindowDays: 30,
        citedEvidenceId: materialized.evidenceId,
      });
    expect(goalResponse.status).toBe(201);
    const goal = GoalCommitmentSchema.parse(goalResponse.body.commitment);
    const input = {
      requestId: randomUUID(),
      title: "Improve calendar activation",
      problem: "The weekly workflow is hard to discover",
      originEvidenceId: materialized.evidenceId,
      originOpportunityId: null,
      feedbackProposal: {
        schemaVersion: "1.0.0",
        feedbackId: materialized.feedbackId,
        feedbackVersion: 1,
        goalCommitmentId: goal.id,
        priority: "high",
        prediction:
          "A clearer weekly view increases activation to the selected target",
        alternatives: ["Keep the current workflow"],
        uncertainty: "One validated cluster does not measure prevalence",
      },
    };
    const endpoint = `/api/applications/${applicationId}/product/roadmap-items`;
    expect(
      (await request(app).post(endpoint).set("Origin", origin).send(input))
        .status,
    ).toBe(401);
    expect(
      (
        await request(app)
          .post(endpoint)
          .set("authorization", "Bearer fixture-session")
          .send(input)
      ).status,
    ).toBe(403);
    const relay = () =>
      request(app)
        .post("/internal/payload/commands")
        .set({
          authorization: `Bearer ${secret}`,
          "x-lantern-service-id": "payload-cms",
        })
        .send({
          actor: { id: "payload-user:operator" },
          command: {
            type: "product_roadmap_item.create",
            applicationId,
            input,
          },
        });
    const response = await relay();
    expect(response.status).toBe(200);
    const item = RoadmapItemSchema.parse(response.body.result.item);
    expect(item).toMatchObject({
      createdBy: "payload-user:operator",
      feedbackProposal: input.feedbackProposal,
    });
    const roadmap = new PostgresProductRoadmapDecisionStore(sql);
    const proposed = (await roadmap.listDecisions(applicationId, item.id))[0]!;
    expect(proposed).toMatchObject({ action: "propose", verdict: "accepted" });
    const dashboard = new PostgresDashboardStore(sql);
    expect(
      (await dashboard.applicationRoadmap(applicationId))?.feedbackOptions,
    ).toContainEqual(expect.objectContaining({ id: materialized.feedbackId }));
    expect(
      (await dashboard.applicationRoadmapItem(applicationId, item.id))
        ?.acceptanceTarget?.id,
    ).toBe(goal.id);
    const detail = await dashboard.applicationRoadmapItem(
      applicationId,
      item.id,
    );
    expect(detail?.supportLineage).toMatchObject({
      status: "available",
      materializationId: materialized.id,
      feedbackId: materialized.feedbackId,
      clusterId: materialized.clusterId,
      recordedClusterVersion: materialized.clusterVersion,
      currentClusterVersion: materialized.clusterVersion + 1,
      signalIds: [expect.any(String)],
      sourceEvidenceIds: [sourceId],
    });
    const uppercaseApplicationId = applicationId.toUpperCase();
    expect(uppercaseApplicationId).not.toBe(applicationId);
    const uppercaseDetail = await dashboard.applicationRoadmapItem(
      uppercaseApplicationId,
      item.id,
    );
    expect(uppercaseDetail).toMatchObject({
      applicationId,
      supportLineage: detail?.supportLineage,
    });
    expect(
      await readLineage(
        applicationId,
        input.feedbackProposal,
        item.originEvidenceId,
      ),
    ).toMatchObject({ status: "available", sourceEvidenceIds: [sourceId] });
    expect(
      await readLineage(
        applicationId,
        {
          ...input.feedbackProposal,
          feedbackId: randomUUID(),
        },
        randomUUID(),
      ),
    ).toBeNull();
    expect(
      await readLineage(
        otherApplicationId,
        input.feedbackProposal,
        item.originEvidenceId,
      ),
    ).toBeNull();
    expect(
      await readLineage(applicationId, undefined, item.originEvidenceId),
    ).toBeNull();
    const ambiguousReceiptId = randomUUID();
    const ambiguousRequestId = randomUUID();
    await sql`
      INSERT INTO support_product_materializations (
        application_id, id, cluster_id, cluster_version, cluster_sha256,
        request_id, request_sha256, feedback_id, evidence_id, category
      ) VALUES (
        ${applicationId}, ${ambiguousReceiptId}, ${materialized.clusterId},
        ${materialized.clusterVersion + 1}, ${materialized.clusterSha256},
        ${ambiguousRequestId}, ${"c".repeat(64)}, ${materialized.feedbackId},
        ${materialized.evidenceId}, ${materialized.category}
      )
    `;
    const sameFeedbackReceipts = await sql<
      Array<{
        row_count: number;
        distinct_materializations: number;
        distinct_requests: number;
      }>
    >`
      SELECT count(*)::int AS row_count,
             count(DISTINCT id)::int AS distinct_materializations,
             count(DISTINCT request_id)::int AS distinct_requests
        FROM support_product_materializations
       WHERE application_id = ${applicationId}
         AND feedback_id = ${materialized.feedbackId}
    `;
    expect(sameFeedbackReceipts[0]).toEqual({
      row_count: 2,
      distinct_materializations: 2,
      distinct_requests: 2,
    });
    expect(
      await readLineage(
        applicationId,
        input.feedbackProposal,
        item.originEvidenceId,
      ),
    ).toEqual({
      status: "unavailable",
      materializationId: null,
      feedbackId: materialized.feedbackId,
      clusterId: null,
      recordedClusterVersion: null,
      currentClusterVersion: null,
      reason: "ambiguous_receipt",
      signalIds: [],
      sourceEvidenceIds: [],
    });
    await sql`DELETE FROM support_product_materializations
      WHERE application_id = ${applicationId} AND id = ${ambiguousReceiptId}`;
    const event = await sql<
      Array<{
        request_id: string;
        request_sha256: string;
        kind: string;
        status: string;
        actor_id: string;
      }>
    >`
      SELECT request_id::text, request_sha256, kind, status, actor_id
        FROM support_product_signal_cluster_events
       WHERE application_id = ${applicationId} AND cluster_id = ${materialized.clusterId}
         AND sequence = ${materialized.clusterVersion + 1}
    `;
    const originalEvent = event[0];
    expect(originalEvent).toBeTruthy();
    await sql`UPDATE support_product_signal_cluster_events
      SET request_sha256 = ${"f".repeat(64)}
      WHERE application_id = ${applicationId} AND cluster_id = ${materialized.clusterId}
        AND sequence = ${materialized.clusterVersion + 1}`;
    expect(
      (await dashboard.applicationRoadmapItem(applicationId, item.id))
        ?.supportLineage,
    ).toMatchObject({
      status: "unavailable",
      reason: "cluster_changed",
      signalIds: [],
      sourceEvidenceIds: [],
    });
    await sql`UPDATE support_product_signal_cluster_events SET request_sha256 = ${originalEvent!.request_sha256}
      WHERE application_id = ${applicationId} AND cluster_id = ${materialized.clusterId}
        AND sequence = ${materialized.clusterVersion + 1}`;
    await sql`UPDATE support_product_signal_clusters SET canonical_sha256 = ${"f".repeat(64)}
      WHERE application_id = ${applicationId} AND id = ${materialized.clusterId}`;
    expect(
      (await dashboard.applicationRoadmapItem(applicationId, item.id))
        ?.supportLineage,
    ).toMatchObject({
      status: "unavailable",
      reason: "cluster_changed",
      signalIds: [],
      sourceEvidenceIds: [],
    });
    await sql`UPDATE support_product_signal_clusters SET canonical_sha256 = ${materialized.clusterSha256}
      WHERE application_id = ${applicationId} AND id = ${materialized.clusterId}`;
    await sql`DELETE FROM support_product_signal_cluster_events
      WHERE application_id = ${applicationId} AND cluster_id = ${materialized.clusterId}
        AND sequence = ${materialized.clusterVersion + 1}`;
    expect(
      (await dashboard.applicationRoadmapItem(applicationId, item.id))
        ?.supportLineage,
    ).toMatchObject({
      status: "unavailable",
      reason: "cluster_changed",
      signalIds: [],
      sourceEvidenceIds: [],
    });
    await sql`INSERT INTO support_product_signal_cluster_events (
      application_id, cluster_id, sequence, request_id, request_sha256, kind, status, actor_id
    ) VALUES (
      ${applicationId}, ${materialized.clusterId}, ${materialized.clusterVersion + 1},
      ${originalEvent!.request_id}, ${originalEvent!.request_sha256}, ${originalEvent!.kind},
      ${originalEvent!.status}, ${originalEvent!.actor_id}
    )`;
    const currentCluster = await sql<Array<{ version: number }>>`
      SELECT version FROM support_product_signal_clusters
       WHERE application_id = ${applicationId} AND id = ${materialized.clusterId}
    `;
    const liveVersion = currentCluster[0]!.version;
    await sql`UPDATE support_product_signal_clusters SET version = version + 1
      WHERE application_id = ${applicationId} AND id = ${materialized.clusterId}`;
    expect(
      (await dashboard.applicationRoadmapItem(applicationId, item.id))
        ?.supportLineage,
    ).toMatchObject({
      status: "unavailable",
      reason: "cluster_changed",
      signalIds: [],
      sourceEvidenceIds: [],
    });
    await sql`UPDATE support_product_signal_clusters SET version = ${liveVersion}
      WHERE application_id = ${applicationId} AND id = ${materialized.clusterId}`;
    await sql`UPDATE product_feedback_submissions SET version = version + 1
      WHERE application_id = ${applicationId} AND id = ${materialized.feedbackId}`;
    expect(
      (await dashboard.applicationRoadmapItem(applicationId, item.id))
        ?.supportLineage,
    ).toMatchObject({
      status: "unavailable",
      reason: "feedback_mismatch",
      signalIds: [],
      sourceEvidenceIds: [],
    });
    await sql`UPDATE product_feedback_submissions SET version = ${input.feedbackProposal.feedbackVersion}
      WHERE application_id = ${applicationId} AND id = ${materialized.feedbackId}`;
    await sql`UPDATE customer_voice_items voice SET current_evidence_id = ${sourceId}
      FROM product_feedback_submissions feedback
      WHERE feedback.application_id = voice.application_id
        AND feedback.provider = voice.provider AND feedback.stream = voice.stream
        AND feedback.external_key_sha256 = voice.external_key_sha256
        AND feedback.application_id = ${applicationId} AND feedback.id = ${materialized.feedbackId}`;
    expect(
      (await dashboard.applicationRoadmapItem(applicationId, item.id))
        ?.supportLineage,
    ).toMatchObject({
      status: "unavailable",
      reason: "feedback_mismatch",
      signalIds: [],
      sourceEvidenceIds: [],
    });
    await sql`UPDATE customer_voice_items voice SET current_evidence_id = ${materialized.evidenceId}
      FROM product_feedback_submissions feedback
      WHERE feedback.application_id = voice.application_id
        AND feedback.provider = voice.provider AND feedback.stream = voice.stream
        AND feedback.external_key_sha256 = voice.external_key_sha256
        AND feedback.application_id = ${applicationId} AND feedback.id = ${materialized.feedbackId}`;
    await sql`UPDATE product_feedback_submissions SET status = 'resolved'
      WHERE application_id = ${applicationId} AND id = ${materialized.feedbackId}`;
    expect(
      (await dashboard.applicationRoadmapItem(applicationId, item.id))
        ?.supportLineage,
    ).toMatchObject({
      status: "unavailable",
      reason: "feedback_mismatch",
      signalIds: [],
      sourceEvidenceIds: [],
    });
    await sql`UPDATE product_feedback_submissions SET status = 'new'
      WHERE application_id = ${applicationId} AND id = ${materialized.feedbackId}`;
    const membership = await sql<Array<{ signal_id: string }>>`
      SELECT signal_id::text FROM support_product_signal_cluster_members
       WHERE application_id = ${applicationId} AND cluster_id = ${materialized.clusterId}
       ORDER BY signal_id LIMIT 1
    `;
    expect(membership[0]?.signal_id).toBeTruthy();
    await sql`UPDATE support_product_signal_cluster_members SET membership_state = 'rejected'
      WHERE application_id = ${applicationId} AND cluster_id = ${materialized.clusterId}
        AND signal_id = ${membership[0]!.signal_id}`;
    expect(
      (await dashboard.applicationRoadmapItem(applicationId, item.id))
        ?.supportLineage,
    ).toMatchObject({
      status: "unavailable",
      reason: "member_invalid",
      signalIds: [],
      sourceEvidenceIds: [],
    });
    await sql`UPDATE support_product_signal_cluster_members SET membership_state = 'validated'
      WHERE application_id = ${applicationId} AND cluster_id = ${materialized.clusterId}
        AND signal_id = ${membership[0]!.signal_id}`;
    await sql`UPDATE support_product_signals SET status = 'rejected'
      WHERE application_id = ${applicationId} AND id = ${membership[0]!.signal_id}`;
    expect(
      (await dashboard.applicationRoadmapItem(applicationId, item.id))
        ?.supportLineage,
    ).toMatchObject({
      status: "unavailable",
      reason: "member_invalid",
      signalIds: [],
      sourceEvidenceIds: [],
    });
    await sql`UPDATE support_product_signals SET status = 'validated'
      WHERE application_id = ${applicationId} AND id = ${membership[0]!.signal_id}`;
    await sql`DELETE FROM support_product_signal_cluster_members
      WHERE application_id = ${applicationId} AND cluster_id = ${materialized.clusterId}
        AND signal_id = ${membership[0]!.signal_id}`;
    expect(
      (await dashboard.applicationRoadmapItem(applicationId, item.id))
        ?.supportLineage,
    ).toMatchObject({
      status: "unavailable",
      reason: "member_invalid",
      signalIds: [],
      sourceEvidenceIds: [],
    });
    await sql`INSERT INTO support_product_signal_cluster_members (
      application_id, cluster_id, signal_id, membership_state
    ) VALUES (
      ${applicationId}, ${materialized.clusterId}, ${membership[0]!.signal_id}, 'validated'
    )`;

    const baselineMembers = await sql<Array<{ signal_id: string }>>`
      SELECT signal_id::text FROM support_product_signal_cluster_members
       WHERE application_id = ${applicationId} AND cluster_id = ${materialized.clusterId}
    `;
    expect(baselineMembers).toHaveLength(1);
    const extraSignalIds = Array.from({ length: 25 }, () => randomUUID());
    const extraRequestIds = Array.from({ length: 25 }, () => randomUUID());
    await sql`
      INSERT INTO support_product_signals (
        application_id, id, request_id, request_sha256, signal_kind, statement,
        confidence, extractor_kind, extractor_id, extractor_revision, locale,
        app_version, occurred_start, occurred_end, release_id, status,
        canonical_sha256, created_by
      )
      SELECT ${applicationId}, signal_ids.id, request_ids.id, ${"a".repeat(64)},
             'bug', 'Validated test member for lineage bounds', 0.5, 'human',
             'operator-1', '1', NULL, NULL, now(), now(), NULL, 'validated',
             ${"b".repeat(64)}, 'operator-1'
        FROM unnest(${extraSignalIds}::uuid[]) WITH ORDINALITY AS signal_ids(id, position)
        JOIN unnest(${extraRequestIds}::uuid[]) WITH ORDINALITY AS request_ids(id, position)
          USING (position)
    `;
    await sql`
      INSERT INTO support_product_signal_cluster_members (
        application_id, cluster_id, signal_id, membership_state
      )
      SELECT ${applicationId}, ${materialized.clusterId}, ids.id, 'validated'
        FROM unnest(${extraSignalIds.slice(0, 24)}::uuid[]) AS ids(id)
    `;
    const memberLimit = await dashboard.applicationRoadmapItem(
      applicationId,
      item.id,
    );
    expect(memberLimit?.supportLineage).toMatchObject({ status: "available" });
    expect(
      memberLimit?.supportLineage?.status === "available" &&
        memberLimit.supportLineage.signalIds,
    ).toHaveLength(25);
    await sql`
      INSERT INTO support_product_signal_cluster_members (
        application_id, cluster_id, signal_id, membership_state
      ) VALUES (
        ${applicationId}, ${materialized.clusterId}, ${extraSignalIds[24]}, 'validated'
      )
    `;
    expect(
      (await dashboard.applicationRoadmapItem(applicationId, item.id))
        ?.supportLineage,
    ).toMatchObject({
      status: "unavailable",
      reason: "member_limit_exceeded",
      signalIds: [],
      sourceEvidenceIds: [],
    });
    await sql`UPDATE support_product_signal_cluster_members
      SET membership_state = 'rejected'
      WHERE application_id = ${applicationId} AND cluster_id = ${materialized.clusterId}
        AND signal_id = ${extraSignalIds[0]}`;
    expect(
      (await dashboard.applicationRoadmapItem(applicationId, item.id))
        ?.supportLineage,
    ).toMatchObject({
      status: "unavailable",
      reason: "member_limit_exceeded",
      signalIds: [],
      sourceEvidenceIds: [],
    });
    await sql`UPDATE support_product_signal_cluster_members
      SET membership_state = 'validated'
      WHERE application_id = ${applicationId} AND cluster_id = ${materialized.clusterId}
        AND signal_id = ${extraSignalIds[0]}`;
    await sql`DELETE FROM support_product_signal_cluster_members
      WHERE application_id = ${applicationId} AND cluster_id = ${materialized.clusterId}
        AND signal_id = ANY(${extraSignalIds}::uuid[])`;
    await sql`DELETE FROM support_product_signals
      WHERE application_id = ${applicationId} AND id = ANY(${extraSignalIds}::uuid[])`;

    await sql`DELETE FROM support_product_signal_cluster_evidence
      WHERE application_id = ${applicationId} AND cluster_id = ${materialized.clusterId}
        AND evidence_id = ${sourceId}`;
    expect(
      (await dashboard.applicationRoadmapItem(applicationId, item.id))
        ?.supportLineage,
    ).toMatchObject({
      status: "unavailable",
      reason: "source_unavailable",
      signalIds: [],
      sourceEvidenceIds: [],
    });
    await sql`INSERT INTO support_product_signal_cluster_evidence (application_id, cluster_id, evidence_id)
      VALUES (${applicationId}, ${materialized.clusterId}, ${sourceId})`;
    await sql`UPDATE evidence_records SET expires_at = now() - interval '1 minute'
      WHERE application_id = ${applicationId} AND id = ${sourceId}`;
    expect(
      (await dashboard.applicationRoadmapItem(applicationId, item.id))
        ?.supportLineage,
    ).toMatchObject({
      status: "unavailable",
      reason: "source_unavailable",
      signalIds: [],
      sourceEvidenceIds: [],
    });
    await sql`UPDATE evidence_records SET expires_at = NULL
      WHERE application_id = ${applicationId} AND id = ${sourceId}`;

    const overflowIds = Array.from({ length: 500 }, () => randomUUID());
    await sql`INSERT INTO evidence_records (
      application_id, id, company_id, source, observed_at, content, content_sha256,
      confidence, sensitivity, trace_id, created_by_kind, created_by_id
    ) SELECT ${applicationId}, source.id, ${companyId}, 'support-lineage-fixture', now(),
             '{}'::jsonb, ${"a".repeat(64)}, 1, 'internal', ${randomUUID()}, 'service', 'fixture'
        FROM unnest(${overflowIds.slice(0, 499)}::uuid[]) AS source(id)`;
    await sql`INSERT INTO support_product_signal_cluster_evidence (
      application_id, cluster_id, evidence_id
    ) SELECT ${applicationId}, ${materialized.clusterId}, source.id
        FROM unnest(${overflowIds.slice(0, 499)}::uuid[]) AS source(id)`;
    const atLimit = await dashboard.applicationRoadmapItem(
      applicationId,
      item.id,
    );
    expect(atLimit?.supportLineage).toMatchObject({ status: "available" });
    expect(
      atLimit?.supportLineage?.status === "available" &&
        atLimit.supportLineage.sourceEvidenceIds,
    ).toHaveLength(500);
    await sql`INSERT INTO evidence_records (
      application_id, id, company_id, source, observed_at, content, content_sha256,
      confidence, sensitivity, trace_id, created_by_kind, created_by_id
    ) VALUES (${applicationId}, ${overflowIds[499]}, ${companyId}, 'support-lineage-fixture', now(),
      '{}'::jsonb, ${"b".repeat(64)}, 1, 'internal', ${randomUUID()}, 'service', 'fixture')`;
    await sql`INSERT INTO support_product_signal_cluster_evidence (
      application_id, cluster_id, evidence_id
    ) VALUES (${applicationId}, ${materialized.clusterId}, ${overflowIds[499]})`;
    expect(
      (await dashboard.applicationRoadmapItem(applicationId, item.id))
        ?.supportLineage,
    ).toMatchObject({
      status: "unavailable",
      reason: "source_limit_exceeded",
      signalIds: [],
      sourceEvidenceIds: [],
    });
    await sql`DELETE FROM support_product_signal_cluster_evidence
      WHERE application_id = ${applicationId} AND cluster_id = ${materialized.clusterId}
        AND evidence_id = ANY(${overflowIds}::uuid[])`;
    await sql`DELETE FROM evidence_records WHERE application_id = ${applicationId}
      AND id = ANY(${overflowIds}::uuid[])`;
    await sql`INSERT INTO customer_voice_privacy_requests (
      request_id, company_id, application_id, provider, stream, external_key_sha256,
      target_evidence_id, tombstone_evidence_id, action, reason, requested_by, requested_at
    ) SELECT ${randomUUID()}, ${companyId}, ${applicationId}, voice.provider, voice.stream,
             voice.external_key_sha256, voice.current_evidence_id, ${sourceId}, 'redact',
             'Fixture privacy invalidation', 'operator-1', now()
        FROM customer_voice_items voice
       WHERE voice.application_id = ${applicationId}
         AND voice.current_evidence_id = ${materialized.evidenceId}`;
    expect(
      (await dashboard.applicationRoadmapItem(applicationId, item.id))
        ?.supportLineage,
    ).toMatchObject({
      status: "unavailable",
      reason: "source_unavailable",
      signalIds: [],
      sourceEvidenceIds: [],
    });
    await sql`UPDATE evidence_records SET expires_at = '2026-09-02T00:00:00.000Z' WHERE application_id = ${applicationId} AND id = ${sourceId}`;
    const decision = {
      requestId: randomUUID(),
      action: "commit",
      citedEvidenceId: materialized.evidenceId,
      supersedesDecisionId: proposed.id,
      rationale: "Operator reviews the pinned proposal",
    };
    const refused = await request(app)
      .post(`${endpoint}/${item.id}/decisions`)
      .set({ origin, authorization: "Bearer fixture-session" })
      .send(decision);
    expect(refused.status).toBe(201);
    expect(refused.body.decision).toMatchObject({
      verdict: "refused",
      reasonCodes: ["roadmap_evidence_unavailable"],
    });
    const rejected = await request(app)
      .post(`${endpoint}/${item.id}/decisions`)
      .set({ origin, authorization: "Bearer fixture-session" })
      .send({ ...decision, requestId: randomUUID(), action: "reject" });
    expect(rejected.body.decision).toMatchObject({
      verdict: "accepted",
      action: "reject",
    });
    expect((await relay()).body.result).toMatchObject({
      replayed: true,
      item: { id: item.id },
    });
    const current = await dashboard.applicationRoadmap(applicationId);
    expect(current?.feedbackOptions).not.toContainEqual(
      expect.objectContaining({ id: materialized.feedbackId }),
    );
    expect(
      current?.items.find((row) => row.item.id === item.id)?.activeDecision
        ?.action,
    ).toBe("reject");
    const effects = await sql<
      Array<{ count: string }>
    >`SELECT count(*)::text AS count FROM external_actions WHERE application_id = ${applicationId}`;
    expect(effects[0]?.count).toBe("0");
  });

  it("hides a derived statement after its source evidence expires", async () => {
    const evidenceId = await recordSupportEvidence(applicationId, connectionId);
    const signal = await service.proposeSignal(
      applicationId,
      proposeInput(evidenceId),
      "operator-1",
    );
    await sql`
      UPDATE evidence_records SET expires_at = '2026-09-02T00:00:00.000Z'
       WHERE application_id = ${applicationId} AND id = ${evidenceId}
    `;
    const recalled = await service.getSignal(applicationId, signal.id);
    expect(recalled.recallBlocked).toBe(true);
    expect(recalled.statement).toBeNull();
    expect(recalled.sourceEvidenceIds).toEqual([]);
  });

  it("projects availability without source content and installs the feedback lookup index", async () => {
    const evidenceId = await recordSupportEvidence(applicationId, connectionId);
    const full = await hydrateSupportSources(sql, [evidenceId]);
    const metadata = await hydrateSupportSources(sql, [evidenceId], {
      metadataOnly: true,
    });
    expect(full[0]?.content).toMatchObject({ kind: "support_event" });
    expect(metadata).toEqual(
      full.map((source) => ({ ...source, content: null })),
    );
    const indexes = await sql<
      Array<{ indexdef: string }>
    >`SELECT indexdef FROM pg_indexes
      WHERE schemaname = ${schema} AND tablename = 'support_product_materializations'
        AND indexname = 'support_product_materializations_feedback_lookup'`;
    expect(indexes).toHaveLength(1);
    expect(indexes[0]?.indexdef).toContain("(application_id, feedback_id)");
  });

  async function materializeSource(evidenceId: string) {
    const proposed = await service.proposeSignal(
      applicationId,
      proposeInput(evidenceId),
      "operator-1",
    );
    const signal = await service.dispositionSignal(
      applicationId,
      proposed.id,
      {
        requestId: randomUUID(),
        expectedVersion: proposed.version,
        status: "validated",
        reason: "Confirmed source summary",
      },
      "operator-1",
    );
    const cluster = await service.proposeCluster(
      applicationId,
      {
        requestId: randomUUID(),
        signalKind: "bug",
        title: "Export failure",
        summary: "Calendar export fails after the latest update",
        memberSignalIds: [signal.id],
        extractor: { kind: "human", id: "operator-1", revision: "1" },
      },
      "operator-1",
    );
    const validated = await service.dispositionCluster(
      applicationId,
      cluster.id,
      {
        requestId: randomUUID(),
        expectedVersion: cluster.version,
        status: "validated",
        reason: "Confirmed the explicit group",
      },
      "operator-1",
    );
    const input = {
      requestId: randomUUID(),
      expectedVersion: validated.version,
    };
    const materialized = await service.materializeCluster(
      applicationId,
      cluster.id,
      input,
      "operator-1",
    );
    return { cluster, input, materialized, signal };
  }

  it("withholds materialized feedback when its original source expires without rewriting history", async () => {
    const evidenceId = await recordSupportEvidence(applicationId, connectionId);
    const { cluster, input, materialized } =
      await materializeSource(evidenceId);
    const feedback = new PostgresProductFeedbackStore(sql);
    const before = (await feedback.list(applicationId)).find(
      (item) => item.id === materialized.feedbackId,
    );
    expect(before?.text).toBe("Calendar export fails after the latest update");
    await sql`UPDATE evidence_records SET expires_at = '2026-09-02T00:00:00Z'
      WHERE application_id = ${applicationId} AND id = ${evidenceId}`;
    expect(
      (await service.getCluster(applicationId, cluster.id)).recallBlocked,
    ).toBe(true);
    const after = (await feedback.list(applicationId)).find(
      (item) => item.id === materialized.feedbackId,
    );
    expect(after?.text).toBeNull();
    expect(after?.id).toBe(before?.id);
    expect(after?.currentEvidenceId).toBe(before?.currentEvidenceId);
    expect(await feedback.list(otherApplicationId)).not.toContainEqual(
      expect.objectContaining({ id: materialized.feedbackId }),
    );
    await expect(
      service.materializeCluster(
        applicationId,
        cluster.id,
        input,
        "operator-1",
      ),
    ).resolves.toEqual(materialized);
    const evidence = await sql<
      Array<{ content: { text: string } }>
    >`SELECT content FROM evidence_records
      WHERE application_id = ${applicationId} AND id = ${materialized.evidenceId}`;
    expect(evidence[0]?.content.text).toBe(before?.text);
    const triaged = await feedback.triage(
      applicationId,
      materialized.feedbackId,
      {
        requestId: randomUUID(),
        expectedVersion: before!.version,
        status: "dismissed",
        priority: "normal",
        reason: "Source expired",
      },
      "operator-1",
    );
    expect(triaged.text).toBeNull();
  });

  it.each(["delete", "redact", "correct"] as const)(
    "withholds materialized feedback after a customer-voice source %s",
    async (action) => {
      const voice = new PostgresCustomerVoiceStore(sql);
      const evidenceId = randomUUID();
      const externalKeySha256 = createHash("sha256")
        .update(evidenceId)
        .digest("hex");
      const content = {
        kind: "customer_voice",
        schemaVersion: "1.0.0",
        sourceKind: "support_summary",
        provider: "chatwoot",
        externalKeySha256,
        lifecycle: "active",
        rating: null,
        locale: null,
        text: "Calendar export fails after the latest update",
        redactions: {},
        untrusted: true,
      };
      const evidence = parseCompanyDefinition<Evidence>("Evidence", {
        id: evidenceId,
        type: "evidence",
        schemaVersion: "1.0.0",
        companyId,
        applicationId,
        createdAt: "2026-09-01T12:00:00.000Z",
        createdBy: { kind: "service", id: "test" },
        traceId: randomUUID(),
        causationId: null,
        correlationId: null,
        provenance: [],
        source: "customer_voice:chatwoot:support_summary",
        observedAt: "2026-09-01T12:00:00.000Z",
        content,
        contentSha256: canonicalSha256(content),
        confidence: 1,
        sensitivity: "internal",
        artifactId: null,
        expiresAt: null,
      });
      const item = {
        companyId,
        applicationId,
        provider: "chatwoot",
        stream: "support_summary",
        connectionId,
        externalKeySha256,
        evidence,
        lifecycle: "active" as const,
        sourceUpdatedAt: evidence.observedAt,
        seenAt: evidence.observedAt,
      };
      await voice.recordItem(item);
      const { signal, cluster, materialized } =
        await materializeSource(evidenceId);
      // The same upstream identity can be collected in another stream. A
      // withdrawal there must not hide this still-current, active source.
      const otherEvidenceId = randomUUID();
      const otherContent = {
        ...content,
        sourceKind: "feedback",
        text: "Unrelated feedback",
      };
      await voice.recordItem({
        ...item,
        stream: "other-feedback-stream",
        evidence: {
          ...evidence,
          id: otherEvidenceId,
          content: otherContent,
          source: "customer_voice:chatwoot:feedback",
          contentSha256: canonicalSha256(otherContent),
        },
      });
      await voice.requestPrivacyAction({
        companyId,
        applicationId,
        requestedBy: "operator-1",
        request: {
          requestId: randomUUID(),
          evidenceId: otherEvidenceId,
          action: "delete",
          reason: "Other stream withdrawal",
        },
      });
      expect(
        (await service.getSignal(applicationId, signal.id)).recallBlocked,
      ).toBe(false);
      const feedback = new PostgresProductFeedbackStore(sql);
      expect(
        (await feedback.list(applicationId)).find(
          (row) => row.id === materialized.feedbackId,
        )?.text,
      ).not.toBeNull();
      if (action === "correct") {
        const correctedContent = {
          ...content,
          text: "The export works; the calendar label is confusing",
        };
        await voice.recordItem({
          ...item,
          evidence: {
            ...evidence,
            id: randomUUID(),
            content: correctedContent,
            contentSha256: canonicalSha256(correctedContent),
          },
          sourceUpdatedAt: "2026-09-02T12:00:00.000Z",
          seenAt: "2026-09-02T12:00:00.000Z",
        });
      } else {
        await voice.requestPrivacyAction({
          companyId,
          applicationId,
          requestedBy: "operator-1",
          request: {
            requestId: randomUUID(),
            evidenceId,
            action,
            reason: "Owner requested withdrawal",
          },
        });
      }
      expect(
        (await service.getSignal(applicationId, signal.id)).statement,
      ).toBeNull();
      expect(
        (await service.getCluster(applicationId, cluster.id)).summary,
      ).toBeNull();
      expect(
        (await feedback.list(applicationId)).find(
          (row) => row.id === materialized.feedbackId,
        )?.text,
      ).toBeNull();
      const original = await sql<
        Array<{ content: { text: string } }>
      >`SELECT content FROM evidence_records
      WHERE application_id = ${applicationId} AND id = ${evidenceId}`;
      expect(original[0]?.content.text).toBe(content.text);
    },
  );

  it("does not map language signals onto bug reports", async () => {
    const evidenceId = await recordSupportEvidence(
      applicationId,
      connectionId,
      "Customers describe the export label as confusing",
    );
    const signal = await service.proposeSignal(
      applicationId,
      {
        ...proposeInput(evidenceId),
        signalKind: "language",
        statement: "Customers describe the export label as confusing",
      },
      "operator-1",
    );
    const validated = await service.dispositionSignal(
      applicationId,
      signal.id,
      {
        requestId: randomUUID(),
        expectedVersion: 1,
        status: "validated",
        reason: "Wording issue confirmed",
      },
      "operator-1",
    );
    const cluster = await service.proposeCluster(
      applicationId,
      {
        requestId: randomUUID(),
        signalKind: "language",
        title: "Export wording",
        summary: "Customers describe the export label as confusing",
        memberSignalIds: [validated.id],
        extractor: { kind: "human", id: "operator-1", revision: "1" },
      },
      "operator-1",
    );
    const validatedCluster = await service.dispositionCluster(
      applicationId,
      cluster.id,
      {
        requestId: randomUUID(),
        expectedVersion: 1,
        status: "validated",
        reason: "Grouped explicitly",
      },
      "operator-1",
    );
    await expect(
      service.materializeCluster(
        applicationId,
        validatedCluster.id,
        { requestId: randomUUID(), expectedVersion: validatedCluster.version },
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "mapping_required" });
  });

  it("rejects an unsupported evidence kind", async () => {
    const evidenceId = randomUUID();
    const content = {
      kind: "market_claim",
      schemaVersion: "1.0.0",
      text: "not support evidence",
    };
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: "2026-09-01T12:00:00.000Z",
      createdBy: { kind: "service", id: "test" },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [],
      source: "market_claim:test",
      observedAt: "2026-09-01T12:00:00.000Z",
      content,
      contentSha256: createHash("sha256")
        .update(JSON.stringify(content))
        .digest("hex"),
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });
    await sql`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content, content_sha256,
        confidence, sensitivity, provenance, trace_id, created_by_kind, created_by_id, created_at
      ) VALUES (
        ${applicationId}, ${evidence.id}, ${companyId}, ${evidence.source},
        ${evidence.observedAt}, ${sql.json(evidence.content)}, ${evidence.contentSha256},
        ${evidence.confidence}, ${evidence.sensitivity}, ${sql.json(evidence.provenance)},
        ${evidence.traceId}, ${evidence.createdBy.kind}, ${evidence.createdBy.id},
        ${evidence.createdAt}
      )
    `;
    await expect(
      service.proposeSignal(
        applicationId,
        proposeInput(evidenceId),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "unsupported_evidence" });
  });

  it("materializes a feature cluster once and refuses a rejected or stale cluster", async () => {
    const { signal } = await validatedSignal(
      "feature_request",
      "Customers ask for a weekly calendar export",
    );
    const cluster = await service.proposeCluster(
      applicationId,
      {
        requestId: randomUUID(),
        signalKind: "feature_request",
        title: "Weekly export",
        summary: "Customers ask for a weekly calendar export",
        memberSignalIds: [signal.id],
        extractor: { kind: "human", id: "operator-1", revision: "1" },
      },
      "operator-1",
    );
    const validatedCluster = await service.dispositionCluster(
      applicationId,
      cluster.id,
      {
        requestId: randomUUID(),
        expectedVersion: 1,
        status: "validated",
        reason: "Operator accepted the explicit group",
      },
      "operator-1",
    );
    await expect(
      service.dispositionCluster(
        applicationId,
        cluster.id,
        {
          requestId: randomUUID(),
          expectedVersion: 1,
          status: "rejected",
          reason: "Stale validation attempt",
        },
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(SupportProductSignalConflictError);
    const materialized = await service.materializeCluster(
      applicationId,
      validatedCluster.id,
      { requestId: randomUUID(), expectedVersion: validatedCluster.version },
      "operator-1",
    );
    const feedback = await sql<Array<{ category: string; priority: string }>>`
      SELECT category, priority FROM product_feedback_submissions
       WHERE application_id = ${applicationId} AND id = ${materialized.feedbackId}
    `;
    expect(feedback[0]).toEqual({
      category: "feature_request",
      priority: "normal",
    });
    const rejected = await service.proposeCluster(
      applicationId,
      {
        requestId: randomUUID(),
        signalKind: "bug",
        title: "Rejected group",
        summary: "This group is not accepted",
        memberSignalIds: [(await validatedSignal()).signal.id],
        extractor: { kind: "human", id: "operator-1", revision: "1" },
      },
      "operator-1",
    );
    const rejectedCluster = await service.dispositionCluster(
      applicationId,
      rejected.id,
      {
        requestId: randomUUID(),
        expectedVersion: 1,
        status: "rejected",
        reason: "Not a product issue",
      },
      "operator-1",
    );
    await expect(
      service.materializeCluster(
        applicationId,
        rejectedCluster.id,
        { requestId: randomUUID(), expectedVersion: rejectedCluster.version },
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "cluster_not_validated" });
  });

  it("keeps an unlinked release regression proposed and rejects mixed or duplicate clusters", async () => {
    const regression = await validatedSignal(
      "release_regression",
      "Export fails on the build that just shipped",
    );
    await expect(
      service.dispositionSignal(
        applicationId,
        regression.signal.id,
        {
          requestId: randomUUID(),
          expectedVersion: 1,
          status: "validated",
          reason: "No release is linked",
        },
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "release_unlinked" });
    const bug = await validatedSignal();
    const feature = await validatedSignal(
      "feature_request",
      "Customers ask for a monthly export",
    );
    await expect(
      service.proposeCluster(
        applicationId,
        {
          requestId: randomUUID(),
          signalKind: "bug",
          title: "Mixed group",
          summary: "Kinds do not match",
          memberSignalIds: [bug.signal.id, feature.signal.id],
          extractor: { kind: "human", id: "operator-1", revision: "1" },
        },
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "mixed_signal_kind" });
    await service.proposeCluster(
      applicationId,
      {
        requestId: randomUUID(),
        signalKind: "bug",
        title: "First group",
        summary: "Calendar export fails after the latest update",
        memberSignalIds: [bug.signal.id],
        extractor: { kind: "human", id: "operator-1", revision: "1" },
      },
      "operator-1",
    );
    await expect(
      service.proposeCluster(
        applicationId,
        {
          requestId: randomUUID(),
          signalKind: "bug",
          title: "Second group",
          summary: "The same signal cannot join twice",
          memberSignalIds: [bug.signal.id],
          extractor: { kind: "human", id: "operator-1", revision: "1" },
        },
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(SupportProductSignalConflictError);
  });

  it("refuses attachment payloads and invalidated sources", async () => {
    const evidenceId = await recordSupportEvidence(applicationId, connectionId);
    await sql`
      UPDATE evidence_records
         SET content = content || ${sql.json({ attachmentUrl: "https://files.example/raw" })}
       WHERE application_id = ${applicationId} AND id = ${evidenceId}
    `;
    await expect(
      service.proposeSignal(
        applicationId,
        proposeInput(evidenceId),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "attachment_content" });
    const { evidenceId: liveId, signal } = await validatedSignal();
    const cluster = await service.proposeCluster(
      applicationId,
      {
        requestId: randomUUID(),
        signalKind: "bug",
        title: "Soon invalidated",
        summary: "Calendar export fails after the latest update",
        memberSignalIds: [signal.id],
        extractor: { kind: "human", id: "operator-1", revision: "1" },
      },
      "operator-1",
    );
    await sql`
      UPDATE evidence_records
         SET content = content || ${sql.json({ lifecycle: "deleted" })}
       WHERE application_id = ${applicationId} AND id = ${liveId}
    `;
    await expect(
      service.dispositionCluster(
        applicationId,
        cluster.id,
        {
          requestId: randomUUID(),
          expectedVersion: 1,
          status: "validated",
          reason: "Source was removed",
        },
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "invalidated_evidence" });
    const recalled = await service.getSignal(applicationId, signal.id);
    expect(recalled.recallBlocked).toBe(true);
    expect(recalled.statement).toBeNull();
  });
}
