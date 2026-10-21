import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  chatwootWebhookReadScope,
  chatwootWebhookSignatureScheme,
  chatwootWebhookSigningCapability,
  supportEventEvidenceSource,
  type NormalizedSupportEvent,
} from "@lantern/contracts";
import {
  PostgresSupportEventStore,
  SupportEventEndpointConflictError,
  SupportEventEndpointStateError,
  type ResolvedSupportEndpoint,
  type SupportEventReceiptInput,
} from "../src/support-event-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("support event PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_support_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const sporeId = "31313131-3131-4131-8131-313131313131";
  const mycologistId = "32323232-3232-4232-8232-323232323232";
  const thirdId = "33333333-3333-4333-8333-333333333333";
  const sporeConnectionId = "41313131-3131-4131-8131-313131313131";
  const mycologistConnectionId = "42323232-3232-4232-8232-323232323232";
  const thirdConnectionId = "43333333-3333-4333-8333-333333333333";
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const directory = new URL("../migrations/", import.meta.url);
    const source = readdirSync(directory)
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) => readFileSync(new URL(name, directory), "utf8"))
      .join("\n");
    await sql.unsafe(source);
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
      (${sporeId}, ${companyId}, 'm16-spore', 'Spore', 'active', 1000000),
      (${mycologistId}, ${companyId}, 'm16-mycologist', 'Mycologist', 'active', 1000000),
      (${thirdId}, ${companyId}, 'm16-third', 'Third', 'active', 1000000)`;
    await insertConnection(sporeConnectionId, sporeId, chatwootAccount(42));
    await insertConnection(
      mycologistConnectionId,
      mycologistId,
      chatwootAccount(43),
    );
    await insertConnection(thirdConnectionId, thirdId, chatwootAccount(42));
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  function insertConnection(
    connectionId: string,
    applicationId: string,
    accountIdentity: string,
  ) {
    return sql`
      INSERT INTO integration_connections (
        id, company_id, application_id, scope, provider, display_name,
        capabilities, secret_ref, granted_scopes, account_identity,
        manifest_revision, created_by, health_status
      ) VALUES (
        ${connectionId}, ${companyId}, ${applicationId}, 'application',
        'chatwoot', 'Chatwoot', ${sql.json([chatwootWebhookSigningCapability])},
        'CHATWOOT_API_TOKEN',
        ${sql.json([chatwootWebhookReadScope])}, ${accountIdentity},
        'v1', 'operator-1', 'healthy'
      )`;
  }

  function chatwootAccount(id: number): string {
    return `https://chatwoot.example.com/api/v1/accounts/${String(id)}`;
  }

  async function createEndpoint(
    store: PostgresSupportEventStore,
    applicationId: string,
    connectionId: string,
    inboxId: string,
    accountId: string,
  ) {
    return store.createEndpoint(
      applicationId,
      connectionId,
      {
        provider: "chatwoot",
        endpointKind: "support_inbox",
        externalAccountId: accountId,
        externalEndpointId: inboxId,
        authenticationScheme: chatwootWebhookSignatureScheme,
        authenticationSecretRef: "CHATWOOT_WEBHOOK_SECRET",
      },
      "operator-1",
    );
  }

  async function resolveEndpoint(
    store: PostgresSupportEventStore,
    endpointId: string,
  ): Promise<ResolvedSupportEndpoint> {
    const resolved = await store.resolveEndpoint(endpointId);
    if (!resolved) throw new Error("endpoint missing");
    return resolved;
  }

  function normalizedEvent(
    overrides: Partial<NormalizedSupportEvent> = {},
  ): NormalizedSupportEvent {
    return {
      providerEventType: "message_created",
      kind: "message_created",
      direction: "incoming",
      isPrivate: false,
      providerConversationId: "555",
      providerMessageId: "90210",
      occurredAt: "2026-08-11T00:00:00.000Z",
      providerUpdatedAt: "2026-08-11T00:00:00.000Z",
      status: "open",
      priority: "high",
      labels: ["chatwoot:billing"],
      text: "hello [redacted-email]",
      contentState: "redacted",
      redactions: { email: 1 },
      attachmentCount: 0,
      attachmentTypes: [],
      attachmentBytes: 0,
      untrusted: true,
      ...overrides,
    };
  }

  function receiptInput(
    endpoint: ResolvedSupportEndpoint,
    overrides: Partial<SupportEventReceiptInput> = {},
  ): SupportEventReceiptInput {
    return {
      endpoint,
      traceId: randomUUID(),
      providerDeliveryId: null,
      replayFingerprintSha256: "a".repeat(64),
      rawBodySha256: "b".repeat(64),
      providerEventType: "message_created",
      normalizedKind: "message_created",
      providerConversationId: "555",
      providerMessageId: "90210",
      occurredAt: "2026-08-11T00:00:00.000Z",
      providerUpdatedAt: "2026-08-11T00:00:00.000Z",
      receivedAt: "2026-08-11T00:00:01.000Z",
      lifecycle: "recorded",
      contentState: "redacted",
      reasonCode: null,
      normalized: normalizedEvent(),
      normalizedContentSha256: "c".repeat(64),
      ...overrides,
    };
  }

  it("maps independent inboxes to independent applications", async () => {
    const store = new PostgresSupportEventStore(sql);
    const sporeEndpoint = await createEndpoint(
      store,
      sporeId,
      sporeConnectionId,
      "1001",
      "42",
    );
    const mycologistEndpoint = await createEndpoint(
      store,
      mycologistId,
      mycologistConnectionId,
      "2002",
      "43",
    );
    expect((await store.resolveEndpoint(sporeEndpoint.id))?.applicationId).toBe(
      sporeId,
    );
    expect(
      (await store.resolveEndpoint(mycologistEndpoint.id))?.applicationId,
    ).toBe(mycologistId);
    expect(await store.listEndpoints(mycologistId, sporeConnectionId)).toEqual(
      [],
    );
    expect(await store.listEndpoints(sporeId, sporeConnectionId)).toHaveLength(
      1,
    );
    const eligible = await store.listEligibleExtractionEndpoints(sporeId);
    expect(eligible).toHaveLength(1);
    expect(eligible[0]).not.toHaveProperty("authenticationSecretRef");
    expect(eligible[0]).not.toHaveProperty("secretRef");
    expect(await store.listEligibleExtractionEndpoints(thirdId)).toEqual([]);
  });

  it("lets one connection own multiple inboxes without ambiguity", async () => {
    const store = new PostgresSupportEventStore(sql);
    await createEndpoint(store, sporeId, sporeConnectionId, "1002", "42");
    await createEndpoint(store, sporeId, sporeConnectionId, "1003", "42");
    const endpoints = await store.listEndpoints(sporeId, sporeConnectionId);
    expect(
      new Set(endpoints.map((endpoint) => endpoint.externalEndpointId)).size,
    ).toBeGreaterThanOrEqual(2);
  });

  it("rejects an inbox already bound to another application", async () => {
    const store = new PostgresSupportEventStore(sql);
    await expect(
      createEndpoint(store, thirdId, thirdConnectionId, "1001", "42"),
    ).rejects.toBeInstanceOf(SupportEventEndpointConflictError);
  });

  it("requires an enabled, correctly scoped connection", async () => {
    const store = new PostgresSupportEventStore(sql);
    await sql`UPDATE integration_connections SET enabled = false WHERE id = ${mycologistConnectionId}`;
    await expect(
      createEndpoint(store, mycologistId, mycologistConnectionId, "9001", "43"),
    ).rejects.toBeInstanceOf(SupportEventEndpointStateError);
    await sql`UPDATE integration_connections SET enabled = true WHERE id = ${mycologistConnectionId}`;
  });

  it("rejects an endpoint whose account differs from the connection", async () => {
    const store = new PostgresSupportEventStore(sql);
    await expect(
      createEndpoint(store, sporeId, sporeConnectionId, "1200", "43"),
    ).rejects.toBeInstanceOf(SupportEventEndpointStateError);
  });

  it("translates a re-enable conflict after replacement", async () => {
    const store = new PostgresSupportEventStore(sql);
    const first = await createEndpoint(
      store,
      sporeId,
      sporeConnectionId,
      "1300",
      "42",
    );
    await store.setEndpointEnabled(sporeId, sporeConnectionId, first.id, false);
    await createEndpoint(store, sporeId, sporeConnectionId, "1300", "42");
    await expect(
      store.setEndpointEnabled(sporeId, sporeConnectionId, first.id, true),
    ).rejects.toBeInstanceOf(SupportEventEndpointConflictError);
  });

  it("records one receipt, one evidence record, and one support event", async () => {
    const store = new PostgresSupportEventStore(sql);
    const endpoint = await createEndpoint(
      store,
      sporeId,
      sporeConnectionId,
      "3003",
      "42",
    );
    const resolved = await resolveEndpoint(store, endpoint.id);
    const result = await store.recordReceipt(receiptInput(resolved));
    expect(result.disposition).toBe("recorded");
    expect(result.evidenceId).not.toBeNull();

    const receipts = await sql`
      SELECT * FROM support_event_receipts WHERE id = ${result.receiptId}`;
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      lifecycle: "recorded",
      content_state: "redacted",
      application_id: sporeId,
      evidence_id: result.evidenceId,
    });
    expect(receipts[0]?.retention_deadline).not.toBeNull();
    const evidence = await sql`
      SELECT * FROM evidence_records WHERE id = ${result.evidenceId}`;
    expect(evidence).toHaveLength(1);
    expect(evidence[0]?.source).toBe(supportEventEvidenceSource);
    expect(evidence[0]?.sensitivity).toBe("confidential");
    const events = await sql`
      SELECT * FROM company_events
       WHERE application_id = ${sporeId} AND event_type = 'support.event.observed'`;
    expect(events).toHaveLength(1);
  });

  it("treats a duplicate delivery as idempotent", async () => {
    const store = new PostgresSupportEventStore(sql);
    const endpoint = await createEndpoint(
      store,
      sporeId,
      sporeConnectionId,
      "4004",
      "42",
    );
    const resolved = await resolveEndpoint(store, endpoint.id);
    const input = receiptInput(resolved, {
      replayFingerprintSha256: "d".repeat(64),
    });
    const first = await store.recordReceipt(input);
    const second = await store.recordReceipt({
      ...input,
      receivedAt: "2026-08-11T00:10:00.000Z",
    });
    expect(second.disposition).toBe("duplicate");
    expect(second.receiptId).toBe(first.receiptId);
    expect(second.evidenceId).toBe(first.evidenceId);
    const evidence = await sql`
      SELECT * FROM evidence_records WHERE application_id = ${sporeId}
        AND content ->> 'providerMessageId' = '90210'
        AND content ->> 'contentState' = 'redacted'`;
    expect(evidence.length).toBeGreaterThanOrEqual(1);
    const receipts = await sql`
      SELECT count(*)::int AS count FROM support_event_receipts
       WHERE application_id = ${sporeId}
         AND replay_fingerprint_sha256 = ${"d".repeat(64)}`;
    expect(receipts[0]?.count).toBe(1);
  });

  it("quarantines a replay key that arrives with different content", async () => {
    const store = new PostgresSupportEventStore(sql);
    const endpoint = await createEndpoint(
      store,
      sporeId,
      sporeConnectionId,
      "5005",
      "42",
    );
    const resolved = await resolveEndpoint(store, endpoint.id);
    const input = receiptInput(resolved, {
      replayFingerprintSha256: "e".repeat(64),
    });
    const first = await store.recordReceipt(input);
    const collision = await store.recordReceipt({
      ...input,
      normalizedContentSha256: "f".repeat(64),
      normalized: normalizedEvent({ text: "different content" }),
    });
    expect(collision.disposition).toBe("quarantined");
    expect(collision.receiptId).not.toBe(first.receiptId);
    expect(collision.evidenceId).toBeNull();
    const alerts = await sql`
      SELECT * FROM operational_alerts
       WHERE kind = 'support_event.replay_collision'
         AND application_id = ${sporeId}`;
    expect(alerts.length).toBeGreaterThanOrEqual(1);
    const original = await sql`
      SELECT evidence_id FROM support_event_receipts WHERE id = ${first.receiptId}`;
    expect(original[0]?.evidence_id).toBe(first.evidenceId);
  });

  it("records content-free ignored receipts without evidence", async () => {
    const store = new PostgresSupportEventStore(sql);
    const endpoint = await createEndpoint(
      store,
      sporeId,
      sporeConnectionId,
      "6006",
      "42",
    );
    const resolved = await resolveEndpoint(store, endpoint.id);
    const result = await store.recordReceipt(
      receiptInput(resolved, {
        replayFingerprintSha256: "1".repeat(64),
        lifecycle: "ignored",
        contentState: "content_free",
        normalized: null,
        normalizedContentSha256: null,
        normalizedKind: "unsupported",
        reasonCode: "unsupported_event",
        providerMessageId: null,
      }),
    );
    expect(result.disposition).toBe("ignored");
    expect(result.evidenceId).toBeNull();
    const events = await sql`
      SELECT * FROM company_events
       WHERE application_id = ${sporeId} AND event_type = 'support.event.ignored'`;
    expect(events.length).toBeGreaterThanOrEqual(1);
  });

  it("rolls back the whole receipt when evidence validation fails", async () => {
    const store = new PostgresSupportEventStore(sql);
    const endpoint = await createEndpoint(
      store,
      sporeId,
      sporeConnectionId,
      "7007",
      "42",
    );
    const resolved = await resolveEndpoint(store, endpoint.id);
    await expect(
      store.recordReceipt(
        receiptInput(resolved, {
          replayFingerprintSha256: "2".repeat(64),
          contentState: "withheld",
          normalized: normalizedEvent({
            contentState: "withheld",
            text: "leaked text",
          }),
        }),
      ),
    ).rejects.toThrow();
    const receipts = await sql`
      SELECT count(*)::int AS count FROM support_event_receipts
       WHERE application_id = ${sporeId}
         AND replay_fingerprint_sha256 = ${"2".repeat(64)}`;
    expect(receipts[0]?.count).toBe(0);
  });

  it("stops resolving an endpoint once its connection is disabled", async () => {
    const store = new PostgresSupportEventStore(sql);
    const endpoint = await createEndpoint(
      store,
      sporeId,
      sporeConnectionId,
      "8008",
      "42",
    );
    const resolved = await resolveEndpoint(store, endpoint.id);
    await sql`UPDATE integration_connections SET enabled = false WHERE id = ${sporeConnectionId}`;
    expect(await store.resolveEndpoint(endpoint.id)).toBeNull();
    await expect(
      store.recordReceipt(
        receiptInput(resolved, {
          replayFingerprintSha256: "9".repeat(64),
          rawBodySha256: "8".repeat(64),
        }),
      ),
    ).rejects.toBeInstanceOf(SupportEventEndpointStateError);
    await sql`UPDATE integration_connections SET enabled = true WHERE id = ${sporeConnectionId}`;
    expect(await store.resolveEndpoint(endpoint.id)).not.toBeNull();
  });

  it("quarantines a content-free replay key whose raw bytes differ", async () => {
    const store = new PostgresSupportEventStore(sql);
    const endpoint = await createEndpoint(
      store,
      sporeId,
      sporeConnectionId,
      "8108",
      "42",
    );
    const resolved = await resolveEndpoint(store, endpoint.id);
    const first = await store.recordReceipt(
      receiptInput(resolved, {
        replayFingerprintSha256: "3".repeat(64),
        rawBodySha256: "4".repeat(64),
        lifecycle: "ignored",
        contentState: "content_free",
        normalized: null,
        normalizedContentSha256: null,
        normalizedKind: "unsupported",
        reasonCode: "unsupported_event",
      }),
    );
    const collision = await store.recordReceipt(
      receiptInput(resolved, {
        replayFingerprintSha256: "3".repeat(64),
        rawBodySha256: "5".repeat(64),
        lifecycle: "ignored",
        contentState: "content_free",
        normalized: null,
        normalizedContentSha256: null,
        normalizedKind: "unsupported",
        reasonCode: "unsupported_event",
      }),
    );
    expect(first.disposition).toBe("ignored");
    expect(collision.disposition).toBe("quarantined");
    expect(collision.evidenceId).toBeNull();
  });

  it("serializes concurrent deliveries that share a replay key", async () => {
    const pool = postgres(databaseUrl, {
      max: 4,
      prepare: false,
      connection: { options: `-c search_path=${schema},public` },
    });
    try {
      const store = new PostgresSupportEventStore(pool);
      const endpoint = await createEndpoint(
        store,
        sporeId,
        sporeConnectionId,
        "9109",
        "42",
      );
      const resolved = await resolveEndpoint(store, endpoint.id);
      const input = receiptInput(resolved, {
        replayFingerprintSha256: "6".repeat(64),
      });
      const results = await Promise.all([
        store.recordReceipt(input),
        store.recordReceipt(input),
      ]);
      expect(results.map((result) => result.disposition).sort()).toEqual([
        "duplicate",
        "recorded",
      ]);
      const receipts = await sql`
        SELECT count(*)::int AS count FROM support_event_receipts
         WHERE application_id = ${sporeId}
           AND replay_fingerprint_sha256 = ${"6".repeat(64)}`;
      expect(receipts[0]?.count).toBe(1);
    } finally {
      await pool.end({ timeout: 5 });
    }
  });
}
