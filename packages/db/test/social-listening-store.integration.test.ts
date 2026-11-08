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
  EvidenceDigestMismatchError,
  PostgresEvidenceStore,
  PostgresSocialListeningStore,
  SocialListeningProjectionError,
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
  const otherCompanyId = "a1a1a1a1-a1a1-41a1-81a1-a1a1a1a1a1a1";
  const applicationId = "61616161-6161-4161-8161-616161616161";
  const otherApplicationId = "63636363-6363-4363-8363-636363636363";
  const projectionApplicationId = "83838383-8383-4383-8383-838383838383";
  const malformedApplicationId = "85858585-8585-4585-8585-858585858585";
  const otherCompanyApplicationId = "a2a2a2a2-a2a2-42a2-82a2-a2a2a2a2a2a2";
  const connectionId = "62626262-6262-4262-8262-626262626262";
  const otherApplicationConnectionId = "c1c1c1c1-c1c1-41c1-81c1-c1c1c1c1c1c1";
  const otherCompanyConnectionId = "c2c2c2c2-c2c2-42c2-82c2-c2c2c2c2c2c2";
  const projectionConnectionId = "84848484-8484-4484-8484-848484848484";
  const malformedConnectionId = "86868686-8686-4686-8686-868686868686";
  const publicForumConnectionId = "87878787-8787-4787-8787-878787878787";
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
    await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${projectionApplicationId}, ${companyId}, 'projection-app', 'Projection App', 'active', 1000000)`;
    await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${malformedApplicationId}, ${companyId}, 'malformed-app', 'Malformed App', 'active', 1000000)`;
    await sql`INSERT INTO companies (id, slug, name, status)
      VALUES (${otherCompanyId}, 'other-company', 'Other Company', 'active')`;
    await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${otherCompanyApplicationId}, ${otherCompanyId}, 'other-company-app', 'Other Company App', 'active', 1000000)`;
    await sql`INSERT INTO integration_connections
      (id, company_id, application_id, scope, provider, display_name, capabilities,
       granted_scopes, account_identity, manifest_revision, created_by)
      VALUES (${connectionId}, ${companyId}, ${applicationId}, 'application',
       'mastodon', 'Mastodon fixture', '["evidence.collect.social_listening.mastodon_mentions"]',
       '["read:notifications"]', 'mastodon://mastodon.social/accounts/1', 'mastodon@1.0.0', 'test')`;
    await sql`INSERT INTO integration_connections
