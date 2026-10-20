import { randomUUID } from "node:crypto";
import {
  parseCompanyDefinition,
  type CollectionCursor,
  type Evidence,
  type Provenance,
} from "@lantern/company-model";
import {
  CustomerVoiceEvidenceContentSchema,
  type CustomerVoicePrivacyRequest,
} from "@lantern/contracts";
import type { Sql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";
import { insertCompanyEvent } from "./company-event-store.js";
import { recordEvidenceInTransaction } from "./evidence-store.js";
import { PostgresMeasurementStore } from "./measurement-store.js";
import { readOwnedReviewCoverage } from "./owned-review-read.js";

export type CustomerVoiceItemState = {
  companyId: string;
  applicationId: string;
  provider: string;
  stream: string;
  connectionId: string | null;
  externalKeySha256: string;
  evidence: Evidence;
  lifecycle: "active" | "redacted" | "deleted";
  sourceUpdatedAt: string;
  seenAt: string;
};

export class CustomerVoiceConflictError extends Error {
  override readonly name = "CustomerVoiceConflictError";
}

export class CustomerVoiceItemNotFoundError extends Error {
  override readonly name = "CustomerVoiceItemNotFoundError";
}

export type CustomerVoicePrivacyResult = CustomerVoicePrivacyRequest & {
  companyId: string;
  applicationId: string;
  provider: string;
  stream: string;
  externalKeySha256: string;
  tombstoneEvidenceId: string;
  requestedBy: string;
  requestedAt: string;
  invalidatedMemoryCount: number;
};

type PrivacyRow = {
  request_id: string;
  company_id: string;
  application_id: string;
  provider: string;
  stream: string;
  external_key_sha256: string;
  target_evidence_id: string;
  tombstone_evidence_id: string;
  action: "redact" | "delete";
  reason: string;
  requested_by: string;
  requested_at: Date;
  invalidated_memory_count: number;
};

export async function recordCustomerVoiceItemInTransaction(
  transaction: Sql,
  input: CustomerVoiceItemState,
): Promise<"created" | "updated" | "unchanged" | "stale" | "suppressed"> {
  const privacyRequest = await transaction<Array<{ request_id: string }>>`
    SELECT request_id FROM customer_voice_privacy_requests
     WHERE application_id = ${input.applicationId}
       AND provider = ${input.provider} AND stream = ${input.stream}
       AND external_key_sha256 = ${input.externalKeySha256}
     LIMIT 1
  `;
  if (privacyRequest[0]) {
    await transaction`
      UPDATE customer_voice_items SET last_seen_at = GREATEST(last_seen_at, ${input.seenAt})
       WHERE application_id = ${input.applicationId}
         AND provider = ${input.provider} AND stream = ${input.stream}
         AND external_key_sha256 = ${input.externalKeySha256}
    `;
    return "suppressed";
  }
  const evidence = await recordEvidenceInTransaction(
    transaction,
    input.evidence,
  );
  const currentRows = await transaction<
    Array<{ current_evidence_id: string; source_updated_at: Date }>
  >`
    SELECT current_evidence_id, source_updated_at
      FROM customer_voice_items
     WHERE application_id = ${input.applicationId}
       AND provider = ${input.provider} AND stream = ${input.stream}
       AND external_key_sha256 = ${input.externalKeySha256}
     FOR UPDATE
  `;
  const current = currentRows[0];
  if (!current) {
    await transaction`
      INSERT INTO customer_voice_items (
        application_id, company_id, provider, stream, connection_id,
        external_key_sha256, current_evidence_id, lifecycle,
        source_updated_at, first_seen_at, last_seen_at
      ) VALUES (
        ${input.applicationId}, ${input.companyId}, ${input.provider},
        ${input.stream}, ${input.connectionId}, ${input.externalKeySha256},
        ${evidence.id}, ${input.lifecycle}, ${input.sourceUpdatedAt},
        ${input.seenAt}, ${input.seenAt}
      )
    `;
    return "created";
  }
  const incomingTime = new Date(input.sourceUpdatedAt).getTime();
  const currentTime = current.source_updated_at.getTime();
  if (incomingTime < currentTime) return "stale";
  if (incomingTime === currentTime) {
    if (current.current_evidence_id !== evidence.id) {
      throw new CustomerVoiceConflictError(
        "A customer voice source version changed without a newer timestamp",
      );
    }
    await transaction`
      UPDATE customer_voice_items SET last_seen_at = GREATEST(last_seen_at, ${input.seenAt})
       WHERE application_id = ${input.applicationId}
         AND provider = ${input.provider} AND stream = ${input.stream}
         AND external_key_sha256 = ${input.externalKeySha256}
    `;
    return "unchanged";
  }
  await transaction`
    UPDATE customer_voice_items SET current_evidence_id = ${evidence.id},
           lifecycle = ${input.lifecycle}, source_updated_at = ${input.sourceUpdatedAt},
           last_seen_at = GREATEST(last_seen_at, ${input.seenAt})
     WHERE application_id = ${input.applicationId}
       AND provider = ${input.provider} AND stream = ${input.stream}
       AND external_key_sha256 = ${input.externalKeySha256}
  `;
  return "updated";
}

export class PostgresCustomerVoiceStore {
  ownedReviewCoverage(applicationId: string, now = new Date()) {
    return readOwnedReviewCoverage(this.sql, applicationId, now);
  }
  private readonly cursors: PostgresMeasurementStore;

  constructor(private readonly sql: Sql) {
    this.cursors = new PostgresMeasurementStore(sql);
  }

  getCursor(applicationId: string, provider: string, stream: string) {
    return this.cursors.getCursor(applicationId, provider, stream);
  }

  recordCollectionSuccess(cursor: CollectionCursor) {
    return this.cursors.recordCollectionSuccess(cursor);
  }

  recordCollectionFailure(cursor: CollectionCursor) {
    return this.cursors.recordCollectionFailure(cursor);
  }

  async recordItem(
    input: CustomerVoiceItemState,
  ): Promise<"created" | "updated" | "unchanged" | "stale" | "suppressed"> {
    return this.sql.begin((rawTransaction) =>
      recordCustomerVoiceItemInTransaction(
        rawTransaction as unknown as Sql,
        input,
      ),
    );
  }

  async requestPrivacyAction(input: {
    companyId: string;
    applicationId: string;
    request: CustomerVoicePrivacyRequest;
    requestedBy: string;
    requestedAt?: string;
  }): Promise<CustomerVoicePrivacyResult> {
    const requestedAt = input.requestedAt ?? new Date().toISOString();
    return this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      const replay = await transaction<PrivacyRow[]>`
        SELECT * FROM customer_voice_privacy_requests
         WHERE request_id = ${input.request.requestId}
      `;
      if (replay[0]) {
        if (
          replay[0].application_id !== input.applicationId ||
          replay[0].target_evidence_id !== input.request.evidenceId ||
          replay[0].action !== input.request.action
        ) {
          throw new CustomerVoiceConflictError(
            "Privacy request ID was already used for another target",
          );
        }
        return mapPrivacyResult(replay[0]);
      }
      const duplicate = await transaction<PrivacyRow[]>`
        SELECT * FROM customer_voice_privacy_requests
         WHERE application_id = ${input.applicationId}
           AND target_evidence_id = ${input.request.evidenceId}
           AND action = ${input.request.action}
      `;
      if (duplicate[0]) return mapPrivacyResult(duplicate[0]);

      const items = await transaction<
        Array<{
          company_id: string;
          provider: string;
          stream: string;
          external_key_sha256: string;
          source: string;
          content: Evidence["content"];
          content_sha256: string;
        }>
      >`
        SELECT item.company_id, item.provider, item.stream,
               item.external_key_sha256, evidence.source, evidence.content,
               evidence.content_sha256
          FROM customer_voice_items item
          JOIN evidence_records evidence
            ON evidence.application_id = item.application_id
           AND evidence.id = item.current_evidence_id
         WHERE item.application_id = ${input.applicationId}
           AND item.company_id = ${input.companyId}
           AND item.current_evidence_id = ${input.request.evidenceId}
         FOR UPDATE OF item
      `;
      const item = items[0];
      if (!item) {
        throw new CustomerVoiceItemNotFoundError(
          "Current customer voice evidence was not found in application scope",
        );
      }
      const current = CustomerVoiceEvidenceContentSchema.parse(item.content);
      const lifecycle =
        input.request.action === "delete" ? "deleted" : "redacted";
      const content = CustomerVoiceEvidenceContentSchema.parse({
        kind: "customer_voice",
        schemaVersion: "1.0.0",
        sourceKind: current.sourceKind,
        provider: item.provider,
        externalKeySha256: item.external_key_sha256,
        lifecycle,
        rating: null,
        locale: null,
        text: null,
        redactions: {},
        untrusted: true,
      });
      const tombstoneEvidenceId = randomUUID();
      const provenance: readonly Provenance[] = [
        {
          kind: "evidence",
          source: input.request.evidenceId,
          observedAt: requestedAt,
          contentSha256: item.content_sha256,
          revision: `operator-${input.request.action}`,
        },
      ];
      const tombstone = parseCompanyDefinition<Evidence>("Evidence", {
        id: tombstoneEvidenceId,
        type: "evidence",
        schemaVersion: "1.0.0",
        companyId: input.companyId,
        applicationId: input.applicationId,
        createdAt: requestedAt,
        createdBy: { kind: "human", id: input.requestedBy },
        traceId: input.request.requestId,
        causationId: null,
        correlationId: input.request.requestId,
        provenance,
        source: item.source,
        observedAt: requestedAt,
        content,
        contentSha256: canonicalSha256(content),
        confidence: 1,
        sensitivity: "internal",
        artifactId: null,
        expiresAt: null,
      });
      await recordEvidenceInTransaction(transaction, tombstone);
      await transaction`
        UPDATE customer_voice_items
           SET current_evidence_id = ${tombstoneEvidenceId},
               lifecycle = ${lifecycle}, source_updated_at = ${requestedAt},
               last_seen_at = GREATEST(last_seen_at, ${requestedAt})
         WHERE application_id = ${input.applicationId}
           AND provider = ${item.provider} AND stream = ${item.stream}
           AND external_key_sha256 = ${item.external_key_sha256}
      `;

      const invalidated = await transaction<Array<{ id: string }>>`
        WITH affected AS (
          SELECT DISTINCT memory.id
            FROM memory_records memory
            JOIN memory_evidence link ON link.memory_id = memory.id
            JOIN evidence_records evidence ON evidence.id = link.evidence_id
           WHERE memory.company_id = ${input.companyId}
             AND (memory.application_id = ${input.applicationId} OR memory.application_id IS NULL)
             AND memory.invalidated_at IS NULL
             AND (
               (
                 evidence.application_id = ${input.applicationId}
                 AND evidence.content ->> 'kind' = 'customer_voice'
                 AND evidence.content ->> 'provider' = ${item.provider}
                 AND evidence.content ->> 'externalKeySha256' = ${item.external_key_sha256}
               )
               OR (
                memory.application_id = ${input.applicationId}
                AND memory.company_id = ${input.companyId}
                AND EXISTS (
                  SELECT 1
                    FROM store_listing_owned_review_observations observation
                    JOIN store_listing_owned_review_sources lineage
                      ON lineage.application_id = observation.application_id
                     AND lineage.snapshot_id = observation.snapshot_id
                    JOIN evidence_records source_evidence
                      ON source_evidence.application_id = lineage.application_id
                     AND source_evidence.company_id = observation.company_id
                     AND source_evidence.id = lineage.evidence_id
                   WHERE observation.application_id = ${input.applicationId}
                     AND observation.company_id = ${input.companyId}
                     AND observation.evidence_id = link.evidence_id
                     AND source_evidence.content ->> 'kind' = 'customer_voice'
                     AND source_evidence.content ->> 'provider' = ${item.provider}
                     AND source_evidence.content ->> 'externalKeySha256' = ${item.external_key_sha256}
                )
               )
             )
        )
        UPDATE memory_records memory
           SET invalidated_at = ${requestedAt},
               invalidation_reason = ${`customer_voice_privacy:${input.request.action}`}
          FROM affected WHERE memory.id = affected.id
        RETURNING memory.id
      `;
      for (const memory of invalidated) {
        await transaction`
          INSERT INTO memory_outbox (memory_id, operation, payload)
          VALUES (
            ${memory.id}, 'invalidate',
            ${transaction.json({ reason: `customer_voice_privacy:${input.request.action}` })}
          )
        `;
      }
      const rows = await transaction<PrivacyRow[]>`
        INSERT INTO customer_voice_privacy_requests (
          request_id, company_id, application_id, provider, stream,
          external_key_sha256, target_evidence_id, tombstone_evidence_id,
          action, reason, requested_by, requested_at, invalidated_memory_count
        ) VALUES (
          ${input.request.requestId}, ${input.companyId}, ${input.applicationId},
          ${item.provider}, ${item.stream}, ${item.external_key_sha256},
          ${input.request.evidenceId}, ${tombstoneEvidenceId},
          ${input.request.action}, ${input.request.reason}, ${input.requestedBy},
          ${requestedAt}, ${invalidated.length}
        ) RETURNING *
      `;
      await insertCompanyEvent(transaction, {
        companyId: input.companyId,
        applicationId: input.applicationId,
        runId: null,
        eventType: "evidence.customer_voice.privacy_applied",
        aggregateType: "customer_voice_privacy_request",
        aggregateId: input.request.requestId,
        idempotencyKey: input.request.requestId,
        payload: {
          action: input.request.action,
          targetEvidenceId: input.request.evidenceId,
          tombstoneEvidenceId,
          invalidatedMemoryCount: invalidated.length,
        },
        occurredAt: requestedAt,
      });
      const storedRequest = rows[0];
      if (!storedRequest)
        throw new Error("Privacy request insert returned no record");
      return mapPrivacyResult(storedRequest);
    });
  }
}

function mapPrivacyResult(row: PrivacyRow): CustomerVoicePrivacyResult {
  return {
    requestId: row.request_id,
    companyId: row.company_id,
    applicationId: row.application_id,
    provider: row.provider,
    stream: row.stream,
    externalKeySha256: row.external_key_sha256,
    evidenceId: row.target_evidence_id,
    tombstoneEvidenceId: row.tombstone_evidence_id,
    action: row.action,
    reason: row.reason,
    requestedBy: row.requested_by,
    requestedAt: row.requested_at.toISOString(),
    invalidatedMemoryCount: row.invalidated_memory_count,
  };
}
