import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ExternalAction } from "@lantern/company-model";
import { canonicalSha256 } from "@lantern/db";
import {
  PostgresCreativeVariantStore,
  PostgresPayloadDraftRepository,
  PostgresPayloadPublicationRepository,
  buildPayloadDraftActionRequest,
  buildPayloadPublicationActionRequest,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("Payload draft PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_payload_draft_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "71111111-1111-4111-8111-111111111111";
  const otherApplicationId = "72222222-2222-4222-8222-222222222222";
  const hypothesisId = "73333333-3333-4333-8333-333333333333";
  const otherHypothesisId = "74444444-4444-4444-8444-444444444444";
  const experimentId = "75555555-5555-4555-8555-555555555555";
  const otherExperimentId = "76666666-6666-4666-8666-666666666666";
  const assetId = "77777777-7777-4777-8777-777777777777";
  const otherAssetId = "78888888-8888-4888-8888-888888888888";
  const actionId = "79999999-9999-4999-8999-999999999999";
  let sql: ReturnType<typeof postgres>;
  let repository: PostgresPayloadDraftRepository;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const migrations = readdirSync(
      new URL("../../db/migrations/", import.meta.url),
    )
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) =>
        readFileSync(
          new URL(`../../db/migrations/${name}`, import.meta.url),
          "utf8",
        ),
      )
      .join("\n");
    await sql.unsafe(migrations);
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
      (${applicationId}, ${companyId}, 'payload-app', 'Payload App', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'payload-other', 'Payload Other', 'active', 1000000)`;
    await sql`INSERT INTO hypotheses (application_id, id, specification)
      VALUES (${applicationId}, ${hypothesisId}, '{}'),
             (${otherApplicationId}, ${otherHypothesisId}, '{}')`;
    await sql`INSERT INTO experiments
      (application_id, id, hypothesis_id, title, status, specification)
      VALUES
      (${applicationId}, ${experimentId}, ${hypothesisId}, 'Payload draft', 'approved', '{}'),
      (${otherApplicationId}, ${otherExperimentId}, ${otherHypothesisId}, 'Other draft', 'approved', '{}')`;
    await sql`INSERT INTO assets
      (application_id, id, experiment_id, status, channel, format, title,
       content, call_to_action, risk, content_sha256, author_id)
      VALUES
      (${applicationId}, ${assetId}, ${experimentId}, 'approved', 'web', 'copy',
       'Payload article', 'Reviewed body', 'Learn more', 'low', ${"a".repeat(64)}, 'editor'),
      (${otherApplicationId}, ${otherAssetId}, ${otherExperimentId}, 'approved', 'web', 'copy',
       'Other article', 'Other body', 'Learn more', 'low', ${"b".repeat(64)}, 'editor')`;
    repository = new PostgresPayloadDraftRepository(sql);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end();
  });

  it("stores the provider projection and immutable preview evidence atomically", async () => {
    const content = {
      locale: "en-US",
      slug: "reviewed-article",
      title: "Reviewed article",
      excerpt: "A bounded preview.",
      body: "Reviewed body",
      seo: {
        title: "Reviewed article",
        description: "A bounded preview of the reviewed article.",
        canonicalPath: "/learn/reviewed-article",
        noIndex: true,
      },
      media: [],
    };
    const request = buildPayloadDraftActionRequest({
      applicationId,
      applicationSlug: "payload-app",
      mutation: {
        operation: "create",
        assetId,
        idempotencyKey: "payload-draft-create-0001",
        content,
      },
      current: null,
    });
    const requestSha256 = canonicalSha256(request);
    const draft = await repository.record({
      actionId,
      companyId,
      applicationId,
      request,
      requestSha256,
      traceId: actionId,
      causationId: null,
      correlationId: actionId,
      providerDocumentId: "payload-doc-1",
      remoteRevision: "revision-1",
      status: "draft",
      content,
      previewUrl:
        "http://localhost:3211/preview/learn/payload-app/en-US/reviewed-article",
      observedAt: "2026-09-06T08:00:00.000Z",
    });

    expect(draft.previewEvidenceId).toBe(actionId);
    expect(await repository.get(applicationId, assetId, "en-US")).toEqual(
      draft,
    );
    const evidence = await sql<Array<{ source: string; content: unknown }>>`
      SELECT source, content FROM evidence_records
       WHERE application_id = ${applicationId} AND id = ${actionId}
    `;
    expect(evidence).toEqual([
      expect.objectContaining({ source: "payload:content_preview" }),
    ]);
  });

  it("never widens asset or draft lookups across applications", async () => {
    await expect(
      repository.hasAsset(applicationId, otherAssetId),
    ).resolves.toBe(false);
    await expect(repository.list(otherApplicationId)).resolves.toEqual([]);
    await expect(
      repository.get(otherApplicationId, assetId, "en-US"),
    ).resolves.toBeNull();
  });

  it("atomically records publication evidence and preserves project isolation", async () => {
    const draft = await repository.get(applicationId, assetId, "en-US");
    if (!draft) throw new Error("Expected the Payload draft fixture");
    const variants = new PostgresCreativeVariantStore(sql);
    const variant = await variants.upsert(
      applicationId,
      {
        variantId: "70111111-1111-4111-8111-111111111111",
        sourceAssetId: assetId,
        locale: "en-US",
        mode: "transcreation",
        expectedSourceContentSha256: "a".repeat(64),
        expectedVariantContentSha256: null,
        content: { payload: draft.content, links: [] },
        terminology: [],
        fallbackLocale: null,
        marketClaimEvidenceIds: [],
      },
      "translator",
    );
    await variants.review(
      applicationId,
      variant.id,
      {
        expectedSourceContentSha256: variant.sourceContentSha256,
        expectedVariantContentSha256: variant.contentSha256,
        notes: "Reviewed in locale",
      },
      "locale-reviewer",
    );
    await sql`
      INSERT INTO application_controls (
        application_id, publishing_enabled, external_actions_enabled
      ) VALUES (${applicationId}, true, true)
    `;
    const publications = new PostgresPayloadPublicationRepository(sql);
    const context = await publications.context(applicationId, assetId, "en-US");
    if (!context) throw new Error("Expected publication context");
    const request = buildPayloadPublicationActionRequest({
      applicationId,
      applicationSlug: "payload-app",
      publicBaseUrl: "https://content.example.test",
      context,
      mutation: {
        operation: "publish",
        assetId,
        locale: "en-US",
        expectedRemoteRevision: "revision-1",
        idempotencyKey: "payload-publication-publish-0001",
        scheduledFor: null,
        compensatesActionId: null,
      },
    });
    const requestSha256 = canonicalSha256(request);
    const publicationActionId = "70999999-9999-4999-8999-999999999999";
    const action: ExternalAction = {
      id: publicationActionId,
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: "2026-09-06T09:00:00.000Z",
      createdBy: { kind: "human", id: "operator-1" },
      traceId: publicationActionId,
      causationId: null,
      correlationId: null,
      provenance: [],
      runId: null,
      capability: "payload_content_publication",
      riskClass: 2,
      status: "approved",
      request,
      requestSha256,
      idempotencyKey: request.mutation.idempotencyKey,
      approvalId: null,
      providerReference: "payload-doc-1",
    };
    await sql`
      INSERT INTO external_actions (
        application_id, id, company_id, action_type, risk_class, request,
        idempotency_key, request_sha256, status, approved_request_sha256,
        created_at, trace_id, provenance, created_by_kind, created_by_id,
        provider_reference
      ) VALUES (
        ${applicationId}, ${action.id}, ${companyId}, ${action.capability},
        ${action.riskClass}, ${sql.json(request)}, ${action.idempotencyKey},
        ${requestSha256}, 'approved', ${requestSha256}, ${action.createdAt},
        ${action.traceId}, '[]', 'human', 'operator-1', 'payload-doc-1'
      )
    `;
    const publication = await publications.record({
      action,
      request,
      providerDocumentId: "payload-doc-1",
      remoteRevision: "revision-2",
      status: "published",
      observedAt: "2026-09-06T09:01:00.000Z",
      delivery: { httpStatus: 200, indexable: true },
      pageSpeed: { performanceScore: 0.9 },
      pageSpeedStatus: "recorded",
    });

    expect(publication).toMatchObject({
      actionId: action.id,
      evidenceId: action.id,
      status: "published",
      variantId: variant.id,
    });
    await expect(publications.list(applicationId)).resolves.toEqual([
      publication,
    ]);
    await expect(
      publications.getByAction(otherApplicationId, action.id),
    ).resolves.toBeNull();
    await expect(
      publications.validateCompensation(otherApplicationId, action.id),
    ).resolves.toBe(false);
    const evidence = await sql<Array<{ source: string }>>`
      SELECT source FROM evidence_records
       WHERE application_id = ${applicationId} AND id = ${action.id}
    `;
    expect(evidence[0]?.source).toBe("payload:publication_observation");
  });

  it("reviews only current localized revisions and stales them after source edits", async () => {
    const variants = new PostgresCreativeVariantStore(sql);
    const variantId = "70111111-1111-4111-8111-111111111111";
    const created = (await variants.list(applicationId))[0];
    if (!created) throw new Error("Expected the localized variant fixture");
    await expect(
      variants.review(
        applicationId,
        variantId,
        {
          expectedSourceContentSha256: created.sourceContentSha256,
          expectedVariantContentSha256: created.contentSha256,
          notes: null,
        },
        "translator",
      ),
    ).rejects.toThrow(/authors cannot independently review/);
    const outcome = await variants.recordOutcome(applicationId, variantId, {
      outcomeId: "70222222-2222-4222-8222-222222222222",
      publicationId: "70999999-9999-4999-8999-999999999999",
      experimentId,
      metric: "signup_conversion",
      value: 0.12,
      confidence: 0.8,
      evidenceId: "70999999-9999-4999-8999-999999999999",
      measuredAt: "2026-09-06T10:00:00.000Z",
    });
    expect(outcome).toMatchObject({ variantId, metric: "signup_conversion" });
    await expect(
      variants.listOutcomes(applicationId, variantId),
    ).resolves.toEqual([outcome]);
    await expect(variants.list(otherApplicationId)).resolves.toEqual([]);

    await sql`
      UPDATE assets SET content_sha256 = ${"c".repeat(64)}, updated_at = clock_timestamp()
       WHERE application_id = ${applicationId} AND id = ${assetId}
    `;
    await expect(variants.list(applicationId)).resolves.toEqual([
      expect.objectContaining({
        id: variantId,
        status: "stale",
        reviewerId: null,
      }),
    ]);
    await expect(
      variants.review(
        applicationId,
        variantId,
        {
          expectedSourceContentSha256: created.sourceContentSha256,
          expectedVariantContentSha256: created.contentSha256,
          notes: null,
        },
        "locale-reviewer",
      ),
    ).rejects.toThrow(/current source/);
  });
}
