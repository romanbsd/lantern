import type { Evidence, JsonValue } from "@lantern/company-model";
import {
  PayloadContentDraftSchema,
  PayloadPublicationRecordSchema,
  PayloadPublicationActionRequestSchema,
  PayloadMutationReceiptSchema,
  type PayloadMutationReceipt,
  type PayloadContentDraft,
  type PayloadPublicationRecord,
} from "@lantern/contracts";
import { canonicalSha256, recordEvidenceInTransaction } from "@lantern/db";
import { deterministicUuid } from "@lantern/core";
import { createLogger } from "@lantern/observability";
import type { Sql } from "postgres";
import type {
  PayloadPublicationContext,
  PayloadPublicationRepository,
  RecordPayloadPublicationInput,
  RecordPayloadMutationInput,
} from "./publications.js";
import {
  assertLocalizedVariantPublishable,
  payloadPublicationCapability,
} from "./publications.js";

type ContextRow = {
  draft: PayloadContentDraft;
  asset_status: string;
  publishing_enabled: boolean;
  current_status: "draft" | "published" | null;
  variant: PayloadPublicationContext["variant"];
};

type PublicationRow = {
  id: string;
  application_id: string;
  action_id: string;
  draft_id: string;
  operation: PayloadPublicationRecord["operation"];
  status: PayloadPublicationRecord["status"];
  provider_document_id: string;
  remote_revision: string;
  canonical_url: string;
  evidence_id: string;
  variant_id: string | null;
  compensates_action_id: string | null;
  occurred_at: Date;
};

const publicationColumns = `
  id, application_id, action_id, draft_id, operation, status,
  provider_document_id, remote_revision, canonical_url, evidence_id, variant_id,
  compensates_action_id, occurred_at
`;

export class PostgresPayloadPublicationRepository implements PayloadPublicationRepository {
  private readonly logger = createLogger({
    service: "payload-publication-repository",
  });
  constructor(private readonly sql: Sql) {}

  async getMutationReceipt(
    applicationId: string,
    actionId: string,
  ): Promise<PayloadMutationReceipt | null> {
    return readMutationReceipt(this.sql, applicationId, actionId);
  }

