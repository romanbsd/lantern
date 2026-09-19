import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import {
  parseCompanyDefinition,
  type CollectionCursor,
  type Evidence,
} from "@lantern/company-model";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  canonicalSha256,
  PostgresCustomerVoiceStore,
  PostgresEvidenceStore,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("customer voice PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_voice_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "61616161-6161-4161-8161-616161616161";
  const connectionId = "62626262-6262-4262-8262-626262626262";
  let sql: ReturnType<typeof postgres>;
  let store: PostgresCustomerVoiceStore;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      const directory = new URL("../migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await sql.unsafe(source);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651987)");
    }
    await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${applicationId}, ${companyId}, 'voice-app', 'Voice App', 'active', 1000000)`;
    await sql`INSERT INTO integration_connections
      (id, company_id, application_id, scope, provider, display_name, capabilities,
       granted_scopes, account_identity, manifest_revision, created_by)
      VALUES (${connectionId}, ${companyId}, ${applicationId}, 'application',
       'google-play-console', 'Voice fixture', '["evidence.collect.customer_voice"]',
       '["https://www.googleapis.com/auth/androidpublisher"]',
       'applications/com.example.voice', 'v1', 'test')`;
    store = new PostgresCustomerVoiceStore(sql);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("keeps immutable corrections but exposes only the active current version to models", async () => {
    const first = state(
      "63636363-6363-4363-8363-636363636363",
      "2026-09-01T00:00:00Z",
      "active",
      "First safe summary",
    );
    await expect(store.recordItem(first)).resolves.toBe("created");
    await expect(
      store.recordItem({ ...first, seenAt: "2026-09-04T07:00:00Z" }),
    ).resolves.toBe("unchanged");
    await expect(
      store.recordItem(
        state(
          "64646464-6464-4464-8464-646464646464",
          "2026-08-31T00:00:00Z",
          "active",
          "Stale version",
        ),
      ),
    ).resolves.toBe("stale");
    await expect(
      store.recordItem(
        state(
          "65656565-6565-4565-8565-656565656565",
          "2026-09-02T00:00:00Z",
          "active",
          "Corrected safe summary",
        ),
      ),
    ).resolves.toBe("updated");
    await expect(
      store.recordItem(
        state(
          "66666666-6666-4666-8666-666666666666",
          "2026-09-03T00:00:00Z",
          "deleted",
          null,
        ),
      ),
    ).resolves.toBe("updated");

    const evidence = new PostgresEvidenceStore(sql);
    expect(await evidence.list(applicationId)).toHaveLength(4);
    expect(await evidence.listForModel(applicationId)).toEqual([]);
  });

  it("uses the shared durable collection cursor", async () => {
    const checkpoint = { nextPageToken: "next-page" };
    const cursor = parseCompanyDefinition<CollectionCursor>(
      "CollectionCursor",
      {
        id: "68686868-6868-4868-8868-686868686868",
        type: "collection_cursor",
        schemaVersion: "1.0.0",
        companyId,
        applicationId,
        createdAt: "2026-09-04T06:00:00Z",
        createdBy: { kind: "service", id: "test" },
        traceId: "69696969-6969-4969-8969-696969696969",
        causationId: null,
        correlationId: null,
        provenance: [],
        provider: "google-play-console",
        stream: "customer_voice.app_reviews.fixture",
        cursor: checkpoint,
        cursorSha256: canonicalSha256(checkpoint),
        watermarkAt: "2026-09-03T00:00:00Z",
        lastAttemptAt: "2026-09-04T06:00:00Z",
        lastSuccessAt: "2026-09-04T06:00:00Z",
        freshUntil: "2026-09-05T06:00:00Z",
        status: "healthy",
        errorCode: null,
        errorMessage: null,
        updatedAt: "2026-09-04T06:00:00Z",
        version: 1,
      },
    );
    await expect(store.recordCollectionSuccess(cursor)).resolves.toMatchObject({
      version: 1,
      cursor: checkpoint,
    });
    await expect(
      store.getCursor(
        applicationId,
        "google-play-console",
        "customer_voice.app_reviews.fixture",
      ),
    ).resolves.toMatchObject({
      cursor: checkpoint,
      watermarkAt: "2026-09-03T00:00:00.000Z",
    });
  });

  it("applies privacy tombstones, invalidates linked memory, and prevents resurrection", async () => {
    const evidenceId = "71717171-7171-4171-8171-717171717171";
    const memoryId = "72727272-7272-4272-8272-727272727272";
    const companyMemoryId = "76767676-7676-4676-8676-767676767676";
    const requestId = "73737373-7373-4373-8373-737373737373";
    const hash = "b".repeat(64);
    await store.recordItem(
      state(
        evidenceId,
        "2026-09-04T08:00:00Z",
        "active",
        "Privacy-sensitive feedback",
        hash,
      ),
    );
    await sql`INSERT INTO memory_records (
      id, company_id, application_id, memory_class, scope, scope_id, sensitivity,
      content, confidence, valid_from, evidence_ids, trace_id,
      created_by_kind, created_by_id
    ) VALUES (
      ${memoryId}, ${companyId}, ${applicationId}, 'semantic', 'application',
      ${applicationId}, 'internal', 'Derived customer insight', 0.8,
      '2026-09-04T08:00:00Z', ${sql.array([evidenceId])}::uuid[],
      '74747474-7474-4474-8474-747474747474', 'agent', 'test'
    )`;
    await sql`INSERT INTO memory_evidence (memory_id, evidence_id)
      VALUES (${memoryId}, ${evidenceId})`;
    await sql`INSERT INTO memory_records (
      id, company_id, application_id, memory_class, scope, scope_id, sensitivity,
      content, confidence, valid_from, evidence_ids, trace_id,
      created_by_kind, created_by_id
    ) VALUES (
      ${companyMemoryId}, ${companyId}, NULL, 'semantic', 'company', NULL,
      'internal', 'Derived company pattern', 0.7, '2026-09-04T08:00:00Z',
      ${sql.array([evidenceId])}::uuid[],
      '77777777-7777-4777-8777-777777777777', 'agent', 'test'
    )`;
    await sql`INSERT INTO memory_evidence (memory_id, evidence_id)
      VALUES (${companyMemoryId}, ${evidenceId})`;

    const input = {
      companyId,
      applicationId,
      request: {
        requestId,
        evidenceId,
        action: "redact" as const,
        reason: "Customer requested suppression",
      },
      requestedBy: "payload-user:7",
      requestedAt: "2026-09-04T09:00:00Z",
    };
    const applied = await store.requestPrivacyAction(input);
    expect(applied).toMatchObject({
      requestId,
      evidenceId,
      action: "redact",
      invalidatedMemoryCount: 2,
    });
    expect(await store.requestPrivacyAction(input)).toEqual(applied);

    const [item] = await sql<
      Array<{ lifecycle: string; current_evidence_id: string }>
    >`SELECT lifecycle, current_evidence_id FROM customer_voice_items
       WHERE application_id = ${applicationId} AND external_key_sha256 = ${hash}`;
    expect(item).toEqual({
      lifecycle: "redacted",
      current_evidence_id: applied.tombstoneEvidenceId,
    });
    const evidence = new PostgresEvidenceStore(sql);
    expect(await evidence.get(applicationId, evidenceId)).not.toBeNull();
    expect(
      (await evidence.get(applicationId, applied.tombstoneEvidenceId))?.content,
    ).toMatchObject({ lifecycle: "redacted", text: null, rating: null });
    expect(await evidence.listForModel(applicationId)).toEqual([]);
    const memories = await sql<
      Array<{ invalidated_at: Date | null; invalidation_reason: string | null }>
    >`SELECT invalidated_at, invalidation_reason FROM memory_records
       WHERE id IN (${memoryId}, ${companyMemoryId}) ORDER BY id`;
    expect(memories).toHaveLength(2);
    expect(memories.every((memory) => memory.invalidated_at !== null)).toBe(
      true,
    );
    expect(
      memories.every(
        (memory) =>
          memory.invalidation_reason === "customer_voice_privacy:redact",
      ),
    ).toBe(true);
    const outbox = await sql<Array<{ operation: string }>>`
      SELECT operation FROM memory_outbox
       WHERE memory_id IN (${memoryId}, ${companyMemoryId}) ORDER BY memory_id`;
    expect(outbox).toEqual([
      { operation: "invalidate" },
      { operation: "invalidate" },
    ]);

    await expect(
      store.recordItem(
        state(
          "75757575-7575-4575-8575-757575757575",
          "2026-09-05T08:00:00Z",
          "active",
          "A later upstream copy",
          hash,
        ),
      ),
    ).resolves.toBe("suppressed");
    await expect(
      evidence.get(applicationId, "75757575-7575-4575-8575-757575757575"),
    ).resolves.toBeNull();
  });

  function state(
    id: string,
    updatedAt: string,
    lifecycle: "active" | "deleted",
    text: string | null,
    externalKeySha256 = "a".repeat(64),
  ) {
    const content = {
      kind: "customer_voice",
      schemaVersion: "1.0.0",
      sourceKind: "app_review",
      provider: "google-play-console",
      externalKeySha256,
      lifecycle,
      rating: lifecycle === "active" ? 4 : null,
      locale: lifecycle === "active" ? "en" : null,
      text,
      redactions: {},
      untrusted: true,
    };
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: "2026-09-04T06:00:00Z",
      createdBy: { kind: "service", id: "test" },
      traceId: "67676767-6767-4767-8767-676767676767",
      causationId: null,
      correlationId: null,
      provenance: [],
      source: "customer_voice:google-play-console:app_review",
      observedAt: updatedAt,
      content,
      contentSha256: canonicalSha256(content),
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });
    return {
      companyId,
      applicationId,
      provider: "google-play-console",
      stream: "customer_voice.app_reviews.fixture",
      connectionId,
      externalKeySha256,
      evidence,
      lifecycle,
      sourceUpdatedAt: updatedAt,
      seenAt: "2026-09-04T06:00:00Z",
    } as const;
  }
}
