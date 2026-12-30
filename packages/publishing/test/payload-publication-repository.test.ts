import { describe, expect, it } from "vitest";
import type { ExternalAction } from "@lantern/company-model";
import {
  ApplicationIdSchema,
  IdempotencyKeySchema,
  PayloadContentDraftSchema,
  type PayloadPublicationActionRequest,
} from "@lantern/contracts";
import type { Sql, TransactionSql } from "postgres";
import { PostgresPayloadPublicationRepository } from "../src/index.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const actionId = "22222222-2222-4222-8222-222222222222";
const draft = PayloadContentDraftSchema.parse({
  id: "33333333-3333-4333-8333-333333333333",
  applicationId,
  assetId: "44444444-4444-4444-8444-444444444444",
  locale: "en",
  documentKey: "document-key",
  providerDocumentId: "payload-page",
  remoteRevision: "revision-1",
  status: "draft",
  content: {
    locale: "en",
    slug: "safe-growing",
    title: "Safe growing",
    excerpt: null,
    body: "Body",
    seo: {
      title: "Safe growing",
      description: "A practical guide to growing mushrooms safely at home.",
      canonicalPath: "/learn/safe-growing",
      noIndex: false,
    },
    media: [],
  },
  contentSha256: "a".repeat(64),
  requestSha256: "b".repeat(64),
  lastIdempotencyKey: "payload-draft-create-1",
  previewUrl: "http://localhost:3211/preview/learn/app/en/safe-growing",
  previewEvidenceId: "55555555-5555-4555-8555-555555555555",
  createdAt: "2026-09-06T00:00:00.000Z",
  updatedAt: "2026-09-06T00:00:00.000Z",
});

const publicationRow = {
  id: actionId,
  application_id: applicationId,
  action_id: actionId,
  draft_id: draft.id,
  operation: "publish",
  status: "published",
  provider_document_id: "payload-page",
  remote_revision: "revision-2",
  canonical_url: "https://content.example.test/learn/safe-growing",
  evidence_id: actionId,
  variant_id: null,
  compensates_action_id: null,
  occurred_at: new Date("2026-09-06T01:00:00.000Z"),
};

describe("PostgresPayloadPublicationRepository", () => {
  it("maps scoped context, history, action lookup, and compensation checks", async () => {
    const sql = queryFake((source) => {
      if (source.includes("jsonb_build_object")) {
        return [
          {
            draft,
            asset_status: "approved",
            publishing_enabled: true,
            current_status: null,
            variant: null,
          },
        ];
      }
      if (source.includes("SELECT EXISTS")) return [{ present: true }];
      return [publicationRow];
    });
    const repository = new PostgresPayloadPublicationRepository(sql);

    await expect(
      repository.context(applicationId, draft.assetId, "en"),
    ).resolves.toMatchObject({ currentStatus: "draft", draft });
    await expect(
      repository.getByAction(applicationId, actionId),
    ).resolves.toMatchObject({ actionId, status: "published" });
    await expect(repository.list(applicationId)).resolves.toHaveLength(1);
    await expect(
      repository.validateCompensation(applicationId, actionId),
    ).resolves.toBe(true);
  });

  it("records immutable evidence and publication projection in one transaction", async () => {
    const sql = queryFake((source, values) => {
      if (source.includes("to_jsonb(draft)")) {
        return [
          {
            draft: snakeDraft(),
            asset_status: "approved",
            publishing_enabled: true,
            current_status: null,
            variant: null,
          },
        ];
      }
      if (source.includes("INSERT INTO evidence_records")) {
        return [
          {
            id: values[1],
            company_id: values[2],
            application_id: values[0],
            source: values[3],
            observed_at: new Date(String(values[4])),
            content: values[5],
            content_sha256: values[6],
            confidence: values[7],
            sensitivity: values[8],
            artifact_id: values[9],
            expires_at: values[10],
            provenance: values[11],
            trace_id: values[12],
            causation_id: values[13],
            correlation_id: values[14],
            created_by_kind: values[15],
            created_by_id: values[16],
            created_at: new Date(String(values[17])),
          },
        ];
      }
      if (source.includes("INSERT INTO company_events")) {
        return [
          {
            id: values[0],
            company_id: values[1],
            application_id: values[2],
            run_id: values[3],
            event_type: values[4],
            aggregate_type: values[5],
            aggregate_id: values[6],
            idempotency_key: values[7],
            payload: values[8],
            occurred_at: new Date(String(values[9])),
            published_at: null,
            publish_attempt_count: 0,
            last_error: null,
          },
        ];
      }
      if (source.includes("INSERT INTO payload_publication_events")) {
        return [publicationRow];
      }
      return [];
    });
    const repository = new PostgresPayloadPublicationRepository(sql);
    const request = requestValue();
    const action = actionValue(request);
    await expect(
      repository.record({
        action,
        request,
        providerDocumentId: "payload-page",
        remoteRevision: "revision-2",
        status: "published",
        observedAt: "2026-09-06T01:00:00.000Z",
        delivery: { httpStatus: 200, indexable: true },
        pageSpeed: null,
        pageSpeedStatus: "not_configured",
      }),
    ).resolves.toMatchObject({ actionId, evidenceId: actionId });
  });
});

