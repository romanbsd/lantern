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
  PostgresEvidenceStore,
  PostgresSocialListeningStore,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("social listening PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_social_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "61616161-6161-4161-8161-616161616161";
  const otherApplicationId = "63636363-6363-4363-8363-636363636363";
  const connectionId = "62626262-6262-4262-8262-626262626262";
  let sql: ReturnType<typeof postgres>;
  let store: PostgresSocialListeningStore;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql.unsafe("SELECT pg_advisory_lock(724651988)");
    try {
      const directory = new URL("../migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await sql.unsafe(source);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651988)");
    }
    await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${applicationId}, ${companyId}, 'social-app', 'Social App', 'active', 1000000)`;
    await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${otherApplicationId}, ${companyId}, 'other-app', 'Other App', 'active', 1000000)`;
    await sql`INSERT INTO integration_connections
      (id, company_id, application_id, scope, provider, display_name, capabilities,
       granted_scopes, account_identity, manifest_revision, created_by)
      VALUES (${connectionId}, ${companyId}, ${applicationId}, 'application',
       'mastodon', 'Mastodon fixture', '["evidence.collect.social_listening.mastodon_mentions"]',
       '["read:notifications"]', 'mastodon://mastodon.social/accounts/1', 'mastodon@1.0.0', 'test')`;
    store = new PostgresSocialListeningStore(sql);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("keeps immutable receipts, applies additive corrections in timestamp order, and rejects an out-of-order regression", async () => {
    const hash = "a".repeat(64);
    const first = mention({
      evidenceId: "64646464-6464-4464-8464-646464646464",
      updatedAt: "2026-09-01T00:00:00Z",
      lifecycle: "active",
      text: "First mention",
      externalKeySha256: hash,
    });
    await expect(store.recordMention(first)).resolves.toBe("created");
    await expect(
      store.recordMention({ ...first, seenAt: "2026-09-01T01:00:00Z" }),
    ).resolves.toBe("unchanged");
    await expect(
      store.recordMention(
        mention({
          evidenceId: "65656565-6565-4565-8565-656565656565",
          updatedAt: "2026-08-31T00:00:00Z",
          lifecycle: "active",
          text: "Replayed stale page",
          externalKeySha256: hash,
        }),
      ),
    ).resolves.toBe("stale");
    await expect(
      store.recordMention(
        mention({
          evidenceId: "66666666-6666-4666-8666-666666666666",
          updatedAt: "2026-09-02T00:00:00Z",
          lifecycle: "active",
          text: "Edited mention",
          externalKeySha256: hash,
        }),
      ),
    ).resolves.toBe("updated");
    await expect(
      store.recordMention(
        mention({
          evidenceId: "67676767-6767-4767-8767-676767676767",
          updatedAt: "2026-09-03T00:00:00Z",
          lifecycle: "deleted",
          text: null,
          externalKeySha256: hash,
        }),
      ),
    ).resolves.toBe("updated");

    const evidence = new PostgresEvidenceStore(sql);
    expect(await evidence.list(applicationId)).toHaveLength(4);
    expect(await evidence.listForModel(applicationId)).toEqual([]);

    const [row] = await store.listMentions(applicationId, {
      includeDeleted: true,
    });
    expect(row).toMatchObject({ lifecycle: "deleted" });
    expect(await store.listMentions(applicationId)).toEqual([]);
  });

  it("scopes mentions to their own application", async () => {
    await store.recordMention(
      mention({
        evidenceId: "68686868-6868-4868-8868-686868686868",
        updatedAt: "2026-09-01T00:00:00Z",
        lifecycle: "active",
        text: "App-scoped mention",
        externalKeySha256: "b".repeat(64),
      }),
    );
    const others = await store.listMentions(otherApplicationId);
    expect(others).toEqual([]);
    const own = await store.listMentions(applicationId);
    expect(own.some((row) => row.externalKeySha256 === "b".repeat(64))).toBe(
      true,
    );
  });

  it("uses the shared durable collection cursor", async () => {
    const checkpoint = { maxId: "999" };
    const cursor = parseCompanyDefinition<CollectionCursor>(
      "CollectionCursor",
      {
        id: "69696969-6969-4969-8969-696969696969",
        type: "collection_cursor",
        schemaVersion: "1.0.0",
        companyId,
        applicationId,
        createdAt: "2026-09-04T06:00:00Z",
        createdBy: { kind: "service", id: "test" },
        traceId: "70707070-7070-4070-8070-707070707070",
        causationId: null,
        correlationId: null,
        provenance: [],
        provider: "mastodon",
        stream: "social_listening.mastodon_mentions.fixture",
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
        "mastodon",
        "social_listening.mastodon_mentions.fixture",
      ),
    ).resolves.toMatchObject({ cursor: checkpoint });
  });

  function mention(input: {
    evidenceId: string;
    updatedAt: string;
    lifecycle: "active" | "deleted";
    text: string | null;
    externalKeySha256: string;
  }) {
    const content = {
      kind: "social_listening_mention",
      schemaVersion: "1.0.0",
      provider: "mastodon",
      externalKeySha256: input.externalKeySha256,
      lifecycle: input.lifecycle,
      visibility: input.lifecycle === "active" ? ("public" as const) : null,
      sourceUrl:
        input.lifecycle === "active" ? "https://mastodon.social/@fan/1" : null,
      remoteId: input.lifecycle === "active" ? "1" : null,
      threadId: null,
      authorHandle: input.lifecycle === "active" ? "fan@mastodon.social" : null,
      text: input.text,
      escalation: { crisis: false, privacy: false, security: false },
      untrusted: true,
    };
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: input.evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: "2026-09-04T06:00:00Z",
      createdBy: { kind: "service", id: "test" },
      traceId: "71717171-7171-4171-8171-717171717171",
      causationId: null,
      correlationId: null,
      provenance: [],
      source: "social_listening:mastodon_mention",
      observedAt: input.updatedAt,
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
      provider: "mastodon",
      connectionId,
      externalKeySha256: input.externalKeySha256,
      evidence,
      lifecycle: input.lifecycle,
      sourceUpdatedAt: input.updatedAt,
      seenAt: "2026-09-04T06:00:00Z",
    } as const;
  }
}
