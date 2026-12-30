import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import postgres from "postgres";
import { PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  normalizeChatwootWebhookEvent,
  parseChatwootWebhook,
} from "@lantern/adapters";
import { companySchemaDocument, CompanySchemaId } from "@lantern/company-model";
import {
  chatwootWebhookReadScope,
  chatwootWebhookSignatureScheme,
  chatwootWebhookSigningCapability,
  supportProductSignalExtractLabelsCapability,
} from "@lantern/contracts";
import {
  PostgresCapabilityAutonomyStore,
  PostgresApplicationStore,
  PostgresAuditStore,
  PostgresPlatformEmergencyStopStore,
  PostgresRunStore,
  PostgresSupportEventStore,
  PostgresSupportProductSignalStore,
} from "@lantern/db";
import { createAuditRecorder, createLogger } from "@lantern/observability";
import {
  AgentRunCoordinator,
  AgentWorkerRuntime,
  PgBossAgentTransport,
  registerSupportLabelExtractionCapability,
  schemaHash,
} from "@lantern/agent-runtime";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { createApp } from "../../server/src/app.js";
import { createLanternCommandHandler } from "../../../apps/cms/src/lantern-command-relay.js";

const databaseUrl = databaseUrlForTests();
if (!databaseUrl) {
  describe.skip("queued support label extraction PostgreSQL", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const suffix = randomBytes(5).toString("hex");
  const schema = `support_labels_${suffix}`;
  const queueSchema = `support_labels_boss_${suffix}`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "a5151515-5151-4151-8151-a51515151515";
  const connectionId = "61616161-6161-4161-8161-616161616161";
  let sql: ReturnType<typeof postgres>;
  let transport: PgBossAgentTransport;
  let runtime: AgentWorkerRuntime | undefined;
  let coordinator: AgentRunCoordinator;

  beforeAll(async () => {
    const setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA "${schema}"`);
    await setup.unsafe(`SET search_path TO "${schema}", public`);
    await setup`SELECT pg_advisory_lock(724651994)`;
    try {
      const directory = new URL("../../db/migrations/", import.meta.url);
      await setup.unsafe(
        readdirSync(directory)
          .filter((name) => /^\d+.*\.sql$/.test(name))
          .sort()
          .map((name) => readFileSync(new URL(name, directory), "utf8"))
          .join("\n"),
      );
    } finally {
      await setup`SELECT pg_advisory_unlock(724651994)`;
      await setup.end();
    }
    sql = postgres(databaseUrl, {
      max: 4,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${applicationId}, ${companyId}, 'support-labels', 'Support Labels', 'active', 1000000)`;
    await sql`INSERT INTO integration_connections (
      id, company_id, application_id, scope, provider, display_name,
      capabilities, secret_ref, granted_scopes, account_identity,
      manifest_revision, created_by, enabled, health_status
    ) VALUES (
      ${connectionId}, ${companyId}, ${applicationId}, 'application', 'chatwoot',
      'Chatwoot fixture', ${sql.json([chatwootWebhookSigningCapability])},
      'FIXTURE_CHATWOOT_TOKEN', ${sql.json([chatwootWebhookReadScope])},
      'https://chatwoot.example.test/api/v1/accounts/42', 'test-v1',
      'integration-test', true, 'healthy'
    )`;
    const events = new PostgresSupportEventStore(sql);
    const endpoint = await events.createEndpoint(
      applicationId,
      connectionId,
      {
        provider: "chatwoot",
        endpointKind: "support_inbox",
        externalAccountId: "42",
        externalEndpointId: "7",
        authenticationScheme: chatwootWebhookSignatureScheme,
        authenticationSecretRef: "FIXTURE_CHATWOOT_WEBHOOK_SECRET",
      },
      "integration-test",
    );
    const resolved = await events.resolveEndpoint(endpoint.id);
    if (!resolved)
      throw new Error("Support endpoint fixture was not resolvable");
    const now = new Date().toISOString();
    const nowSeconds = Math.floor(Date.now() / 1_000);
    const eventUpdatedSeconds = nowSeconds - 10;
    const raw = Buffer.from(
      JSON.stringify({
        event: "conversation_updated",
        account_id: 42,
        inbox_id: 7,
        id: 555,
        updated_at: eventUpdatedSeconds,
        conversation: {
          id: 555,
          inbox_id: 7,
          updated_at: eventUpdatedSeconds,
          status: "open",
          labels: ["product-bug"],
        },
      }),
    );
    const payload = parseChatwootWebhook(raw);
    const normalizedResult = normalizeChatwootWebhookEvent(
      raw,
      payload,
      randomUUID(),
    );
    if (!normalizedResult.supported || !normalizedResult.normalized)
      throw new Error("Chatwoot fixture did not normalize");
    await events.recordReceipt({
      endpoint: resolved,
      traceId: randomUUID(),
      providerDeliveryId: randomUUID(),
      replayFingerprintSha256: normalizedResult.replayFingerprintSha256,
      rawBodySha256: normalizedResult.rawBodySha256,
      providerEventType: normalizedResult.normalized.providerEventType,
      normalizedKind: normalizedResult.normalized.kind,
      providerConversationId:
        normalizedResult.normalized.providerConversationId,
      providerMessageId: null,
      occurredAt: now,
      providerUpdatedAt: now,
      receivedAt: now,
      lifecycle: "recorded",
      contentState: "not_applicable",
      reasonCode: null,
      normalized: normalizedResult.normalized,
      normalizedContentSha256: normalizedResult.normalizedContentSha256,
    });

    const recordEarlierEvent = async (body: Record<string, unknown>) => {
      const earlierRaw = Buffer.from(JSON.stringify(body));
      const earlierPayload = parseChatwootWebhook(earlierRaw);
      const result = normalizeChatwootWebhookEvent(
        earlierRaw,
        earlierPayload,
        randomUUID(),
      );
      if (!result.supported || !result.normalized)
        throw new Error("Chatwoot adverse fixture did not normalize");
      const occurred = new Date((nowSeconds - 30) * 1_000).toISOString();
      await events.recordReceipt({
        endpoint: resolved,
        traceId: randomUUID(),
        providerDeliveryId: randomUUID(),
        replayFingerprintSha256: result.replayFingerprintSha256,
        rawBodySha256: result.rawBodySha256,
        providerEventType: result.normalized.providerEventType,
        normalizedKind: result.normalized.kind,
        providerConversationId: result.normalized.providerConversationId,
        providerMessageId: result.normalized.providerMessageId,
        occurredAt: occurred,
        providerUpdatedAt: occurred,
        receivedAt: occurred,
        lifecycle: "recorded",
        contentState: "not_applicable",
        reasonCode: null,
        normalized: result.normalized,
        normalizedContentSha256: result.normalizedContentSha256,
      });
      return result.normalized.providerConversationId;
    };
    await recordEarlierEvent({
      event: "message_created",
      account_id: 42,
      inbox_id: 7,
      id: 554,
      message_type: "outgoing",
      private: true,
      content: "internal note must not be extracted",
      created_at: nowSeconds - 30,
      updated_at: nowSeconds - 30,
      conversation: {
        id: 554,
        inbox_id: 7,
        status: "open",
        labels: ["product-bug"],
      },
    });
    const privacyConversationId = await recordEarlierEvent({
      event: "conversation_updated",
      account_id: 42,
      inbox_id: 7,
      id: 556,
      updated_at: nowSeconds - 30,
      conversation: {
        id: 556,
        inbox_id: 7,
        updated_at: nowSeconds - 30,
        status: "open",
        labels: ["product-bug"],
      },
    });
    const [privacyTarget] = await sql<Array<{ evidence_id: string }>>`
      SELECT evidence_id::text FROM support_event_receipts
       WHERE application_id = ${applicationId}
         AND provider_conversation_id = ${privacyConversationId}
    `;
    if (!privacyTarget) throw new Error("Privacy fixture receipt missing");
    await sql`
      INSERT INTO customer_voice_privacy_requests (
        request_id, company_id, application_id, provider, stream,
        external_key_sha256, target_evidence_id, tombstone_evidence_id,
        action, reason, requested_by, requested_at, invalidated_memory_count
      ) VALUES (
        ${randomUUID()}, ${companyId}, ${applicationId}, 'chatwoot',
        'chatwoot_webhook', ${"a".repeat(64)}, ${privacyTarget.evidence_id},
        ${privacyTarget.evidence_id}, 'redact', 'integration privacy fixture',
        'integration-test', ${now}, 0
      )
    `;

    transport = new PgBossAgentTransport(
      new PgBoss({
        connectionString: databaseUrl,
        schema: queueSchema,
        supervise: false,
      }),
      createLogger({ service: "support-label-queue-test", level: "silent" }),
    );
    const runStore = new PostgresRunStore(sql);
    coordinator = new AgentRunCoordinator(runStore, transport);
    runtime = new AgentWorkerRuntime(
      runStore,
      transport,
      createLogger({ service: "support-label-worker-test", level: "silent" }),
      createAuditRecorder({
        audit: new PostgresAuditStore(sql),
        logger: createLogger({
          service: "support-label-audit-test",
          level: "silent",
        }),
        service: "support-label-worker-test",
      }),
    );
    registerSupportLabelExtractionCapability(runtime, {
      applications: new PostgresApplicationStore(sql),
      signals: new PostgresSupportProductSignalStore(sql),
      audit: createAuditRecorder({
        audit: new PostgresAuditStore(sql),
        logger: createLogger({
          service: "support-label-audit-test",
          level: "silent",
        }),
        service: "support-label-worker-test",
      }),
      logger: createLogger({
        service: "support-label-extraction-test",
        level: "silent",
      }),
    });
    await runtime.start();
  }, 120_000);

  afterAll(async () => {
    try {
      await runtime?.stop();
    } finally {
      await sql.unsafe(`DROP SCHEMA IF EXISTS "${queueSchema}" CASCADE`);
      await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await sql.end({ timeout: 5 });
    }
  });

  it("filters private and privacy-invalidated leading receipts before limit", async () => {
    const endpoint = await sql<Array<{ id: string }>>`
      SELECT id::text FROM integration_connection_endpoints
       WHERE application_id = ${applicationId} AND connection_id = ${connectionId}
    `;
    const endpointId = endpoint[0]?.id;
    if (!endpointId) throw new Error("Endpoint fixture missing");
    const [joined] = await sql<Array<{ count: number }>>`
      SELECT count(*)::int AS count FROM support_event_receipts receipt
      JOIN applications app ON app.id = receipt.application_id
      JOIN companies company ON company.id = app.company_id
      JOIN evidence_records evidence ON evidence.application_id = receipt.application_id AND evidence.id = receipt.evidence_id
      JOIN integration_connection_endpoints endpoint ON endpoint.application_id = receipt.application_id AND endpoint.id = receipt.endpoint_id
      JOIN integration_connections connection ON connection.application_id = endpoint.application_id AND connection.id = receipt.connection_id
      WHERE receipt.application_id = ${applicationId} AND endpoint.id = ${endpointId}
    `;
    expect(joined?.count, "canonical receipt and evidence joins").toBe(3);
    const selected = await new PostgresSupportProductSignalStore(
      sql,
    ).listLabelCandidates(applicationId, endpointId, 10);
    expect(selected).toHaveLength(1);
    const oneItemPage = await new PostgresSupportProductSignalStore(
      sql,
    ).listLabelCandidates(applicationId, endpointId, 1);
    expect(oneItemPage).toHaveLength(1);
    const [pageSource] = await sql<Array<{ private: boolean; text: unknown }>>`
      SELECT content->>'isPrivate' = 'true' AS private, content->'text' AS text
        FROM evidence_records WHERE id = ${oneItemPage[0]!.sourceEvidenceId}
    `;
    expect(pageSource).toEqual({ private: false, text: null });
  });

  it("runs the registered capability through a real queued run and preserves canonical attribution", async () => {
    const endpoint = await sql<Array<{ id: string }>>`
      SELECT id::text FROM integration_connection_endpoints
       WHERE application_id = ${applicationId} AND connection_id = ${connectionId}
    `;
    const endpointId = endpoint[0]?.id;
    if (!endpointId) throw new Error("Endpoint fixture missing");
    const command = {
      type: "support_product_signal.extraction.queue" as const,
      applicationId,
      requestId: randomUUID(),
      input: { endpointId, limit: 10 },
    };
    const api = createApp({
      database: { sql } as never,
      trustedOrigins: ["https://dashboard.example.test"],
      sessionResolver: async () => null,
      runControl: coordinator,
      payloadCommandSecrets: ["test-relay-secret"],
      payloadServiceId: "payload-cms",
      audit: new PostgresAuditStore(sql),
      logger: createLogger({
        service: "support-label-queue-api-test",
        level: "silent",
      }),
    });
    const httpServer = api.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => httpServer.once("listening", resolve));
    const address = httpServer.address();
    if (!address || typeof address === "string")
      throw new Error("Relay listener did not bind");
    const relay = createLanternCommandHandler({
      lanternUrl: `http://127.0.0.1:${String(address.port)}`,
      secret: "test-relay-secret",
      serviceId: "payload-cms",
      payloadOrigin: "https://dashboard.example.test",
    });
    const relayRequest = (payload = command) =>
      relay({
        headers: new Headers({ origin: "https://dashboard.example.test" }),
        json: async () => payload,
        user: { id: "integration-test" },
        payload: { logger: { warn: () => undefined } },
      });
    let run: Awaited<ReturnType<typeof coordinator.create>>;
    try {
      const firstResponse = await relayRequest();
      const firstResponseBody = await firstResponse.text();
      expect(firstResponse.status, firstResponseBody).toBe(200);
      const firstBody = JSON.parse(firstResponseBody) as {
        result: { id: string };
      };
      run = { id: firstBody.result.id } as Awaited<
        ReturnType<typeof coordinator.create>
      >;
      const replayResponse = await relayRequest();
      expect(replayResponse.status).toBe(200);
      const replayBody = (await replayResponse.json()) as {
        result: { id: string };
      };
      expect(replayBody.result.id).toBe(run.id);
      const conflictResponse = await relayRequest({
        ...command,
        input: { endpointId, limit: 9 },
      });
      expect(conflictResponse.status).toBe(409);
    } finally {
      await new Promise<void>((resolve, reject) =>
        httpServer.close((error) => (error ? reject(error) : resolve())),
      );
    }
    let completed = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const [current] = await sql<Array<{ status: string; output: unknown }>>`
        SELECT status, output FROM agent_runs WHERE id = ${run.id}
      `;
      if (current?.status === "completed") {
        completed = true;
        expect(current.output).toMatchObject({
          processedCount: 1,
          refusedCount: 0,
          stoppedReason: null,
        });
        break;
      }
      if (current?.status === "failed")
        throw new Error(
          `Queued extraction failed: ${JSON.stringify(current.output)}`,
        );
      await delay(50);
    }
    expect(completed).toBe(true);
    const signals = await sql<
      Array<{
        id: string;
        created_by: string;
        extractor_kind: string;
        status: string;
      }>
    >`
      SELECT id::text, created_by, extractor_kind, status FROM support_product_signals
       WHERE application_id = ${applicationId}
    `;
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      created_by: `support-label-extractor:${run.id}`,
      extractor_kind: "deterministic",
      status: "proposed",
    });
    const [events] = await sql<Array<{ count: number }>>`
      SELECT count(*)::int AS count FROM support_product_signal_events
       WHERE application_id = ${applicationId}
    `;
    expect(events?.count).toBe(1);
    const [audit] = await sql<Array<{ actor_id: string; run_id: string }>>`
      SELECT actor_id, run_id::text FROM audit_events
       WHERE application_id = ${applicationId}
         AND event_type = 'support_product_signal.label_extracted'
    `;
    expect(audit).toEqual({
      actor_id: `support-label-extractor:${run.id}`,
      run_id: run.id,
    });
    expect(
      await new PostgresSupportProductSignalStore(sql).listLabelCandidates(
        applicationId,
        endpointId,
        10,
      ),
    ).toHaveLength(0);
    await sql`
      UPDATE support_product_signals
         SET extractor_kind = 'human', extractor_id = 'integration-operator', status = 'rejected'
       WHERE application_id = ${applicationId} AND id = ${signals[0]!.id}
    `;
    expect(
      await new PostgresSupportProductSignalStore(sql).listLabelCandidates(
        applicationId,
        endpointId,
        10,
      ),
    ).toHaveLength(0);
    await expect(
      new PostgresSupportProductSignalStore(sql).listLabelCandidates(
        applicationId,
        endpointId,
        10,
        { runId: run.id, companyId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
      ),
    ).rejects.toMatchObject({ code: "support_label_run_scope_invalid" });
    await expect(
      new PostgresSupportProductSignalStore(sql).listLabelCandidates(
        applicationId,
        endpointId,
        10,
        { runId: run.id, companyId },
      ),
    ).rejects.toMatchObject({ code: "support_label_run_inactive" });

    await sql`
      UPDATE agent_runs SET status = 'running', cancel_requested_at = NULL
       WHERE id = ${run.id}
    `;
    const automation = { runId: run.id, companyId };
    const signalStore = new PostgresSupportProductSignalStore(sql);
    expect(
      await signalStore.listLabelCandidates(
        applicationId,
        endpointId,
        10,
        automation,
      ),
    ).toHaveLength(0);

    const signalEventCount = async () => {
      const [counts] = await sql<Array<{ signals: number; events: number }>>`
        SELECT
          (SELECT count(*)::int FROM support_product_signals WHERE application_id = ${applicationId}) AS signals,
          (SELECT count(*)::int FROM support_product_signal_events WHERE application_id = ${applicationId}) AS events
      `;
      return counts;
    };
    const beforeSafetyStops = await signalEventCount();

    await sql`ALTER TABLE platform_emergency_stop DISABLE TRIGGER platform_emergency_stop_no_delete`;
    await sql`DELETE FROM platform_emergency_stop`;
    await expect(
      signalStore.listLabelCandidates(
        applicationId,
        endpointId,
        10,
        automation,
      ),
    ).rejects.toMatchObject({ code: "support_label_platform_stopped" });
    await sql`
      INSERT INTO platform_emergency_stop (
        singleton, stopped, version, updated_at, actor_kind, actor_id, reason
      ) VALUES (true, false, 0, ${new Date().toISOString()}, 'service', 'integration-test', 'restored fixture')
    `;
    await sql`ALTER TABLE platform_emergency_stop ENABLE TRIGGER platform_emergency_stop_no_delete`;

    const platformStop = new PostgresPlatformEmergencyStopStore(sql);
    await platformStop.set(
      { requestId: randomUUID(), stopped: true, reason: "integration stop" },
      { kind: "service", id: "integration-test" },
    );
    await expect(
      signalStore.listLabelCandidates(
        applicationId,
        endpointId,
        10,
        automation,
      ),
    ).rejects.toMatchObject({ code: "support_label_platform_stopped" });
    await platformStop.set(
      { requestId: randomUUID(), stopped: false, reason: "integration resume" },
      { kind: "human", id: "integration-operator" },
    );

    const capabilityKill = await new PostgresCapabilityAutonomyStore(
      sql,
    ).setKill({
      applicationId,
      capability: supportProductSignalExtractLabelsCapability,
      killed: true,
      requestId: randomUUID(),
      requestSha256: "b".repeat(64),
      actor: { kind: "service", id: "integration-test" },
      reason: "integration capability kill",
      now: new Date().toISOString(),
    });
    await expect(
      signalStore.listLabelCandidates(
        applicationId,
        endpointId,
        10,
        automation,
      ),
    ).rejects.toMatchObject({ code: "support_label_capability_killed" });
    expect(await signalEventCount()).toEqual(beforeSafetyStops);
    await new PostgresCapabilityAutonomyStore(sql).setKill({
      applicationId,
      capability: supportProductSignalExtractLabelsCapability,
      killed: false,
      expectedKillRequestId: capabilityKill.result.control.requestId,
      requestId: randomUUID(),
      requestSha256: "c".repeat(64),
      actor: { kind: "human", id: "integration-operator" },
      reason: "integration resume",
      now: new Date().toISOString(),
    });

    const sourceLinks = await sql<Array<{ evidence_id: string }>>`
      SELECT evidence_id::text FROM support_product_signal_evidence
       WHERE application_id = ${applicationId} AND signal_id = ${signals[0]!.id}
    `;
    await runtime!.stop();
    const secondRun = await coordinator.create({
      companyId,
      applicationId,
      role: "support-label-extractor",
      capability: supportProductSignalExtractLabelsCapability,
      input: { endpointId, limit: 10 },
      requestedBy: { kind: "human", id: "integration-test" },
      recipient: "worker",
      idempotencyKey: randomUUID(),
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
    });
    await sql`
      UPDATE agent_runs SET status = 'running', cancel_requested_at = NULL
       WHERE id IN (${run.id}, ${secondRun.id})
    `;
    const connectionA = postgres(databaseUrl, {
      max: 1,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    const connectionB = postgres(databaseUrl, {
      max: 1,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    try {
      const [concurrentA, concurrentB] = await Promise.all([
        new PostgresSupportProductSignalStore(connectionA).extractLabel(
          applicationId,
          { sourceEvidenceId: sourceLinks[0]!.evidence_id, signalKind: "bug" },
          "integration-concurrent-a",
          automation,
        ),
        new PostgresSupportProductSignalStore(connectionB).extractLabel(
          applicationId,
          { sourceEvidenceId: sourceLinks[0]!.evidence_id, signalKind: "bug" },
          "integration-concurrent-b",
          { runId: secondRun.id, companyId },
        ),
      ]);
      expect(concurrentA.id).toBe(concurrentB.id);
      expect(concurrentA.id).toBe(signals[0]!.id);
    } finally {
      await Promise.all([connectionA.end(), connectionB.end()]);
    }
    expect(await signalEventCount()).toEqual(beforeSafetyStops);

    const resolved = await new PostgresSupportEventStore(sql).resolveEndpoint(
      endpointId,
    );
    if (!resolved) throw new Error("Endpoint fixture disappeared");
    const updatedSeconds = Math.floor(Date.now() / 1_000) - 2;
    const freshRaw = Buffer.from(
      JSON.stringify({
        event: "conversation_updated",
        account_id: 42,
        inbox_id: 7,
        id: 559,
        updated_at: updatedSeconds,
        conversation: {
          id: 559,
          inbox_id: 7,
          updated_at: updatedSeconds,
          status: "open",
          labels: ["product-bug"],
        },
      }),
    );
    const freshPayload = parseChatwootWebhook(freshRaw);
    const freshNormalized = normalizeChatwootWebhookEvent(
      freshRaw,
      freshPayload,
      randomUUID(),
    );
    if (!freshNormalized.supported || !freshNormalized.normalized)
      throw new Error("Fresh mutation-guard fixture did not normalize");
    await new PostgresSupportEventStore(sql).recordReceipt({
      endpoint: resolved,
      traceId: randomUUID(),
      providerDeliveryId: randomUUID(),
      replayFingerprintSha256: freshNormalized.replayFingerprintSha256,
      rawBodySha256: freshNormalized.rawBodySha256,
      providerEventType: freshNormalized.normalized.providerEventType,
      normalizedKind: freshNormalized.normalized.kind,
      providerConversationId: freshNormalized.normalized.providerConversationId,
      providerMessageId: null,
      occurredAt: new Date().toISOString(),
      providerUpdatedAt: new Date().toISOString(),
      receivedAt: new Date().toISOString(),
      lifecycle: "recorded",
      contentState: "not_applicable",
      reasonCode: null,
      normalized: freshNormalized.normalized,
      normalizedContentSha256: freshNormalized.normalizedContentSha256,
    });
    const [freshReceipt] = await sql<Array<{ evidence_id: string }>>`
      SELECT evidence_id::text FROM support_event_receipts
       WHERE application_id = ${applicationId}
         AND provider_conversation_id = ${freshNormalized.normalized.providerConversationId}
    `;
    if (!freshReceipt) throw new Error("Fresh mutation-guard receipt missing");
    const freshInput = {
      sourceEvidenceId: freshReceipt.evidence_id,
      signalKind: "bug" as const,
    };
    const beforeMutationStops = await signalEventCount();

    await sql`ALTER TABLE platform_emergency_stop DISABLE TRIGGER platform_emergency_stop_no_delete`;
    await sql`DELETE FROM platform_emergency_stop`;
    try {
      await expect(
        signalStore.extractLabel(
          applicationId,
          freshInput,
          `support-label-extractor:${run.id}`,
          automation,
        ),
      ).rejects.toMatchObject({ code: "support_label_platform_stopped" });
    } finally {
      const [restoredStop] = await sql<Array<{ singleton: boolean }>>`
        SELECT singleton FROM platform_emergency_stop WHERE singleton
      `;
      if (!restoredStop) {
        await sql`
          INSERT INTO platform_emergency_stop (
            singleton, stopped, version, updated_at, actor_kind, actor_id, reason
          ) VALUES (true, false, 0, ${new Date().toISOString()}, 'service', 'integration-test', 'restored mutation fixture')
        `;
      }
      await sql`ALTER TABLE platform_emergency_stop ENABLE TRIGGER platform_emergency_stop_no_delete`;
    }
    expect(await signalEventCount()).toEqual(beforeMutationStops);

    const mutationStop = new PostgresPlatformEmergencyStopStore(sql);
    await mutationStop.set(
      { requestId: randomUUID(), stopped: true, reason: "mutation guard test" },
      { kind: "service", id: "integration-test" },
    );
    try {
      await expect(
        signalStore.extractLabel(
          applicationId,
          freshInput,
          `support-label-extractor:${run.id}`,
          automation,
        ),
      ).rejects.toMatchObject({ code: "support_label_platform_stopped" });
    } finally {
      await mutationStop.set(
        {
          requestId: randomUUID(),
          stopped: false,
          reason: "mutation guard resume",
        },
        { kind: "human", id: "integration-operator" },
      );
    }
    expect(await signalEventCount()).toEqual(beforeMutationStops);

    const mutationKill = await new PostgresCapabilityAutonomyStore(sql).setKill(
      {
        applicationId,
        capability: supportProductSignalExtractLabelsCapability,
        killed: true,
        requestId: randomUUID(),
        requestSha256: "d".repeat(64),
        actor: { kind: "service", id: "integration-test" },
        reason: "mutation guard test",
        now: new Date().toISOString(),
      },
    );
    try {
      await expect(
        signalStore.extractLabel(
          applicationId,
          freshInput,
          `support-label-extractor:${run.id}`,
          automation,
        ),
      ).rejects.toMatchObject({ code: "support_label_capability_killed" });
    } finally {
      await new PostgresCapabilityAutonomyStore(sql).setKill({
        applicationId,
        capability: supportProductSignalExtractLabelsCapability,
        killed: false,
        expectedKillRequestId: mutationKill.result.control.requestId,
        requestId: randomUUID(),
        requestSha256: "f".repeat(64),
        actor: { kind: "human", id: "integration-operator" },
        reason: "mutation guard resume",
        now: new Date().toISOString(),
      });
    }
    expect(await signalEventCount()).toEqual(beforeMutationStops);

    await sql`UPDATE agent_runs SET cancel_requested_at = now() WHERE id = ${run.id}`;
    try {
      await expect(
        signalStore.extractLabel(
          applicationId,
          freshInput,
          `support-label-extractor:${run.id}`,
          automation,
        ),
      ).rejects.toMatchObject({ code: "support_label_run_inactive" });
    } finally {
      await sql`UPDATE agent_runs SET cancel_requested_at = NULL WHERE id = ${run.id}`;
    }
    expect(await signalEventCount()).toEqual(beforeMutationStops);

    await sql`UPDATE agent_runs SET capability = 'support.other' WHERE id = ${run.id}`;
    try {
      await expect(
        signalStore.extractLabel(
          applicationId,
          freshInput,
          `support-label-extractor:${run.id}`,
          automation,
        ),
      ).rejects.toMatchObject({ code: "support_label_run_inactive" });
    } finally {
      await sql`
        UPDATE agent_runs SET capability = ${supportProductSignalExtractLabelsCapability}
         WHERE id = ${run.id}
      `;
    }
    expect(await signalEventCount()).toEqual(beforeMutationStops);
    const successfulMutation = await signalStore.extractLabel(
      applicationId,
      freshInput,
      `support-label-extractor:${run.id}`,
      automation,
    );
    expect(successfulMutation.extractor.kind).toBe("deterministic");
    expect(await signalEventCount()).toEqual({
      signals: beforeMutationStops!.signals + 1,
      events: beforeMutationStops!.events + 1,
    });
  }, 30_000);
}