function requestValue(): PayloadPublicationActionRequest {
  return {
    applicationId,
    applicationSlug: "mycologist",
    documentKey: draft.documentKey,
    mutation: {
      operation: "publish",
      assetId: draft.assetId,
      locale: "en",
      expectedRemoteRevision: "revision-1",
      idempotencyKey: IdempotencyKeySchema.parse(
        "payload-publication-publish-0001",
      ),
      scheduledFor: null,
      compensatesActionId: null,
    },
    targetStatus: "published",
    targetContentSha256: draft.contentSha256,
    canonicalUrl: publicationRow.canonical_url,
    previewDiff: [
      {
        type: "CHANGE",
        path: ["status"],
        oldValue: "draft",
        value: "published",
      },
    ],
  };
}

function actionValue(request: PayloadPublicationActionRequest): ExternalAction {
  return {
    id: actionId,
    type: "external_action",
    schemaVersion: "1.0.0",
    companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    applicationId,
    createdAt: "2026-09-06T01:00:00.000Z",
    createdBy: { kind: "human", id: "operator-1" },
    traceId: actionId,
    causationId: null,
    correlationId: actionId,
    provenance: [],
    runId: null,
    capability: "payload_content_publication",
    riskClass: 2,
    status: "executing",
    request: JSON.parse(JSON.stringify(request)) as ExternalAction["request"],
    requestSha256: "c".repeat(64),
    idempotencyKey: request.mutation.idempotencyKey,
    approvalId: null,
    providerReference: "payload-page",
  };
}

function snakeDraft() {
  return {
    id: draft.id,
    application_id: draft.applicationId,
    asset_id: draft.assetId,
    locale: draft.locale,
    document_key: draft.documentKey,
    provider_document_id: draft.providerDocumentId,
    remote_revision: draft.remoteRevision,
    status: draft.status,
    content: draft.content,
    content_sha256: draft.contentSha256,
    request_sha256: draft.requestSha256,
    last_idempotency_key: draft.lastIdempotencyKey,
    preview_url: draft.previewUrl,
    preview_evidence_id: draft.previewEvidenceId,
    created_at: draft.createdAt,
    updated_at: draft.updatedAt,
  };
}

function queryFake(
  respond: (source: string, values: readonly unknown[]) => unknown[],
): Sql {
  const makeHandle = (): Sql => {
    const handle = (async (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => respond(strings.join("?"), values)) as unknown as Sql;
    handle.json = ((value: unknown) => value) as Sql["json"];
    handle.unsafe = ((source: string) => source) as unknown as Sql["unsafe"];
    return handle;
  };
  const pool = makeHandle();
  pool.begin = (async (callback: (transaction: TransactionSql) => unknown) => {
    // A pool handle opens a new transaction with `begin`; the handle it hands
    // the callback is a transaction in flight, which is what `savepoint`
    // signals to the write path.
    const transaction = makeHandle() as unknown as TransactionSql;
    transaction.savepoint = (() =>
      Promise.resolve()) as TransactionSql["savepoint"];
    return callback(transaction);
  }) as unknown as typeof pool.begin;
  return pool;
}