  async recordMutationReceipt(
    input: RecordPayloadMutationInput,
  ): Promise<PayloadMutationReceipt> {
    const request = PayloadPublicationActionRequestSchema.parse(input.request);
    const { action } = input;
    if (
      action.capability !== payloadPublicationCapability ||
      request.applicationId !== action.applicationId ||
      request.mutation.idempotencyKey !== action.idempotencyKey ||
      canonicalSha256(request) !== action.requestSha256 ||
      input.status !== request.targetStatus
    )
      throw new Error("Mutation receipt action identity mismatch");
    const receipt = PayloadMutationReceiptSchema.parse({
      evidenceId: mutationReceiptId(action.applicationId, action.id),
      applicationId: action.applicationId.toLowerCase(),
      companyId: action.companyId.toLowerCase(),
      actionId: action.id.toLowerCase(),
      requestSha256: action.requestSha256,
      operation: request.mutation.operation,
      canonicalUrl: request.canonicalUrl,
      providerDocumentId: input.providerDocumentId,
      remoteRevision: input.remoteRevision,
      status: input.status,
      observedAt: input.observedAt,
    });
    const result = await this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      // Same lock as canonical evidence insertion; replay read and write are atomic.
      await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${`${receipt.applicationId}:evidence:${receipt.evidenceId}`}, 0))`;
      const actions = await transaction<
        Array<{
          company_id: string;
          request_sha256: string;
          request: unknown;
          action_type: string;
          trace_id: string;
          run_id: string | null;
          approved_request_sha256: string | null;
        }>
      >`
        SELECT company_id, request_sha256, request, action_type, trace_id, run_id, approved_request_sha256 FROM external_actions
        WHERE application_id = ${receipt.applicationId} AND id = ${receipt.actionId} FOR SHARE`;
      const storedAction = actions[0];
      if (
        storedAction?.company_id !== receipt.companyId ||
        storedAction.action_type !== action.capability ||
        storedAction.trace_id !== action.traceId.toLowerCase() ||
        storedAction.run_id !== (action.runId?.toLowerCase() ?? null) ||
        storedAction.approved_request_sha256 !== receipt.requestSha256 ||
        storedAction.request_sha256 !== receipt.requestSha256 ||
        canonicalSha256(storedAction.request) !== receipt.requestSha256
      )
        throw new Error("Mutation receipt has no matching canonical action");
      const existing = await readMutationReceipt(
        transaction,
        receipt.applicationId,
        receipt.actionId,
      );
      if (existing) {
        if (
          canonicalSha256({ ...existing, observedAt: receipt.observedAt }) !==
          canonicalSha256(receipt)
        )
          throw new Error("Mutation receipt conflicts with first confirmation");
        return { receipt: existing, created: false };
      }
      const contentSha256 = canonicalSha256(receipt);
      await recordEvidenceInTransaction(transaction, {
        id: receipt.evidenceId,
        type: "evidence",
        schemaVersion: "1.0.0",
        companyId: receipt.companyId,
        applicationId: receipt.applicationId,
        createdAt: receipt.observedAt,
        observedAt: receipt.observedAt,
        createdBy: { kind: "service", id: "payload-publication-adapter" },
        traceId: action.traceId,
        causationId: action.runId,
        correlationId: action.id,
        provenance: [
          {
            kind: "upstream",
            source: "payload",
            observedAt: receipt.observedAt,
            contentSha256,
            revision: receipt.remoteRevision,
          },
        ],
        source: "payload:mutation_receipt",
        content: receipt,
        contentSha256,
        confidence: 1,
        sensitivity: "internal",
        artifactId: null,
        expiresAt: null,
      });
      return { receipt, created: true };
    });
    if (result.created)
      this.logger.info(
        {
          eventType: "payload.mutation_receipt_recorded",
          applicationId: action.applicationId,
          companyId: action.companyId,
          actionId: action.id,
          evidenceId: result.receipt.evidenceId,
          actor: "payload-publication-adapter",
        },
        "Confirmed provider mutation receipt recorded",
      );
    return result.receipt;
  }

  async context(
    applicationId: string,
    assetId: string,
    locale: string,
  ): Promise<PayloadPublicationContext | null> {
    const rows = await this.sql<ContextRow[]>`
      SELECT jsonb_build_object(
               'id', draft.id, 'applicationId', draft.application_id,
               'assetId', draft.asset_id, 'locale', draft.locale,
               'documentKey', draft.document_key,
               'providerDocumentId', draft.provider_document_id,
               'remoteRevision', draft.remote_revision, 'status', draft.status,
               'content', draft.content, 'contentSha256', draft.content_sha256,
               'requestSha256', draft.request_sha256,
               'lastIdempotencyKey', draft.last_idempotency_key,
               'previewUrl', draft.preview_url,
               'previewEvidenceId', draft.preview_evidence_id,
               'createdAt', to_char(draft.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'updatedAt', to_char(draft.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
             ) AS draft,
             asset.status AS asset_status,
             controls.publishing_enabled,
             latest.status AS current_status,
             CASE WHEN variant.id IS NULL THEN NULL ELSE jsonb_build_object(
               'id', variant.id, 'status', variant.status,
               'sourceContentSha256', variant.source_content_sha256,
               'currentSourceContentSha256', asset.content_sha256,
               'payloadContentSha256', variant.payload_content_sha256
             ) END AS variant
        FROM payload_content_drafts draft
        JOIN assets asset
          ON asset.application_id = draft.application_id AND asset.id = draft.asset_id
        JOIN application_controls controls
          ON controls.application_id = draft.application_id
        LEFT JOIN localized_creative_variants variant
          ON variant.application_id = draft.application_id
         AND variant.source_asset_id = draft.asset_id
         AND variant.locale = draft.locale
        LEFT JOIN LATERAL (
          SELECT event.status
            FROM payload_publication_events event
           WHERE event.application_id = draft.application_id
             AND event.draft_id = draft.id
           ORDER BY event.occurred_at DESC, event.id DESC
           LIMIT 1
        ) latest ON true
       WHERE draft.application_id = ${applicationId}
         AND draft.asset_id = ${assetId} AND draft.locale = ${locale}
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      draft: PayloadContentDraftSchema.parse(row.draft),
      assetStatus: row.asset_status,
      publishingEnabled: row.publishing_enabled,
      currentStatus: row.current_status ?? "draft",
      variant: row.variant,
    };
  }

  async getByAction(
    applicationId: string,
    actionId: string,
  ): Promise<PayloadPublicationRecord | null> {
    const rows = await this.sql<PublicationRow[]>`
      SELECT id, application_id, action_id, draft_id, operation, status,
             provider_document_id, remote_revision, canonical_url, evidence_id, variant_id,
             compensates_action_id, occurred_at
        FROM payload_publication_events
       WHERE application_id = ${applicationId} AND action_id = ${actionId}
    `;
    return rows[0] ? mapPublication(rows[0]) : null;
  }

  async validateCompensation(
    applicationId: string,
    actionId: string,
  ): Promise<boolean> {
    const rows = await this.sql<Array<{ present: boolean }>>`
      SELECT EXISTS (
        SELECT 1
          FROM payload_publication_events event
          JOIN external_actions action
            ON action.application_id = event.application_id
           AND action.id = event.action_id
         WHERE event.application_id = ${applicationId}
           AND event.action_id = ${actionId}
           AND action.status = 'succeeded'
      ) AS present
    `;
    return rows[0]?.present === true;
  }

  async list(
    applicationId: string,
  ): Promise<readonly PayloadPublicationRecord[]> {
    const rows = await this.sql<PublicationRow[]>`
      SELECT id, application_id, action_id, draft_id, operation, status,
             provider_document_id, remote_revision, canonical_url, evidence_id, variant_id,
             compensates_action_id, occurred_at
        FROM payload_publication_events
       WHERE application_id = ${applicationId}
       ORDER BY occurred_at DESC, id DESC
    `;
    return rows.map(mapPublication);
  }

  async record(
    input: RecordPayloadPublicationInput,
  ): Promise<PayloadPublicationRecord> {
    const evidenceContent = {
      kind: "payload_publication_observation",
      provider: "payload",
      operation: input.request.mutation.operation,
      providerDocumentId: input.providerDocumentId,
      documentKey: input.request.documentKey,
      remoteRevision: input.remoteRevision,
      status: input.status,
      canonicalUrl: input.request.canonicalUrl,
      delivery: input.delivery,
      pageSpeed: input.pageSpeed,
      pageSpeedStatus: input.pageSpeedStatus,
      variantId: input.request.variantId ?? null,
    } as const;
    const contentSha256 = canonicalSha256(evidenceContent);
    const evidence: Evidence = {
      id: input.action.id,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId: input.action.companyId,
      applicationId: input.action.applicationId,
      createdAt: input.observedAt,
      createdBy: { kind: "service", id: "payload-publication-adapter" },
      traceId: input.action.traceId,
      causationId: input.action.runId,
      correlationId: input.action.correlationId ?? input.action.id,
      provenance: [
        {
          kind: "upstream",
          source: "payload",
          observedAt: input.observedAt,
          contentSha256,
          revision: input.remoteRevision,
        },
      ],
      source: "payload:publication_observation",
      observedAt: input.observedAt,
      content: evidenceContent as JsonValue,
      contentSha256,
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    };

    return this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      const context = await lockContext(
        transaction,
        input.action.applicationId,
        input.request.mutation.assetId,
        input.request.mutation.locale,
      );
      if (!context?.publishingEnabled) {
        throw new Error("Publishing is disabled or its draft no longer exists");
      }
      if (
        context.draft.remoteRevision !==
        input.request.mutation.expectedRemoteRevision
      ) {
        throw new Error(
          "Payload publication revision changed before recording",
        );
      }
      assertLocalizedVariantPublishable(
        context,
        input.request.mutation.operation,
      );
      if ((input.request.variantId ?? null) !== (context.variant?.id ?? null)) {
        throw new Error(
          "Payload publication localized variant changed before recording",
        );
      }
      await recordEvidenceInTransaction(transaction, evidence);
      const rows = await transaction<PublicationRow[]>`
        INSERT INTO payload_publication_events (
          application_id, id, action_id, draft_id, operation, status,
          provider_document_id, remote_revision, canonical_url, evidence_id, variant_id,
          compensates_action_id, occurred_at
        ) VALUES (
          ${input.action.applicationId}, ${input.action.id}, ${input.action.id},
          ${context.draft.id}, ${input.request.mutation.operation}, ${input.status},
          ${input.providerDocumentId}, ${input.remoteRevision},
          ${input.request.canonicalUrl}, ${input.action.id}, ${input.request.variantId ?? null},
          ${input.request.mutation.compensatesActionId}, ${input.observedAt}
        )
        ON CONFLICT ON CONSTRAINT payload_publication_events_action_unique
        DO NOTHING
        RETURNING ${transaction.unsafe(publicationColumns)}
      `;
      const row = rows[0];
      if (!row) {
        const existing = await transaction<PublicationRow[]>`
          SELECT id, application_id, action_id, draft_id, operation, status,
                 provider_document_id, remote_revision, canonical_url, evidence_id, variant_id,
                 compensates_action_id, occurred_at
            FROM payload_publication_events
           WHERE application_id = ${input.action.applicationId}
             AND action_id = ${input.action.id}
        `;
        if (!existing[0]) throw new Error("Publication record was not stored");
        return mapPublication(existing[0]);
      }
      await transaction`
        UPDATE payload_content_drafts
           SET remote_revision = ${input.remoteRevision},
               request_sha256 = ${input.action.requestSha256},
               last_idempotency_key = ${input.action.idempotencyKey},
               updated_at = ${input.observedAt}
         WHERE application_id = ${input.action.applicationId}
           AND id = ${context.draft.id}
      `;
      return mapPublication(row);
    });
  }
}

