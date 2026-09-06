import { randomUUID } from "node:crypto";
import type { Evidence } from "@lantern/company-model";
import {
  PayloadContentDraftSchema,
  type PayloadContentDraft,
  type PayloadDraftActionRequest,
  type PayloadDraftContent,
} from "@lantern/contracts";
import { canonicalSha256, recordEvidenceInTransaction } from "@lantern/db";
import type { Sql } from "postgres";

export type RecordPayloadDraftInput = {
  actionId: string;
  companyId: string;
  applicationId: string;
  request: PayloadDraftActionRequest;
  requestSha256: string;
  traceId: string;
  causationId: string | null;
  correlationId: string | null;
  providerDocumentId: string;
  remoteRevision: string;
  status: "draft" | "archived";
  content: PayloadDraftContent;
  previewUrl: string;
  observedAt: string;
};

export interface PayloadDraftRepository {
  hasAsset(applicationId: string, assetId: string): Promise<boolean>;
  list(applicationId: string): Promise<readonly PayloadContentDraft[]>;
  get(
    applicationId: string,
    assetId: string,
    locale: string,
  ): Promise<PayloadContentDraft | null>;
  record(input: RecordPayloadDraftInput): Promise<PayloadContentDraft>;
}

type DraftRow = {
  id: string;
  application_id: string;
  asset_id: string;
  locale: string;
  document_key: string;
  provider_document_id: string;
  remote_revision: string;
  status: "draft" | "archived";
  content: PayloadDraftContent;
  content_sha256: string;
  request_sha256: string;
  last_idempotency_key: string;
  preview_url: string;
  preview_evidence_id: string;
  created_at: Date;
  updated_at: Date;
};

export class PostgresPayloadDraftRepository implements PayloadDraftRepository {
  constructor(private readonly sql: Sql) {}

  async hasAsset(applicationId: string, assetId: string): Promise<boolean> {
    const rows = await this.sql<Array<{ present: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM assets
         WHERE application_id = ${applicationId} AND id = ${assetId}
      ) AS present
    `;
    return rows[0]?.present === true;
  }

  async list(applicationId: string): Promise<readonly PayloadContentDraft[]> {
    const rows = await this.sql<DraftRow[]>`
      SELECT id, application_id, asset_id, locale, document_key,
             provider_document_id, remote_revision, status, content,
             content_sha256, request_sha256, last_idempotency_key,
             preview_url, preview_evidence_id, created_at, updated_at
        FROM payload_content_drafts
       WHERE application_id = ${applicationId}
       ORDER BY status, updated_at DESC, id
    `;
    return rows.map(mapDraft);
  }

  async get(
    applicationId: string,
    assetId: string,
    locale: string,
  ): Promise<PayloadContentDraft | null> {
    const rows = await this.sql<DraftRow[]>`
      SELECT id, application_id, asset_id, locale, document_key,
             provider_document_id, remote_revision, status, content,
             content_sha256, request_sha256, last_idempotency_key,
             preview_url, preview_evidence_id, created_at, updated_at
        FROM payload_content_drafts
       WHERE application_id = ${applicationId} AND asset_id = ${assetId}
         AND locale = ${locale}
    `;
    return rows[0] ? mapDraft(rows[0]) : null;
  }

  async record(input: RecordPayloadDraftInput): Promise<PayloadContentDraft> {
    if (input.applicationId !== input.request.applicationId) {
      throw new Error("Payload draft result application scope does not match");
    }
    const locale =
      input.request.mutation.operation === "archive"
        ? input.request.mutation.locale
        : input.request.mutation.content.locale;
    const evidenceContent = {
      kind: "payload_content_preview",
      provider: "payload",
      providerDocumentId: input.providerDocumentId,
      documentKey: input.request.documentKey,
      remoteRevision: input.remoteRevision,
      status: input.status,
      locale,
      contentSha256: input.request.targetContentSha256,
      previewUrl: input.previewUrl,
    } as const;
    const evidenceContentSha256 = canonicalSha256(evidenceContent);
    const evidence: Evidence = {
      id: input.actionId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId: input.companyId,
      applicationId: input.applicationId,
      createdAt: input.observedAt,
      createdBy: { kind: "service", id: "payload-draft-adapter" },
      traceId: input.traceId,
      causationId: input.causationId,
      correlationId: input.correlationId,
      provenance: [
        {
          kind: "upstream",
          source: "payload",
          observedAt: input.observedAt,
          contentSha256: evidenceContentSha256,
          revision: input.remoteRevision,
        },
      ],
      source: "payload:content_preview",
      observedAt: input.observedAt,
      content: evidenceContent,
      contentSha256: evidenceContentSha256,
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    };

    return this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      await recordEvidenceInTransaction(transaction, evidence);
      const rows = await transaction<DraftRow[]>`
        INSERT INTO payload_content_drafts (
          application_id, id, asset_id, locale, document_key,
          provider_document_id, remote_revision, status, content,
          content_sha256, request_sha256, last_idempotency_key,
          preview_url, preview_evidence_id
        ) VALUES (
          ${input.applicationId}, ${randomUUID()}, ${input.request.mutation.assetId},
          ${locale}, ${input.request.documentKey}, ${input.providerDocumentId},
          ${input.remoteRevision}, ${input.status}, ${transaction.json(input.content)},
          ${input.request.targetContentSha256}, ${input.requestSha256},
          ${input.request.mutation.idempotencyKey}, ${input.previewUrl},
          ${input.actionId}
        )
        ON CONFLICT ON CONSTRAINT payload_content_drafts_asset_locale_unique
        DO UPDATE SET
          document_key = EXCLUDED.document_key,
          provider_document_id = EXCLUDED.provider_document_id,
          remote_revision = EXCLUDED.remote_revision,
          status = EXCLUDED.status,
          content = EXCLUDED.content,
          content_sha256 = EXCLUDED.content_sha256,
          request_sha256 = EXCLUDED.request_sha256,
          last_idempotency_key = EXCLUDED.last_idempotency_key,
          preview_url = EXCLUDED.preview_url,
          preview_evidence_id = EXCLUDED.preview_evidence_id,
          updated_at = clock_timestamp()
        RETURNING id, application_id, asset_id, locale, document_key,
                  provider_document_id, remote_revision, status, content,
                  content_sha256, request_sha256, last_idempotency_key,
                  preview_url, preview_evidence_id, created_at, updated_at
      `;
      if (!rows[0]) throw new Error("Payload draft upsert returned no record");
      return mapDraft(rows[0]);
    });
  }
}

function mapDraft(row: DraftRow): PayloadContentDraft {
  return PayloadContentDraftSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    assetId: row.asset_id,
    locale: row.locale,
    documentKey: row.document_key,
    providerDocumentId: row.provider_document_id,
    remoteRevision: row.remote_revision,
    status: row.status,
    content: row.content,
    contentSha256: row.content_sha256,
    requestSha256: row.request_sha256,
    lastIdempotencyKey: row.last_idempotency_key,
    previewUrl: row.preview_url,
    previewEvidenceId: row.preview_evidence_id,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}
