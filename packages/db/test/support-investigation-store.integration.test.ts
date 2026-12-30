import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  chatwootConversationReadCapability,
  chatwootConversationsReadScope,
  chatwootProvider,
} from "@lantern/contracts";
import {
  PostgresSupportInvestigationStore,
  SupportInvestigationEndpointStateError,
  SupportInvestigationMalformedSnapshotError,
  type ConversationInvestigationInput,
  type MessageInvestigationInput,
  type ResolvedInvestigationEndpoint,
} from "../src/support-investigation-store.js";
import { IdempotencyConflictError } from "../src/budget-store.js";

const databaseUrl = databaseUrlForTests();

function providerReference(kind: "conversation" | "message", value: string) {
  return createHash("sha256").update(`${kind}:${value}`).digest("hex");
}

if (!databaseUrl) {
  describe.skip("support investigation PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_investigation_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const sporeId = "51313131-3131-4131-8131-313131313131";
  const mycologistId = "52323232-3232-4232-8232-323232323232";
  const sporeConnectionId = "61313131-3131-4131-8131-313131313131";
  const mycologistConnectionId = "62323232-3232-4232-8232-323232323232";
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
      (${sporeId}, ${companyId}, 'm16b-spore', 'Spore', 'active', 1000000),
      (${mycologistId}, ${companyId}, 'm16b-mycologist', 'Mycologist', 'active', 1000000)`;
    await insertConnection(sporeConnectionId, sporeId, chatwootAccount(42));
    await insertConnection(
      mycologistConnectionId,
      mycologistId,
      chatwootAccount(43),
    );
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
        manifest_revision, created_by
      ) VALUES (
        ${connectionId}, ${companyId}, ${applicationId}, 'application',
        'chatwoot', 'Chatwoot',
        ${sql.json([chatwootConversationReadCapability])},
        'CHATWOOT_API_TOKEN',
        ${sql.json([chatwootConversationsReadScope])}, ${accountIdentity},
        'v1', 'operator-1'
      )`;
  }

  function chatwootAccount(id: number): string {
    return `https://chatwoot.example.com/api/v1/accounts/${String(id)}`;
  }

  async function insertEndpoint(
    applicationId: string,
    connectionId: string,
    inboxId: string,
    accountId: string,
  ): Promise<string> {
    const id = randomUUID();
    await sql`
      INSERT INTO integration_connection_endpoints (
        id, company_id, application_id, connection_id, provider,
        endpoint_kind, external_account_id, external_endpoint_id,
        authentication_scheme, authentication_secret_ref, created_by
      ) VALUES (
        ${id}, ${companyId}, ${applicationId}, ${connectionId}, 'chatwoot',
        'support_inbox', ${accountId}, ${inboxId}, 'hmac_sha256',
        'CHATWOOT_WEBHOOK_SECRET', 'operator-1'
      )`;
    return id;
  }

  async function resolveEndpoint(
    store: PostgresSupportInvestigationStore,
    applicationId: string,
    endpointId: string,
  ): Promise<ResolvedInvestigationEndpoint> {
    const resolved = await store.resolveEndpoint(applicationId, endpointId);
    if (!resolved) throw new Error("endpoint missing");
    return resolved;
  }

  function conversationInput(
    endpoint: ResolvedInvestigationEndpoint,
    overrides: Partial<ConversationInvestigationInput["snapshot"]> = {},
  ): ConversationInvestigationInput {
    return {
      endpoint,
      actorId: "operator-1",
      traceId: randomUUID(),
      requestedAt: "2026-09-01T00:00:00.000Z",
      // Each call represents a distinct physical request, so it gets its own
      // idempotency key by default (rather than one shared, colliding key).
      idempotencyKey: randomUUID(),
      externalConversationId: "555",
      snapshot: {
        providerConversationId: providerReference("conversation", "555"),
        status: "open",
        priority: "high",
        labels: ["chatwoot:billing"],
        createdAt: "2026-08-30T00:00:00.000Z",
        updatedAt: "2026-08-30T01:00:00.000Z",
        embeddedMessageCount: 3,
        responseSha256: createHash("sha256")
          .update("conversation-response-fixture")
          .digest("hex"),
        ...overrides,
      },
    };
  }

  function messageInput(
    endpoint: ResolvedInvestigationEndpoint,
    overrides: Partial<MessageInvestigationInput["snapshot"]> = {},
  ): MessageInvestigationInput {
    return {
      endpoint,
      actorId: "operator-1",
      traceId: randomUUID(),
      requestedAt: "2026-09-01T00:00:00.000Z",
      // Each call represents a distinct physical request, so it gets its own
      // idempotency key by default (rather than one shared, colliding key).
      idempotencyKey: randomUUID(),
      externalConversationId: "555",
      externalMessageId: "90210",
      snapshot: {
        providerConversationId: providerReference("conversation", "555"),
        providerMessageId: providerReference("message", "90210"),
        direction: "incoming",
        isPrivate: false,
        occurredAt: "2026-08-30T00:00:00.000Z",
        providerUpdatedAt: "2026-08-30T00:00:00.000Z",
        contentState: "redacted",
        text: "hello [redacted-email]",
        redactions: { email: 1 },
        attachmentCount: 0,
        attachmentBytes: 0,
        responseSha256: createHash("sha256")
          .update("message-response-fixture")
          .digest("hex"),
        ...overrides,
      },
    };
  }

  it("scopes endpoint resolution to the owning application", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const sporeEndpointId = await insertEndpoint(
      sporeId,
      sporeConnectionId,
      "1001",
      "42",
    );
    expect(
      await store.resolveEndpoint(mycologistId, sporeEndpointId),
    ).toBeNull();
    expect(
      await store.resolveEndpoint(sporeId, sporeEndpointId),
    ).not.toBeNull();
  });

  it("denies resolution when the connection lacks the investigation scope", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const endpointId = await insertEndpoint(
      mycologistId,
      mycologistConnectionId,
      "1002",
      "43",
    );
    await sql`UPDATE integration_connections
       SET granted_scopes = ${sql.json(["chatwoot.other.scope"])}
       WHERE id = ${mycologistConnectionId}`;
    expect(await store.resolveEndpoint(mycologistId, endpointId)).toBeNull();
    await sql`UPDATE integration_connections
       SET granted_scopes = ${sql.json([chatwootConversationsReadScope])}
       WHERE id = ${mycologistConnectionId}`;
    expect(
      await store.resolveEndpoint(mycologistId, endpointId),
    ).not.toBeNull();
  });

  it("denies resolution when endpoint and connection agree on a non-chatwoot provider", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const endpointId = await insertEndpoint(
      mycologistId,
      mycologistConnectionId,
      "1003",
      "43",
    );
    // connection.provider = endpoint.provider alone would pass here since
    // both sides agree; only the literal chatwoot check should reject this.
    await sql`UPDATE integration_connection_endpoints
       SET provider = 'zendesk' WHERE id = ${endpointId}`;
    await sql`UPDATE integration_connections
       SET provider = 'zendesk' WHERE id = ${mycologistConnectionId}`;
    expect(await store.resolveEndpoint(mycologistId, endpointId)).toBeNull();
    await sql`UPDATE integration_connection_endpoints
       SET provider = 'chatwoot' WHERE id = ${endpointId}`;
    await sql`UPDATE integration_connections
       SET provider = 'chatwoot' WHERE id = ${mycologistConnectionId}`;
    expect(
      await store.resolveEndpoint(mycologistId, endpointId),
    ).not.toBeNull();
  });

  it("records a conversation read as an append-only receipt", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const endpointId = await insertEndpoint(
      sporeId,
      sporeConnectionId,
      "2001",
      "42",
    );
    const endpoint = await resolveEndpoint(store, sporeId, endpointId);
    const view = await store.recordConversationRead(
      conversationInput(endpoint),
    );
    expect(view.status).toBe("open");
    expect(view.embeddedMessageCount).toBe(3);
    expect(view.citedEvidenceId).not.toBeNull();
    const receipts = await sql`
      SELECT * FROM support_investigation_receipts
       WHERE application_id = ${sporeId} AND investigation_kind = 'conversation'`;
    expect(receipts).toHaveLength(1);
    expect(receipts[0]?.content_state).toBe("not_applicable");
    expect(receipts[0]?.evidence_id).toBe(view.citedEvidenceId);
    const evidence = await sql`
      SELECT * FROM evidence_records
       WHERE application_id = ${sporeId} AND id = ${view.citedEvidenceId}`;
    expect(evidence).toHaveLength(1);
    expect(evidence[0]?.content).toMatchObject({
      kind: "support_investigation_conversation",
      status: "open",
      embeddedMessageCount: 3,
    });
    const events = await sql`
      SELECT * FROM company_events
       WHERE application_id = ${sporeId}
         AND event_type = 'support.investigation.conversation_read'`;
    expect(events).toHaveLength(1);
  });

  it("replays a conversation receipt idempotently and rejects key reuse", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const endpointId = await insertEndpoint(
      sporeId,
      sporeConnectionId,
      "2010",
      "42",
    );
    const endpoint = await resolveEndpoint(store, sporeId, endpointId);
    const input = {
      ...conversationInput(endpoint),
      idempotencyKey: "conversation-replay-key-0001",
    };
    const first = await store.recordConversationRead(input);

    await expect(
      store.findConversationReceipt(
        endpoint,
        input.externalConversationId,
        input.idempotencyKey,
      ),
    ).resolves.toEqual(first);
    await expect(
      store.recordConversationRead({
        ...input,
        traceId: randomUUID(),
        snapshot: { ...input.snapshot, status: "resolved" },
      }),
    ).resolves.toEqual(first);
    await expect(
      store.findConversationReceipt(
        endpoint,
        "different-conversation",
        input.idempotencyKey,
      ),
    ).rejects.toBeInstanceOf(IdempotencyConflictError);

    const persisted = await sql<Array<{ count: string }>>`
      SELECT count(*) AS count
        FROM support_investigation_receipts
       WHERE application_id = ${sporeId}
         AND endpoint_id = ${endpointId}
         AND idempotency_key = ${input.idempotencyKey}`;
    expect(persisted[0]?.count).toBe("1");

    await sql`UPDATE integration_connection_endpoints
                 SET enabled = false
               WHERE id = ${endpointId}`;
    await expect(
      store.findConversationReceipt(
        endpoint,
        input.externalConversationId,
        input.idempotencyKey,
      ),
    ).rejects.toBeInstanceOf(SupportInvestigationEndpointStateError);
    await sql`UPDATE integration_connection_endpoints
                 SET enabled = true
               WHERE id = ${endpointId}`;
  });

  it("rejects an investigation once the endpoint is revoked mid-request", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const endpointId = await insertEndpoint(
      sporeId,
      sporeConnectionId,
      "2002",
      "42",
    );
    const endpoint = await resolveEndpoint(store, sporeId, endpointId);
    await sql`UPDATE integration_connection_endpoints
       SET enabled = false WHERE id = ${endpointId}`;
    await expect(
      store.recordConversationRead(conversationInput(endpoint)),
    ).rejects.toBeInstanceOf(SupportInvestigationEndpointStateError);
    await sql`UPDATE integration_connection_endpoints
       SET enabled = true WHERE id = ${endpointId}`;
  });

  it("rejects an investigation when the provider is rebound away from chatwoot mid-request", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const endpointId = await insertEndpoint(
      sporeId,
      sporeConnectionId,
      "2003",
      "42",
    );
    const endpoint = await resolveEndpoint(store, sporeId, endpointId);
    // Both rows still agree with each other, so a check that only compares
    // endpoint.provider to connection.provider would miss this rebind.
    await sql`UPDATE integration_connection_endpoints
       SET provider = 'zendesk' WHERE id = ${endpointId}`;
    await sql`UPDATE integration_connections
       SET provider = 'zendesk' WHERE id = ${sporeConnectionId}`;
    await expect(
      store.recordConversationRead(conversationInput(endpoint)),
    ).rejects.toBeInstanceOf(SupportInvestigationEndpointStateError);
    await sql`UPDATE integration_connection_endpoints
       SET provider = 'chatwoot' WHERE id = ${endpointId}`;
    await sql`UPDATE integration_connections
       SET provider = 'chatwoot' WHERE id = ${sporeConnectionId}`;
  });

  it("records the first message read as current evidence", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const endpointId = await insertEndpoint(
      sporeId,
      sporeConnectionId,
      "3001",
      "42",
    );
    const endpoint = await resolveEndpoint(store, sporeId, endpointId);
    const view = await store.recordMessageRead(messageInput(endpoint));
    expect(view.current).toBe(true);
    expect(view.citedEvidenceId).not.toBeNull();
    const state = await sql`
      SELECT * FROM support_investigation_message_state
       WHERE application_id = ${sporeId}
         AND provider_message_id = ${providerReference("message", "90210")}`;
    expect(state).toHaveLength(1);
    expect(state[0]?.evidence_id).toBe(view.citedEvidenceId);
  });

  it("replays message evidence idempotently with current state recomputed", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const endpointId = await insertEndpoint(
      sporeId,
      sporeConnectionId,
      "3011",
      "42",
    );
    const endpoint = await resolveEndpoint(store, sporeId, endpointId);
    const providerMessageId = providerReference("message", "90230");
    const input = {
      ...messageInput(endpoint, { providerMessageId }),
      idempotencyKey: "message-replay-key-000001",
      externalMessageId: "90230",
    };
    const first = await store.recordMessageRead(input);
    expect(first.current).toBe(true);

    await expect(
      store.findMessageReceipt(
        endpoint,
        input.externalConversationId,
        input.externalMessageId,
        input.idempotencyKey,
      ),
    ).resolves.toEqual(first);
    await expect(
      store.findMessageReceipt(
        endpoint,
        input.externalConversationId,
        "different-message",
        input.idempotencyKey,
      ),
    ).rejects.toBeInstanceOf(IdempotencyConflictError);

    await store.recordMessageRead(
      messageInput(endpoint, {
        providerMessageId,
        providerUpdatedAt: "2026-08-30T03:00:00.000Z",
        text: "newer [redacted-email]",
      }),
    );
    const replay = await store.recordMessageRead({
      ...input,
      traceId: randomUUID(),
    });
    expect(replay.citedEvidenceId).toBe(first.citedEvidenceId);
    expect(replay.current).toBe(false);

    const persisted = await sql<Array<{ count: string }>>`
      SELECT count(*) AS count
        FROM support_investigation_receipts
       WHERE application_id = ${sporeId}
         AND endpoint_id = ${endpointId}
         AND idempotency_key = ${input.idempotencyKey}`;
    expect(persisted[0]?.count).toBe("1");
  });

  it("projects a newer providerUpdatedAt read as the new current revision", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const endpointId = await insertEndpoint(
      sporeId,
      sporeConnectionId,
      "3002",
      "42",
    );
    const endpoint = await resolveEndpoint(store, sporeId, endpointId);
    const first = await store.recordMessageRead(
      messageInput(endpoint, {
        providerMessageId: providerReference("message", "90211"),
        providerUpdatedAt: "2026-08-30T00:00:00.000Z",
      }),
    );
    const second = await store.recordMessageRead(
      messageInput(endpoint, {
        providerMessageId: providerReference("message", "90211"),
        providerUpdatedAt: "2026-08-30T02:00:00.000Z",
        text: "edited [redacted-email]",
      }),
    );
    expect(first.current).toBe(true);
    expect(second.current).toBe(true);
    expect(second.citedEvidenceId).not.toBe(first.citedEvidenceId);
    const receipts = await sql<{ is_correction: boolean }[]>`
      SELECT is_correction FROM support_investigation_receipts
       WHERE application_id = ${sporeId}
         AND provider_message_id = ${providerReference("message", "90211")}
       ORDER BY created_at`;
    // is_correction flags a read that superseded a genuine prior current
    // revision; the first read has no prior state (not a correction), the
    // second read supersedes the first (a correction).
    expect(
      receipts.map((row: { is_correction: boolean }) => row.is_correction),
    ).toEqual([false, true]);
  });

  it("never lets a stale read become current", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const endpointId = await insertEndpoint(
      sporeId,
      sporeConnectionId,
      "3003",
      "42",
    );
    const endpoint = await resolveEndpoint(store, sporeId, endpointId);
    const providerMessageId = providerReference("message", "90212");
    const current = await store.recordMessageRead(
      messageInput(endpoint, {
        providerMessageId,
        providerUpdatedAt: "2026-08-30T02:00:00.000Z",
      }),
    );
    const stale = await store.recordMessageRead(
      messageInput(endpoint, {
        providerMessageId,
        providerUpdatedAt: "2026-08-30T00:00:00.000Z",
        text: "stale [redacted-email]",
      }),
    );
    expect(current.current).toBe(true);
    expect(stale.current).toBe(false);
    const state = await sql`
      SELECT evidence_id FROM support_investigation_message_state
       WHERE application_id = ${sporeId} AND provider_message_id = ${providerMessageId}`;
    expect(state[0]?.evidence_id).toBe(current.citedEvidenceId);
    // The stale read's own (never-persisted) snapshot text must never leak
    // into the response: the citation and the response body must describe
    // the same (current) evidence, not the discarded stale observation.
    expect(stale.citedEvidenceId).toBe(current.citedEvidenceId);
    expect(stale.excerpt).toBe(current.excerpt);
    expect(stale.excerpt).not.toBe("stale [redacted-email]");
    expect(stale.providerUpdatedAt).toBe(current.providerUpdatedAt);
  });

  it("caps a stale read's receipt retention to its cited evidence's own expiry", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const endpointId = await insertEndpoint(
      sporeId,
      sporeConnectionId,
      "3014",
      "42",
    );
    const endpoint = await resolveEndpoint(store, sporeId, endpointId);
    const providerMessageId = providerReference("message", "90220");
    const current = await store.recordMessageRead(
      messageInput(endpoint, {
        providerMessageId,
        providerUpdatedAt: "2026-08-30T02:00:00.000Z",
      }),
    );
    // Simulate the cited evidence being close to its own expiry, well before
    // the full retention window a brand-new receipt would otherwise get.
    const nearExpiry = new Date(Date.now() + 60 * 60 * 1_000);
    await sql`UPDATE evidence_records
       SET expires_at = ${nearExpiry}
       WHERE application_id = ${sporeId} AND id = ${current.citedEvidenceId}`;
    const stale = await store.recordMessageRead(
      messageInput(endpoint, {
        providerMessageId,
        providerUpdatedAt: "2026-08-30T00:00:00.000Z",
      }),
    );
    expect(stale.current).toBe(false);
    expect(stale.citedEvidenceId).toBe(current.citedEvidenceId);
    // Both the original and the stale read share the same fixture
    // requestedAt, so identify the stale read's own receipt by its
    // (capped, earlier) retention_deadline rather than insertion order.
    const [receipt] = await sql<Array<{ retention_deadline: Date }>>`
      SELECT retention_deadline FROM support_investigation_receipts
       WHERE application_id = ${sporeId}
         AND provider_message_id = ${providerMessageId}
       ORDER BY retention_deadline ASC
       LIMIT 1`;
    // The receipt must never outlive the evidence it cites, or purging the
    // evidence would leave an active receipt whose citation canonical
    // hydration can no longer resolve.
    expect(receipt?.retention_deadline.getTime()).toBe(nearExpiry.getTime());
  });

  it("breaks an equal-timestamp conflict deterministically on content digest", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const endpointId = await insertEndpoint(
      sporeId,
      sporeConnectionId,
      "3004",
      "42",
    );
    const endpoint = await resolveEndpoint(store, sporeId, endpointId);
    const providerMessageId = providerReference("message", "90213");
    const sameTimestamp = "2026-08-30T05:00:00.000Z";
    const first = await store.recordMessageRead(
      messageInput(endpoint, {
        providerMessageId,
        providerUpdatedAt: sameTimestamp,
        text: "alpha [redacted-email]",
      }),
    );
    const second = await store.recordMessageRead(
      messageInput(endpoint, {
        providerMessageId,
        providerUpdatedAt: sameTimestamp,
        text: "beta [redacted-email]",
      }),
    );
    // The tie-break is deterministic (higher content digest wins). The first
    // read always becomes current (nothing preceded it); the second read
    // becomes current only if its digest is higher, in which case it gets
    // its own evidence, otherwise it cites the first read's evidence instead
    // of creating a new (never-current) evidence record.
    expect(first.current).toBe(true);
    if (second.current) {
      expect(second.citedEvidenceId).not.toBe(first.citedEvidenceId);
      expect(second.excerpt).toBe("beta [redacted-email]");
    } else {
      expect(second.citedEvidenceId).toBe(first.citedEvidenceId);
      // The losing side of the tie-break must describe the evidence it
      // actually cites (the winner's), not its own discarded observation.
      expect(second.excerpt).toBe(first.excerpt);
      expect(second.excerpt).not.toBe("beta [redacted-email]");
    }
    const state = await sql`
      SELECT evidence_id FROM support_investigation_message_state
       WHERE application_id = ${sporeId} AND provider_message_id = ${providerMessageId}`;
    expect(state[0]?.evidence_id).toBe(
      second.current ? second.citedEvidenceId : first.citedEvidenceId,
    );
  });

  it("re-reading unchanged content across an endpoint revision bump does not flip the tie-break", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const endpointId = await insertEndpoint(
      sporeId,
      sporeConnectionId,
      "3015",
      "42",
    );
    const endpoint = await resolveEndpoint(store, sporeId, endpointId);
    const providerMessageId = providerReference("message", "90221");
    const sameTimestamp = "2026-08-30T06:00:00.000Z";
    const first = await store.recordMessageRead(
      messageInput(endpoint, {
        providerMessageId,
        providerUpdatedAt: sameTimestamp,
      }),
    );
    expect(first.current).toBe(true);

    await sql`UPDATE integration_connection_endpoints
       SET revision = revision + 1
       WHERE id = ${endpointId}`;
    const rotatedEndpoint = await resolveEndpoint(store, sporeId, endpointId);
    expect(rotatedEndpoint.revision).toBe(endpoint.revision + 1);

    // Same message content, same timestamp, only the endpoint's own revision
    // changed: the tie-break comparison must ignore endpointId/endpointRevision,
    // so this re-read stays a non-current duplicate citing the first evidence
    // rather than nondeterministically flipping current based on which
    // endpoint revision happened to perform the read.
    const second = await store.recordMessageRead(
      messageInput(rotatedEndpoint, {
        providerMessageId,
        providerUpdatedAt: sameTimestamp,
      }),
    );
    expect(second.current).toBe(false);
    expect(second.citedEvidenceId).toBe(first.citedEvidenceId);
  });

  it("rejects a message investigation once the connection secret is rotated mid-request", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const endpointId = await insertEndpoint(
      sporeId,
      sporeConnectionId,
      "3007",
      "42",
    );
    const endpoint = await resolveEndpoint(store, sporeId, endpointId);
    await sql`UPDATE integration_connections
       SET secret_ref = 'CHATWOOT_API_TOKEN_ROTATED'
       WHERE id = ${sporeConnectionId}`;
    await expect(
      store.recordMessageRead(messageInput(endpoint)),
    ).rejects.toBeInstanceOf(SupportInvestigationEndpointStateError);
    await sql`UPDATE integration_connections
       SET secret_ref = 'CHATWOOT_API_TOKEN' WHERE id = ${sporeConnectionId}`;
  });

  it("isolates message state across accounts that share a raw provider message id", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const sporeEndpointId = await insertEndpoint(
      sporeId,
      sporeConnectionId,
      "3008",
      "42",
    );
    const mycologistEndpointId = await insertEndpoint(
      mycologistId,
      mycologistConnectionId,
      "3008",
      "43",
    );
    const sporeEndpoint = await resolveEndpoint(
      store,
      sporeId,
      sporeEndpointId,
    );
    const mycologistEndpoint = await resolveEndpoint(
      store,
      mycologistId,
      mycologistEndpointId,
    );
    // Both endpoints observe the same raw Chatwoot message id, so they hash
    // to the same provider_message_id; only external_account_id keeps their
    // current-state rows from colliding.
    const providerMessageId = providerReference("message", "shared-id");
    const sporeView = await store.recordMessageRead(
      messageInput(sporeEndpoint, {
        providerMessageId,
        text: "spore account message [redacted-email]",
      }),
    );
    const mycologistView = await store.recordMessageRead(
      messageInput(mycologistEndpoint, {
        providerMessageId,
        text: "mycologist account message [redacted-email]",
      }),
    );
    expect(sporeView.current).toBe(true);
    expect(mycologistView.current).toBe(true);
    expect(sporeView.citedEvidenceId).not.toBe(mycologistView.citedEvidenceId);
    const states = await sql`
      SELECT external_account_id, evidence_id
        FROM support_investigation_message_state
       WHERE provider_message_id = ${providerMessageId}
       ORDER BY external_account_id`;
    expect(states).toHaveLength(2);
  });

  it("rejects a message snapshot with no providerUpdatedAt", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const endpointId = await insertEndpoint(
      sporeId,
      sporeConnectionId,
      "3009",
      "42",
    );
    const endpoint = await resolveEndpoint(store, sporeId, endpointId);
    await expect(
      store.recordMessageRead(
        messageInput(endpoint, {
          providerMessageId: providerReference("message", "90215"),
          providerUpdatedAt: null,
        }),
      ),
    ).rejects.toBeInstanceOf(SupportInvestigationMalformedSnapshotError);
  });

  it("rejects a message investigation once the endpoint is revoked mid-request", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const endpointId = await insertEndpoint(
      sporeId,
      sporeConnectionId,
      "3005",
      "42",
    );
    const endpoint = await resolveEndpoint(store, sporeId, endpointId);
    await sql`UPDATE integration_connections
       SET enabled = false WHERE id = ${sporeConnectionId}`;
    await expect(
      store.recordMessageRead(messageInput(endpoint)),
    ).rejects.toBeInstanceOf(SupportInvestigationEndpointStateError);
    await sql`UPDATE integration_connections
       SET enabled = true WHERE id = ${sporeConnectionId}`;
  });

  it("tombstones expired receipts without deleting evidence", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const endpointId = await insertEndpoint(
      sporeId,
      sporeConnectionId,
      "3006",
      "42",
    );
    const endpoint = await resolveEndpoint(store, sporeId, endpointId);
    const providerMessageId = providerReference("message", "90214");
    const view = await store.recordMessageRead(
      messageInput(endpoint, { providerMessageId }),
    );
    const receiptBefore = await sql`
      SELECT id FROM support_investigation_receipts
       WHERE evidence_id = ${view.citedEvidenceId}`;
    const receiptId = receiptBefore[0]?.id as string;
    await sql`UPDATE support_investigation_receipts
       SET retention_deadline = clock_timestamp() - interval '1 second'
       WHERE id = ${receiptId}`;
    const purged = await store.purgeExpiredReceipts();
    expect(purged).toBeGreaterThanOrEqual(1);
    const receipt = await sql`
      SELECT expired_at, evidence_id, requested_by, trace_id,
             provider_conversation_id, provider_message_id, reason_code
        FROM support_investigation_receipts
       WHERE id = ${receiptId}`;
    // Once expired, only a non-sensitive tombstone survives: the hashed
    // provider references, requesting operator, and evidence linkage are
    // redacted so they cannot be recovered from an expired receipt.
    expect(receipt[0]?.expired_at).not.toBeNull();
    expect(receipt[0]?.evidence_id).toBeNull();
    expect(receipt[0]?.requested_by).toBeNull();
    expect(receipt[0]?.trace_id).toBeNull();
    expect(receipt[0]?.provider_conversation_id).toBeNull();
    expect(receipt[0]?.provider_message_id).toBeNull();
    const evidence = await sql`
      SELECT * FROM evidence_records WHERE id = ${view.citedEvidenceId}`;
    expect(evidence).toHaveLength(1);
  });

  it("deletes current-state rows once their cited evidence expires", async () => {
    const store = new PostgresSupportInvestigationStore(sql);
    const endpointId = await insertEndpoint(
      sporeId,
      sporeConnectionId,
      "3010",
      "42",
    );
    const endpoint = await resolveEndpoint(store, sporeId, endpointId);
    const providerMessageId = providerReference("message", "90215");
    const view = await store.recordMessageRead(
      messageInput(endpoint, { providerMessageId }),
    );
    const stateBefore = await sql`
      SELECT 1 FROM support_investigation_message_state
       WHERE application_id = ${sporeId} AND provider_message_id = ${providerMessageId}`;
    expect(stateBefore).toHaveLength(1);
    // The current-state row is keyed on the hashed provider ids themselves,
    // so it cannot be redacted to a tombstone; it is deleted outright once
    // the evidence it cites has expired, since that evidence is already
    // excluded from current-state lookups (see recordMessageReadInTransaction).
    await sql`UPDATE evidence_records
       SET expires_at = clock_timestamp() - interval '1 second'
       WHERE id = ${view.citedEvidenceId}`;
    await store.purgeExpiredReceipts();
    const stateAfter = await sql`
      SELECT 1 FROM support_investigation_message_state
       WHERE application_id = ${sporeId} AND provider_message_id = ${providerMessageId}`;
    expect(stateAfter).toHaveLength(0);
  });

  it(
    chatwootProvider + " provider is the only supported investigation provider",
    () => {
      expect(chatwootProvider).toBe("chatwoot");
    },
  );
}
