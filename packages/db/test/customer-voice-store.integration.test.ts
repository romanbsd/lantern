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

const databaseUrl = process.env.TEST_DATABASE_URL;

if (!databaseUrl) {
  describe.skip("customer voice PostgreSQL integration", () => {
    it("requires TEST_DATABASE_URL", () => expect(databaseUrl).toBeUndefined());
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

  function state(
    id: string,
    updatedAt: string,
    lifecycle: "active" | "deleted",
    text: string | null,
  ) {
    const content = {
      kind: "customer_voice",
      schemaVersion: "1.0.0",
      sourceKind: "app_review",
      provider: "google-play-console",
      externalKeySha256: "a".repeat(64),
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
      externalKeySha256: "a".repeat(64),
      evidence,
      lifecycle,
      sourceUpdatedAt: updatedAt,
      seenAt: "2026-09-04T06:00:00Z",
    } as const;
  }
}