(id, company_id, application_id, scope, provider, display_name, capabilities,
granted_scopes, account_identity, manifest_revision, created_by)
VALUES (${publicForumConnectionId}, ${companyId}, ${applicationId}, 'application',
'public-forum', 'Permies public forum fixture', '["marketing.scout"]',
'["public_forum.read"]', 'https://permies.com', 'permies-public-read-2026-11-08-v1', 'test')`;
    for (const [id, appId, ownerId] of [
      [otherApplicationConnectionId, otherApplicationId, companyId],
      [otherCompanyConnectionId, otherCompanyApplicationId, otherCompanyId],
      [projectionConnectionId, projectionApplicationId, companyId],
      [malformedConnectionId, malformedApplicationId, companyId],
    ] as const) {
      await sql`INSERT INTO integration_connections
        (id, company_id, application_id, scope, provider, display_name, capabilities,
         granted_scopes, account_identity, manifest_revision, created_by)
        VALUES (${id}, ${ownerId}, ${appId}, 'application',
         'mastodon', 'Mastodon fixture', '["evidence.collect.social_listening.mastodon_mentions"]',
         '["read:notifications"]', 'mastodon://mastodon.social/accounts/1', 'mastodon@1.0.0', 'test')`;
    }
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
    const currentOperatorMentions =
      await store.listOperatorMentions(applicationId);
    expect(currentOperatorMentions).toHaveLength(1);
    expect(currentOperatorMentions[0]).toMatchObject({
      evidenceId: "66666666-6666-4666-8666-666666666666",
      lifecycle: "active",
      content: { text: "Edited mention", visibility: "public" },
    });
    expect(Object.keys(currentOperatorMentions[0]!.content).sort()).toEqual(
      [
        "authorHandle",
        "escalation",
        "kind",
        "lifecycle",
        "provider",
        "remoteId",
        "schemaVersion",
        "sourceUrl",
        "text",
        "threadId",
        "untrusted",
        "visibility",
      ].sort(),
    );
    expect(JSON.stringify(currentOperatorMentions)).not.toContain(hash);
    expect(currentOperatorMentions[0]).not.toHaveProperty("externalKeySha256");
    expect(currentOperatorMentions[0]?.content).not.toHaveProperty(
      "externalKeySha256",
    );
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
    expect(await store.listOperatorMentions(applicationId)).toEqual([]);
  });

  it("serializes public discussion identity and preserves only current normalized evidence", async () => {
    const key = "c".repeat(64);
    const normalizedDigest = "d".repeat(64);
    const first = publicDiscussionMention({
      evidenceId: "90909090-9090-4090-8090-909090909090",
      externalKeySha256: key,
      normalizedContentSha256: normalizedDigest,
      capturedAt: "2026-09-05T00:00:00.000Z",
      query: "shiitake on sawdust",
      sourceRevision: "authority-v1",
      excerpt: "The block produced a flush outdoors.",
    });
    await expect(store.recordMention(first)).resolves.toBe("created");
    const initial = await store.getMentionEvidenceState(
      applicationId,
      "public-forum",
      key,
    );
    expect(initial).toMatchObject({
      evidenceId: first.evidence.id,
      lifecycle: "active",
      content: { normalizedContentSha256: normalizedDigest },
    });

    const evidenceStore = new PostgresEvidenceStore(sql);
    const unchanged = publicDiscussionMention({
      evidenceId: "91919191-9191-4191-8191-919191919191",
      externalKeySha256: key,
      normalizedContentSha256: normalizedDigest,
      capturedAt: "2026-09-05T06:00:00.000Z",
      query: "outdoor shiitake blocks",
      sourceRevision: "authority-v2",
      excerpt: "The block produced a flush outdoors.",
    });
    await expect(store.recordMention(unchanged)).resolves.toBe("unchanged");
    expect(
      await store.getMentionEvidenceState(applicationId, "public-forum", key),
    ).toMatchObject({
      evidenceId: first.evidence.id,
      sourceUpdatedAt: "2026-09-05T00:00:00.000Z",
      lastSeenAt: "2026-09-05T06:00:00.000Z",
    });
    expect(
      (await evidenceStore.listForModel(applicationId)).map((row) => row.id),
    ).toContain(first.evidence.id);
    expect(
      await evidenceStore.get(applicationId, unchanged.evidence.id),
    ).toBeNull();

    const correction = publicDiscussionMention({
      evidenceId: "92929292-9292-4292-8292-929292929292",
      externalKeySha256: key,
      normalizedContentSha256: "e".repeat(64),
      capturedAt: "2026-09-06T00:00:00.000Z",
      query: "shiitake blocks outdoors",
      sourceRevision: "authority-v2",
      excerpt: "The block produced a second flush after resting.",
    });
    await expect(store.recordMention(correction)).resolves.toBe("updated");
    expect(
      await store.getMentionEvidenceState(applicationId, "public-forum", key),
    ).toMatchObject({
      evidenceId: correction.evidence.id,
      content: { normalizedContentSha256: "e".repeat(64) },
    });
    const modelEvidenceIds = (
      await evidenceStore.listForModel(applicationId)
    ).map((row) => row.id);
    expect(modelEvidenceIds).toContain(correction.evidence.id);
    expect(modelEvidenceIds).not.toContain(first.evidence.id);

    const stale = publicDiscussionMention({
      evidenceId: "93939393-9393-4393-8393-939393939393",
      externalKeySha256: key,
      normalizedContentSha256: "f".repeat(64),
      capturedAt: "2026-09-05T12:00:00.000Z",
      query: "shiitake blocks outdoors",
      sourceRevision: "authority-v2",
      excerpt: "Older captured content.",
    });
    await expect(store.recordMention(stale)).resolves.toBe("stale");
    expect(
      await evidenceStore.get(applicationId, stale.evidence.id),
    ).toBeNull();

    const corruptKey = "7".repeat(64);
    const corrupt = publicDiscussionMention({
      evidenceId: "94949494-9494-4494-8494-949494949494",
      externalKeySha256: corruptKey,
      normalizedContentSha256: "6".repeat(64),
      capturedAt: "2026-09-08T00:00:00.000Z",
      query: "shiitake on sawdust",
      sourceRevision: "authority-v1",
      excerpt: "A new flush is visible.",
    });
    await expect(store.recordMention(corrupt)).resolves.toBe("created");
    await sql`
      UPDATE evidence_records SET content_sha256 = ${"0".repeat(64)}
      WHERE application_id = ${applicationId} AND id = ${corrupt.evidence.id}
    `;
    await expect(
      store.getMentionEvidenceState(applicationId, "public-forum", corruptKey),
    ).rejects.toBeInstanceOf(EvidenceDigestMismatchError);
  });

  it("serializes concurrent absent-row public discussion writes by stable source identity", async () => {
    const key = "9".repeat(64);
    const normalizedDigest = "8".repeat(64);
    const first = publicDiscussionMention({
      evidenceId: "95959595-9595-4595-8595-959595959595",
      externalKeySha256: key,
      normalizedContentSha256: normalizedDigest,
      capturedAt: "2026-09-07T00:00:00.000Z",
      query: "shiitake sawdust",
      sourceRevision: "authority-v1",
      excerpt: "Pins appeared on the block.",
    });
    const sameContent = publicDiscussionMention({
      evidenceId: "96969696-9696-4696-8696-969696969696",
      externalKeySha256: key,
      normalizedContentSha256: normalizedDigest,
      capturedAt: "2026-09-07T00:00:00.000Z",
      query: "sawdust shiitake",
      sourceRevision: "authority-v2",
      excerpt: "Pins appeared on the block.",
    });
    const outcomes = await Promise.all([
      store.recordMention(first),
      store.recordMention(sameContent),
    ]);
    expect(outcomes.sort()).toEqual(["created", "unchanged"]);
    const state = await store.getMentionEvidenceState(
      applicationId,
      "public-forum",
      key,
    );
    const candidateIds = [first.evidence.id, sameContent.evidence.id];
    expect(candidateIds).toContain(state?.evidenceId);
    const currentCandidates = (
      await new PostgresEvidenceStore(sql).listForModel(applicationId)
    ).filter((row) => candidateIds.includes(row.id));
    expect(currentCandidates).toHaveLength(1);
    expect(currentCandidates[0]?.id).toBe(state?.evidenceId);
  });
  it("advances a deletion tombstone even when its normalized digest matches active content", async () => {
    const key = "a".repeat(64);
    const digest = "b".repeat(64);
    const active = publicDiscussionMention({
      evidenceId: "97979797-9797-4797-8797-979797979797",
      externalKeySha256: key,
      normalizedContentSha256: digest,
      capturedAt: "2026-09-08T00:00:00.000Z",
      query: "oyster logs",
      sourceRevision: "authority-v1",
      excerpt: "The outdoor log fruited.",
    });
    await expect(store.recordMention(active)).resolves.toBe("created");
    const tombstone = publicDiscussionMention({
      evidenceId: "98989898-9898-4898-8898-989898989898",
      externalKeySha256: key,
      normalizedContentSha256: digest,
      capturedAt: "2026-09-09T00:00:00.000Z",
      query: "oyster logs",
      sourceRevision: "authority-v1",
      excerpt: null,
      lifecycle: "deleted",
    });
    await expect(store.recordMention(tombstone)).resolves.toBe("updated");
    await expect(
      store.getMentionEvidenceState(applicationId, "public-forum", key),
    ).resolves.toMatchObject({
      evidenceId: tombstone.evidence.id,
      lifecycle: "deleted",
    });
    await expect(
      new PostgresEvidenceStore(sql).listForModel(applicationId),
    ).resolves.not.toContainEqual(
      expect.objectContaining({ id: tombstone.evidence.id }),
    );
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

  it("limits the operator projection to unexpired public/internal current mentions", async () => {
    const [serverNow] = await sql<{ now: Date }[]>`
      SELECT statement_timestamp() AS now
    `;
    if (!serverNow) throw new Error("PostgreSQL did not return its clock");

    const cases = [
      {
        key: "d".repeat(64),
        id: "71717171-7171-4171-8171-717171717171",
        text: "Eligible internal mention",
        sensitivity: "internal" as const,
        expiresAt: null,
        appId: projectionApplicationId,
        ownerId: companyId,
        connection: projectionConnectionId,
      },
      {
        key: "e".repeat(64),
        id: "72727272-7272-4272-8272-727272727272",
        text: "Eligible public mention",
        sensitivity: "public" as const,
        expiresAt: new Date(serverNow.now.getTime() + 60_000).toISOString(),
        appId: projectionApplicationId,
        ownerId: companyId,
        connection: projectionConnectionId,
      },
      {
        key: "f".repeat(64),
        id: "73737373-7373-4373-8373-737373737373",
        text: "Confidential mention",
        sensitivity: "confidential" as const,
        expiresAt: null,
        appId: projectionApplicationId,
        ownerId: companyId,
        connection: projectionConnectionId,
      },
      {
        key: "1".repeat(64),
        id: "74747474-7474-4474-8474-747474747474",
        text: "Restricted mention",
        sensitivity: "restricted" as const,
        expiresAt: null,
        appId: projectionApplicationId,
        ownerId: companyId,
        connection: projectionConnectionId,
      },
      {
        key: "2".repeat(64),
        id: "75757575-7575-4575-8575-757575757575",
        text: "Expired mention",
        sensitivity: "internal" as const,
        expiresAt: new Date(serverNow.now.getTime() - 1).toISOString(),
        appId: projectionApplicationId,
        ownerId: companyId,
        connection: projectionConnectionId,
      },
      {
        key: "3".repeat(64),
        id: "76767676-7676-4676-8676-767676767676",
        text: "At the server clock boundary",
        sensitivity: "internal" as const,
        expiresAt: serverNow.now.toISOString(),
        appId: projectionApplicationId,
        ownerId: companyId,
        connection: projectionConnectionId,
      },
      {
        key: "4".repeat(64),
        id: "77777777-7777-4777-8777-777777777777",
        text: "Foreign application mention",
        sensitivity: "internal" as const,
        expiresAt: null,
        appId: otherApplicationId,
        ownerId: companyId,
        connection: otherApplicationConnectionId,
      },
      {
        key: "5".repeat(64),
        id: "78787878-7878-4878-8878-787878787878",
        text: "Foreign company mention",
        sensitivity: "internal" as const,
        expiresAt: null,
        appId: otherCompanyApplicationId,
        ownerId: otherCompanyId,
        connection: otherCompanyConnectionId,
      },
    ] as const;

    for (const [index, item] of cases.entries()) {
      await store.recordMention(
        mention({
          evidenceId: item.id,
          updatedAt: `2026-09-${String(index + 1).padStart(2, "0")}T00:00:00Z`,
          lifecycle: "active",
          text: item.text,
          externalKeySha256: item.key,
          applicationId: item.appId,
          companyId: item.ownerId,
          connectionId: item.connection,
          sensitivity: item.sensitivity,
          expiresAt: item.expiresAt,
        }),
      );
    }

    const rows = await store.listOperatorMentions(projectionApplicationId);
    expect(rows.map((row) => row.content.text)).toEqual([
      "Eligible public mention",
      "Eligible internal mention",
    ]);
    expect(
      rows.every((row) => row.applicationId === projectionApplicationId),
    ).toBe(true);
    await expect(
      store.listOperatorMentions(projectionApplicationId, { limit: 1 }),
    ).resolves.toEqual([rows[0]]);
    await expect(
      store.listOperatorMentions("not-an-application-id"),
    ).rejects.toThrow();
    for (const limit of [0, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 201]) {
      await expect(
        store.listOperatorMentions(projectionApplicationId, { limit }),
      ).rejects.toThrow(RangeError);
    }

    const [evidence] = await sql<{ content: unknown }[]>`
      SELECT content FROM evidence_records WHERE id = ${rows[0]?.evidenceId}
    `;
    if (!evidence) throw new Error("Expected projected evidence fixture");
    await sql`UPDATE evidence_records SET content_sha256 = ${"0".repeat(64)}
      WHERE id = ${rows[0]?.evidenceId}`;
    const digestFailure = await store
      .listOperatorMentions(projectionApplicationId)
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(digestFailure).toBeInstanceOf(EvidenceDigestMismatchError);
    if (digestFailure instanceof Error) {
      expect(digestFailure.message).toContain(projectionApplicationId);
      expect(digestFailure.message).toContain(rows[0]!.evidenceId);
      expect(digestFailure.message).not.toContain("Eligible public mention");
    }
    await sql`UPDATE evidence_records SET content_sha256 = ${canonicalSha256(evidence.content)}
      WHERE id = ${rows[0]?.evidenceId}`;

    await store.recordMention(
      mention({
        evidenceId: "79797979-7979-4979-8979-797979797979",
        updatedAt: "2026-09-09T00:00:00Z",
        lifecycle: "active",
        text: "Mismatched persisted source key",
        externalKeySha256: "6".repeat(64),
        evidenceExternalKeySha256: "7".repeat(64),
        applicationId: projectionApplicationId,
        companyId,
        connectionId: projectionConnectionId,
      }),
    );
    const projectionFailure = await store
      .listOperatorMentions(projectionApplicationId)
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(projectionFailure).toBeInstanceOf(SocialListeningProjectionError);
    if (projectionFailure instanceof Error) {
      expect(projectionFailure.message).toContain(projectionApplicationId);
      expect(projectionFailure.message).toContain(
        "79797979-7979-4979-8979-797979797979",
      );
      expect(projectionFailure.message).not.toContain(
        "Mismatched persisted source key",
      );
    }
  });

  it("fails closed when persisted evidence content is malformed", async () => {
    await store.recordMention(
      mention({
        evidenceId: "80808080-8080-4080-8080-808080808080",
        updatedAt: "2026-09-10T00:00:00Z",
        lifecycle: "active",
        text: "Malformed evidence content",
        externalKeySha256: "8".repeat(64),
        applicationId: malformedApplicationId,
        companyId,
        connectionId: malformedConnectionId,
        evidenceKind: "unexpected_social_kind",
      }),
    );

    const malformedFailure = await store
      .listOperatorMentions(malformedApplicationId)
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(malformedFailure).toBeInstanceOf(SocialListeningProjectionError);
    if (malformedFailure instanceof Error) {
      expect(malformedFailure.message).toContain(malformedApplicationId);
      expect(malformedFailure.message).toContain(
        "80808080-8080-4080-8080-808080808080",
      );
      expect(malformedFailure.message).not.toContain("unexpected_social_kind");
      expect(malformedFailure.message).not.toContain(
        "Malformed evidence content",
      );
    }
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

  function publicDiscussionMention(input: {
    evidenceId: string;
    externalKeySha256: string;
    normalizedContentSha256: string;
    capturedAt: string;
    query: string;
    sourceRevision: string;
    excerpt: string | null;
    lifecycle?: "active" | "deleted";
  }) {
    const lifecycle = input.lifecycle ?? "active";
    const content = {
      kind: "public_discussion",
      schemaVersion: "1.0.0",
      provider: "public-forum",
      sourceId: "permies-fungi",
      externalKeySha256: input.externalKeySha256,
      sourceUrl: "https://permies.com/t/123/oyster-logs",
      query: input.query,
      title: lifecycle === "active" ? "Oyster logs outdoors" : null,
      excerpt: input.excerpt,
      sourceRevision: input.sourceRevision,
      sourceAuthoritySha256: "b".repeat(64),
      sourceContentSha256: canonicalSha256(input.excerpt),
      normalizedContentSha256: input.normalizedContentSha256,
      capturedAt: input.capturedAt,
      sourceTime: null,
      coverage: "original_thread",
      lifecycle,
      untrusted: true,
    };
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: input.evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: input.capturedAt,
      createdBy: { kind: "service", id: "test" },
      traceId: "71717171-7171-4171-8171-717171717171",
      causationId: null,
      correlationId: null,
      provenance: [],
      source: "social_listening:public_forum",
      observedAt: input.capturedAt,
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
      provider: "public-forum",
      connectionId: publicForumConnectionId,
      externalKeySha256: input.externalKeySha256,
      evidence,
      lifecycle,
      sourceUpdatedAt: input.capturedAt,
      seenAt: input.capturedAt,
      normalizedContentSha256: input.normalizedContentSha256,
    };
  }

  function mention(input: {
    evidenceId: string;
    updatedAt: string;
    lifecycle: "active" | "deleted";
    text: string | null;
    externalKeySha256: string;
    applicationId?: string;
    companyId?: string;
    connectionId?: string;
    sensitivity?: Evidence["sensitivity"];
    expiresAt?: string | null;
    evidenceExternalKeySha256?: string;
    evidenceKind?: string;
  }) {
    const scopedApplicationId = input.applicationId ?? applicationId;
    const scopedCompanyId = input.companyId ?? companyId;
    const scopedConnectionId = input.connectionId ?? connectionId;
    const content = {
      kind: input.evidenceKind ?? "social_listening_mention",
      schemaVersion: "1.0.0",
      provider: "mastodon",
      externalKeySha256:
        input.evidenceExternalKeySha256 ?? input.externalKeySha256,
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
      companyId: scopedCompanyId,
      applicationId: scopedApplicationId,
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
      sensitivity: input.sensitivity ?? "internal",
      artifactId: null,
      expiresAt: input.expiresAt ?? null,
    });
    return {
      companyId: scopedCompanyId,
      applicationId: scopedApplicationId,
      provider: "mastodon",
      connectionId: scopedConnectionId,
      externalKeySha256: input.externalKeySha256,
      evidence,
      lifecycle: input.lifecycle,
      sourceUpdatedAt: input.updatedAt,
      seenAt: "2026-09-04T06:00:00Z",
    } as const;
  }
}