function mutationReceiptId(applicationId: string, actionId: string): string {
  return deterministicUuid(
    `payload:mutation-receipt:${applicationId.toLowerCase()}:${actionId.toLowerCase()}`,
  );
}
async function readMutationReceipt(
  sql: Sql,
  applicationId: string,
  actionId: string,
): Promise<PayloadMutationReceipt | null> {
  const id = mutationReceiptId(applicationId, actionId);
  const rows = await sql<
    Array<{
      content: unknown;
      source: string;
      evidence_company_id: string;
      action_company_id: string | null;
      app_company_id: string | null;
      request_sha256: string | null;
      approved_request_sha256: string | null;
      request: unknown;
      action_type: string | null;
    }>
  >`SELECT e.content, e.source, e.company_id AS evidence_company_id,
      a.company_id AS action_company_id, app.company_id AS app_company_id,
      a.request_sha256, a.approved_request_sha256, a.request, a.action_type
    FROM evidence_records e
    LEFT JOIN external_actions a ON a.application_id=e.application_id AND a.id=${actionId.toLowerCase()}
    LEFT JOIN applications app ON app.id=e.application_id
    WHERE e.application_id = ${applicationId.toLowerCase()} AND e.id = ${id}`;
  if (!rows[0]) return null;
  const receipt = PayloadMutationReceiptSchema.parse(rows[0].content);
  if (
    rows[0].source !== "payload:mutation_receipt" ||
    receipt.applicationId !== applicationId.toLowerCase() ||
    receipt.actionId !== actionId.toLowerCase() ||
    receipt.evidenceId !== id ||
    receipt.companyId !== rows[0].evidence_company_id ||
    receipt.companyId !== rows[0].action_company_id ||
    receipt.companyId !== rows[0].app_company_id ||
    rows[0].action_type !== payloadPublicationCapability ||
    receipt.requestSha256 !== rows[0].request_sha256 ||
    receipt.requestSha256 !== rows[0].approved_request_sha256 ||
    receipt.requestSha256 !== canonicalSha256(rows[0].request)
  )
    throw new Error("Mutation receipt scope mismatch");
  return receipt;
}

