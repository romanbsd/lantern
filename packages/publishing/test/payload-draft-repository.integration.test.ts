import {
  ApplicationIdSchema,
  AssetIdSchema,
  EvidenceIdSchema,
  ExperimentIdSchema,
  IdempotencyKeySchema,
} from "@lantern/contracts";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ExternalAction } from "@lantern/company-model";
import { canonicalSha256, PostgresExternalActionStore } from "@lantern/db";
import {
  PostgresCreativeVariantStore,
  PostgresPayloadDraftRepository,
  PostgresPayloadPublicationRepository,
  PayloadPublicationAdapter,
  PayloadActionReadService,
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
  const applicationId = ApplicationIdSchema.parse(
    "7abcdef1-abcd-4abc-8abc-abcdefabcdef",
  );
  const otherApplicationId = ApplicationIdSchema.parse(
    "72222222-2222-4222-8222-222222222222",
  );
  const hypothesisId = "73333333-3333-4333-8333-333333333333";
  const otherHypothesisId = "74444444-4444-4444-8444-444444444444";
  const experimentId = ExperimentIdSchema.parse(
    "75555555-5555-4555-8555-555555555555",
  );
  const otherExperimentId = "76666666-6666-4666-8666-666666666666";
  const assetId = AssetIdSchema.parse("77777777-7777-4777-8777-777777777777");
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
        idempotencyKey: IdempotencyKeySchema.parse("payload-draft-create-0001"),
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
        idempotencyKey: IdempotencyKeySchema.parse(
          "payload-publication-publish-0001",
        ),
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
      request: JSON.parse(JSON.stringify(request)) as ExternalAction["request"],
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

  it("does not persist outage-as-removal and reconciles without a second PATCH", async () => {
    // The preceding repository-only publication fixture leaves finalization to
    // the runtime. Model that successful transition before admitting compensation.
    const finalized =
      await sql`UPDATE external_actions SET status = 'succeeded', completed_at = now()
      WHERE application_id = ${applicationId} AND id = '70999999-9999-4999-8999-999999999999' RETURNING id`;
    expect(finalized).toHaveLength(1);
    const publications = new PostgresPayloadPublicationRepository(sql);
    const context = await publications.context(applicationId, assetId, "en-US");
    if (!context) throw new Error("Expected publication context");
    const id = IdempotencyKeySchema.parse(randomUUID());
    const request = buildPayloadPublicationActionRequest({
      applicationId,
      applicationSlug: "payload-app",
      publicBaseUrl: "https://content.example.test",
      context,
      mutation: {
        operation: "unpublish",
        assetId,
        locale: "en-US",
        expectedRemoteRevision: context.draft.remoteRevision,
        idempotencyKey: id,
        scheduledFor: null,
        compensatesActionId: "70999999-9999-4999-8999-999999999999",
        reason: "Withdraw copy",
      },
    });
    const action: ExternalAction = {
      id,
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: new Date().toISOString(),
      createdBy: { kind: "human", id: "operator-1" },
      traceId: id,
      causationId: null,
      correlationId: null,
      provenance: [],
      runId: null,
      capability: "payload_content_publication",
      riskClass: 2,
      status: "approved",
      request: JSON.parse(JSON.stringify(request)) as ExternalAction["request"],
      requestSha256: canonicalSha256(request),
      idempotencyKey: id,
      approvalId: null,
      providerReference: "payload-doc-1",
    };
    await sql`INSERT INTO external_actions (application_id, id, company_id, action_type, risk_class, request, idempotency_key, request_sha256,
      status, approved_request_sha256, created_at, next_attempt_at, trace_id)
      VALUES (${applicationId}, ${id}, ${companyId}, ${action.capability}, 2, ${sql.json(request)}, ${id}, ${action.requestSha256}, 'approved', ${action.requestSha256}, ${action.createdAt}, ${action.createdAt}, ${id})`;
    let status = 503,
      patches = 0;
    let remote = {
      id: "payload-doc-1",
      updatedAt: context.draft.remoteRevision,
      applicationSlug: "payload-app",
      sourceApplicationId: applicationId,
      sourceAssetId: assetId,
      locale: "en-US",
      slug: context.draft.content.slug,
      lanternDocumentKey: request.documentKey,
      lanternContentSha256: request.targetContentSha256,
      lanternLastActionKey: "old-publish-key",
      _status: "published",
    };
    const fetcher: typeof fetch = async (input, init) => {
      if (new URL(String(input)).origin === "https://content.example.test")
        return new Response("Unavailable", { status });
      if ((init?.method ?? "GET") === "GET")
        return Response.json({ docs: [remote] });
      patches += 1;
      remote = {
        ...remote,
        updatedAt: "revision-3",
        lanternLastActionKey: id,
        _status: "draft",
      };
      return Response.json({ doc: remote });
    };
    const adapter = new PayloadPublicationAdapter(
      "http://127.0.0.1:3211",
      "https://content.example.test",
      "fixture-key",
      publications,
      undefined,
      fetcher,
    );
    const execution = {
      action,
      idempotencyKey: id,
      signal: AbortSignal.timeout(10_000),
    };
    await expect(adapter.execute(execution)).rejects.toMatchObject({
      code: "unpublish_not_delivered",
    });
    expect(patches).toBe(1);
    expect(await publications.getByAction(applicationId, id)).toBeNull();
    const firstReceipt = await publications.getMutationReceipt(
      applicationId,
      id,
    );
    const reader = new PayloadActionReadService(
      new PostgresExternalActionStore(sql),
      publications,
    );
    expect(await reader.get(applicationId, id)).toMatchObject({
      applicationId,
      actionId: id,
      receipt: firstReceipt,
      publicationRecorded: false,
    });
    expect(firstReceipt).toMatchObject({
      actionId: id,
      requestSha256: action.requestSha256,
      status: "draft",
      remoteRevision: "revision-3",
    });
    expect(firstReceipt?.evidenceId).not.toBe(id);
    expect(
      await publications.getMutationReceipt(
        applicationId.toUpperCase(),
        id.toUpperCase(),
      ),
    ).toEqual(firstReceipt);
    expect(
      await publications.getMutationReceipt(otherApplicationId, id),
    ).toBeNull();
    const receiptInput = {
      action,
      request,
      providerDocumentId: remote.id,
      remoteRevision: remote.updatedAt,
      status: "draft" as const,
      observedAt: new Date().toISOString(),
    };
    const replayed = await Promise.all([
      publications.recordMutationReceipt(receiptInput),
      publications.recordMutationReceipt(receiptInput),
    ]);
    expect(replayed).toEqual([firstReceipt, firstReceipt]);
    await expect(
      publications.recordMutationReceipt({
        ...receiptInput,
        remoteRevision: "conflicting-revision",
      }),
    ).rejects.toThrow(/conflicts/);
    await expect(
      publications.recordMutationReceipt({
        ...receiptInput,
        action: { ...action, companyId: otherApplicationId },
      }),
    ).rejects.toThrow(/canonical action/);
    expect(
      await sql`SELECT id FROM evidence_records WHERE application_id = ${applicationId} AND id = ${id}`,
    ).toHaveLength(0);
    expect(
      (await publications.context(applicationId, assetId, "en-US"))
        ?.currentStatus,
    ).toBe("published");
    status = 404;
    const restartedRepository = new PostgresPayloadPublicationRepository(sql);
    const restartedAdapter = new PayloadPublicationAdapter(
      "http://127.0.0.1:3211",
      "https://content.example.test",
      "fixture-key",
      restartedRepository,
      undefined,
      fetcher,
    );
    await expect(restartedAdapter.execute(execution)).resolves.toMatchObject({
      status: "draft",
      reconciled: true,
      delivery: { httpStatus: 404 },
    });
    expect(patches).toBe(1);
    expect(await publications.getByAction(applicationId, id)).toMatchObject({
      status: "draft",
      compensatesActionId: "70999999-9999-4999-8999-999999999999",
    });
    const evidence =
      await sql`SELECT content FROM evidence_records WHERE application_id = ${applicationId} AND id = ${id}`;
    expect(evidence).toHaveLength(1);
    expect(evidence[0]?.content).toMatchObject({
      operation: "unpublish",
      delivery: { httpStatus: 404, indexable: false },
    });
    expect(
      await restartedRepository.getMutationReceipt(applicationId, id),
    ).toEqual(firstReceipt);
    expect(await reader.get(applicationId, id)).toMatchObject({
      receipt: firstReceipt,
      publicationRecorded: true,
    });
    await expect(reader.get(otherApplicationId, id)).rejects.toThrow(
      /not found/,
    );
    // The canonical DB constraint refuses conflicting approval identity at source.
    await expect(
      sql`UPDATE external_actions SET approved_request_sha256=${"f".repeat(64)} WHERE application_id=${applicationId} AND id=${id}`,
    ).rejects.toMatchObject({
      constraint_name: "external_actions_approval_digest_match",
    });
    expect((await reader.get(applicationId, id)).receipt).toEqual(firstReceipt);
    const receiptRows =
      await sql`SELECT id FROM evidence_records WHERE application_id = ${applicationId} AND source = 'payload:mutation_receipt' AND correlation_id = ${id}`;
    expect(receiptRows).toHaveLength(1);
    // A late event-write fault must roll back the evidence, not leave an orphan receipt.
    const rollbackId = AssetIdSchema.parse(randomUUID());
    const rollbackRequest = {
      ...request,
      mutation: {
        ...request.mutation,
        idempotencyKey: IdempotencyKeySchema.parse(rollbackId),
      },
    };
    const rollbackAction = {
      ...action,
      id: rollbackId,
      traceId: rollbackId,
      idempotencyKey: rollbackId,
      request: JSON.parse(
        JSON.stringify(rollbackRequest),
      ) as ExternalAction["request"],
      requestSha256: canonicalSha256(rollbackRequest),
    };
    await sql`INSERT INTO external_actions (application_id, id, company_id, action_type, request, idempotency_key, request_sha256,
      approved_request_sha256, status, created_at, next_attempt_at, trace_id)
      VALUES (${applicationId}, ${rollbackId}, ${companyId}, ${action.capability}, ${sql.json(rollbackRequest)}, ${rollbackId},
        ${rollbackAction.requestSha256}, ${rollbackAction.requestSha256}, 'succeeded', ${action.createdAt}, ${action.createdAt}, ${rollbackId})`;
    await sql.unsafe(
      "CREATE FUNCTION receipt_event_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'receipt-event-failure'; END; $$",
    );
    await sql.unsafe(
      "CREATE TRIGGER receipt_event_fault BEFORE INSERT ON company_events FOR EACH ROW EXECUTE FUNCTION receipt_event_fail()",
    );
    try {
      await expect(
        publications.recordMutationReceipt({
          ...receiptInput,
          action: rollbackAction,
          request: rollbackRequest,
        }),
      ).rejects.toThrow(/receipt-event-failure/);
      expect(
        await publications.getMutationReceipt(applicationId, rollbackId),
      ).toBeNull();
      expect(
        await sql`SELECT id FROM evidence_records WHERE application_id = ${applicationId} AND correlation_id = ${rollbackId}`,
      ).toHaveLength(0);
    } finally {
      await sql.unsafe("DROP TRIGGER receipt_event_fault ON company_events");
      await sql.unsafe("DROP FUNCTION receipt_event_fail()");
    }
    const secondClient = postgres(databaseUrl, { max: 1, prepare: false });
    try {
      await secondClient.unsafe(`SET search_path TO ${quote(schema)}, public`);
      const input = {
        ...receiptInput,
        action: rollbackAction,
        request: rollbackRequest,
      };
      const raced = await Promise.all([
        publications.recordMutationReceipt(input),
        new PostgresPayloadPublicationRepository(
          secondClient,
        ).recordMutationReceipt(input),
      ]);
      expect(raced[0]).toEqual(raced[1]);
      expect(raced[0].actionId).toBe(rollbackId);
      expect(
        await sql`SELECT id FROM evidence_records WHERE application_id = ${applicationId} AND correlation_id = ${rollbackId}`,
      ).toHaveLength(1);
      expect(
        await sql`SELECT id FROM company_events WHERE application_id = ${applicationId} AND aggregate_id = ${raced[0].evidenceId}`,
      ).toHaveLength(1);
    } finally {
      await secondClient.end({ timeout: 5 });
    }
    expect(await publications.getByAction(otherApplicationId, id)).toBeNull();
    await adapter.execute(execution);
    expect(patches).toBe(1);
    expect(
      (await publications.list(applicationId)).filter(
        (record) => record.actionId === id,
      ),
    ).toHaveLength(1);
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
      evidenceId: EvidenceIdSchema.parse(
        "70999999-9999-4999-8999-999999999999",
      ),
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