async function lockContext(
  sql: Sql,
  applicationId: string,
  assetId: string,
  locale: string,
): Promise<PayloadPublicationContext | null> {
  const rows = await sql<ContextRow[]>`
    SELECT to_jsonb(draft) AS draft, asset.status AS asset_status,
           controls.publishing_enabled, latest.status AS current_status,
           CASE WHEN variant.id IS NULL THEN NULL ELSE jsonb_build_object(
             'id', variant.id, 'status', variant.status,
             'sourceContentSha256', variant.source_content_sha256,
             'currentSourceContentSha256', asset.content_sha256,
             'payloadContentSha256', variant.payload_content_sha256
           ) END AS variant
      FROM payload_content_drafts draft
      JOIN assets asset
        ON asset.application_id = draft.application_id AND asset.id = draft.asset_id
      JOIN application_controls controls
        ON controls.application_id = draft.application_id
      LEFT JOIN localized_creative_variants variant
        ON variant.application_id = draft.application_id
       AND variant.source_asset_id = draft.asset_id
       AND variant.locale = draft.locale
      LEFT JOIN LATERAL (
        SELECT event.status FROM payload_publication_events event
         WHERE event.application_id = draft.application_id AND event.draft_id = draft.id
         ORDER BY event.occurred_at DESC, event.id DESC LIMIT 1
      ) latest ON true
     WHERE draft.application_id = ${applicationId}
       AND draft.asset_id = ${assetId} AND draft.locale = ${locale}
     FOR UPDATE OF draft
  `;
  const row = rows[0];
  if (!row) return null;
  const raw = row.draft as unknown as Record<string, unknown>;
  return {
    draft: PayloadContentDraftSchema.parse({
      id: raw.id,
      applicationId: raw.application_id,
      assetId: raw.asset_id,
      locale: raw.locale,
      documentKey: raw.document_key,
      providerDocumentId: raw.provider_document_id,
      remoteRevision: raw.remote_revision,
      status: raw.status,
      content: raw.content,
      contentSha256: raw.content_sha256,
      requestSha256: raw.request_sha256,
      lastIdempotencyKey: raw.last_idempotency_key,
      previewUrl: raw.preview_url,
      previewEvidenceId: raw.preview_evidence_id,
      createdAt: new Date(String(raw.created_at)).toISOString(),
      updatedAt: new Date(String(raw.updated_at)).toISOString(),
    }),
    assetStatus: row.asset_status,
    publishingEnabled: row.publishing_enabled,
    currentStatus: row.current_status ?? "draft",
    variant: row.variant,
  };
}

function mapPublication(row: PublicationRow): PayloadPublicationRecord {
  return PayloadPublicationRecordSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    actionId: row.action_id,
    draftId: row.draft_id,
    operation: row.operation,
    status: row.status,
    providerDocumentId: row.provider_document_id,
    remoteRevision: row.remote_revision,
    canonicalUrl: row.canonical_url,
    evidenceId: row.evidence_id,
    variantId: row.variant_id,
    compensatesActionId: row.compensates_action_id,
    occurredAt: row.occurred_at.toISOString(),
  });
}
