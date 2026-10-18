import { createHash } from "node:crypto";
import type { Evidence } from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import { PAID_MEDIA_PROVIDER_PREVIEW_EVIDENCE_SOURCE } from "@lantern/contracts";
import { isReleaseObjectEvidenceSource } from "@lantern/core";
import type { Sql, TransactionSql } from "postgres";
import { canonicalJson, canonicalSha256 } from "./canonical-json.js";
import { insertCompanyEvent } from "./company-event-store.js";
import { requireTransactionHandle } from "./transaction-handle.js";
import {
  lockReleaseObjectEvidence,
  releaseObjectIdentityFromContent,
} from "./release-object-locks.js";

export const MAX_EVIDENCE_CONTENT_BYTES = 32 * 1_024;
export const MODEL_EVIDENCE_BATCH_LIMIT = 200;

type EvidenceRow = {
  id: string;
  company_id: string;
  application_id: string;
  source: string;
  observed_at: Date;
  content: Evidence["content"];
  content_sha256: string;
  confidence: number;
  sensitivity: Evidence["sensitivity"];
  artifact_id: string | null;
  expires_at: Date | null;
  provenance: Evidence["provenance"];
  trace_id: string;
  causation_id: string | null;
  correlation_id: string | null;
  created_by_kind: Evidence["createdBy"]["kind"];
  created_by_id: string;
  created_at: Date;
};

export class EvidenceNotFoundError extends Error {
  override readonly name = "EvidenceNotFoundError";
}

export class EvidenceContentTooLargeError extends Error {
  override readonly name = "EvidenceContentTooLargeError";
}

export class EvidenceDigestMismatchError extends Error {
  override readonly name = "EvidenceDigestMismatchError";
}

export class EvidenceIdempotencyConflictError extends Error {
  override readonly name = "EvidenceIdempotencyConflictError";
}

/**
 * Derives a stable evidence ID from (applicationId, operation, idempotencyKey) so repeated calls with an
 * unchanged idempotency key collide on the same row via the existing (application_id, id)
 * primary key, without an `idempotency_key` column migration.
 */
export function deriveIdempotentEvidenceId(
  applicationId: string,
  operation: string,
  idempotencyKey: string,
): string {
  const digest = createHash("sha256")
    .update(`${applicationId}:${operation}:${idempotencyKey}`)
    .digest();
  const bytes = digest.subarray(0, 16);
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x50, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
  const hex = bytes.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

export class PostgresEvidenceStore {
  constructor(private readonly sql: Sql) {}

  async record(raw: Evidence): Promise<Evidence> {
    return this.sql.begin(async (rawTransaction) => {
      return recordEvidenceInTransaction(rawTransaction, raw);
    });
  }

  /** Newest validation-only observations for one application-owned draft. */
  async listPaidMediaProviderPreviews(
    applicationId: string,
    draftId: string,
    limit = 20,
  ): Promise<readonly Evidence[]> {
    const rows = await this.sql<EvidenceRow[]>`
      SELECT id, company_id, application_id, source, observed_at, content,
             content_sha256, confidence, sensitivity, artifact_id, expires_at,
             provenance, trace_id, causation_id, correlation_id,
             created_by_kind, created_by_id, created_at
      FROM evidence_records
      WHERE application_id = ${applicationId}
        AND source = ${PAID_MEDIA_PROVIDER_PREVIEW_EVIDENCE_SOURCE}
        AND content ->> 'draftId' = ${draftId}
        AND (expires_at IS NULL OR expires_at > clock_timestamp())
      ORDER BY created_at DESC, id DESC
      LIMIT ${Math.min(Math.max(limit, 1), 100)}
    `;
    return rows.map(mapEvidence);
  }

  async list(applicationId: string, limit = 100): Promise<readonly Evidence[]> {
    const rows = await this.sql<EvidenceRow[]>`
      SELECT id, company_id, application_id, source, observed_at, content,
             content_sha256, confidence, sensitivity, artifact_id, expires_at,
             provenance, trace_id, causation_id, correlation_id,
             created_by_kind, created_by_id, created_at
      FROM evidence_records
      WHERE application_id = ${applicationId}
        AND (expires_at IS NULL OR expires_at > clock_timestamp())
       ORDER BY observed_at DESC, id
       LIMIT ${Math.min(Math.max(limit, 1), 500)}
    `;
    return rows.map(mapEvidence);
  }

  async listForModel(
    applicationId: string,
    limit = 100,
  ): Promise<readonly Evidence[]> {
    const rows = await this.sql<EvidenceRow[]>`
      SELECT evidence.id, evidence.company_id, evidence.application_id,
             evidence.source, evidence.observed_at, evidence.content,
             evidence.content_sha256, evidence.confidence,
             evidence.sensitivity, evidence.artifact_id, evidence.expires_at,
             evidence.provenance, evidence.trace_id, evidence.causation_id,
             evidence.correlation_id, evidence.created_by_kind,
             evidence.created_by_id, evidence.created_at
      FROM evidence_records evidence
      WHERE evidence.application_id = ${applicationId}
        AND (evidence.expires_at IS NULL OR evidence.expires_at > clock_timestamp())
         AND (
           evidence.source NOT LIKE 'customer_voice:%'
           OR EXISTS (
             SELECT 1 FROM customer_voice_items item
              WHERE item.application_id = evidence.application_id
                AND item.current_evidence_id = evidence.id
                AND item.lifecycle = 'active'
           )
         )
         AND (
           evidence.source NOT LIKE 'social_listening:%'
           OR EXISTS (
             SELECT 1 FROM social_listening_mentions item
              WHERE item.application_id = evidence.application_id
                AND item.current_evidence_id = evidence.id
                AND item.lifecycle = 'active'
           )
         )
       ORDER BY evidence.observed_at DESC, evidence.id
       LIMIT ${Math.min(Math.max(limit, 1), 500)}
    `;
    return rows.map(mapEvidence);
  }

  async getManyForModel(
    applicationId: string,
    evidenceIds: readonly string[],
  ): Promise<readonly Evidence[]> {
    if (evidenceIds.length === 0) return [];
    const uniqueIds = [...new Set(evidenceIds)].slice(
      0,
      MODEL_EVIDENCE_BATCH_LIMIT,
    );
    const rows = await this.sql<EvidenceRow[]>`
      SELECT evidence.id, evidence.company_id, evidence.application_id,
             evidence.source, evidence.observed_at, evidence.content,
             evidence.content_sha256, evidence.confidence,
             evidence.sensitivity, evidence.artifact_id, evidence.expires_at,
             evidence.provenance, evidence.trace_id, evidence.causation_id,
             evidence.correlation_id, evidence.created_by_kind,
             evidence.created_by_id, evidence.created_at
      FROM evidence_records evidence
      WHERE evidence.application_id = ${applicationId}
        AND evidence.id = ANY(${uniqueIds}::uuid[])
        AND (evidence.expires_at IS NULL OR evidence.expires_at > clock_timestamp())
         AND evidence.sensitivity IN ('public', 'internal')
         AND (
           evidence.source NOT LIKE 'customer_voice:%'
           OR EXISTS (
             SELECT 1 FROM customer_voice_items item
              WHERE item.application_id = evidence.application_id
                AND item.current_evidence_id = evidence.id
                AND item.lifecycle = 'active'
           )
         )
         AND (
           evidence.source NOT LIKE 'social_listening:%'
           OR EXISTS (
             SELECT 1 FROM social_listening_mentions item
              WHERE item.application_id = evidence.application_id
                AND item.current_evidence_id = evidence.id
                AND item.lifecycle = 'active'
           )
         )
       ORDER BY array_position(${uniqueIds}::uuid[], evidence.id)
    `;
    return rows.map(mapEvidence);
  }

  async get(applicationId: string, id: string): Promise<Evidence | null> {
    return readEvidenceInTransaction(this.sql, applicationId, id);
  }

  /**
   * The newest unexpired record of one provider source for one release object.
   * A citation of an older record cannot prove current provider state, so
   * callers compare the cited record against this row. A record the database's
   * clock has not reached yet is excluded: it is not fresh, so it cannot be
   * cited, and it must not supersede one that can. Capture order breaks an
   * observation-time tie, so two records sharing an observation time are
   * ordered by when they were written rather than by their random IDs.
   */
  async getNewestReleaseObservation(
    applicationId: string,
    source: string,
    release: { artifactId: string; track: string; versionCode: number },
  ): Promise<Evidence | null> {
    const rows = await this.sql<EvidenceRow[]>`
      SELECT id, company_id, application_id, source, observed_at, content,
             content_sha256, confidence, sensitivity, artifact_id, expires_at,
             provenance, trace_id, causation_id, correlation_id,
             created_by_kind, created_by_id, created_at
      FROM evidence_records
      WHERE application_id = ${applicationId}
        AND source = ${source}
        AND content ->> 'artifactId' = ${release.artifactId}
        AND content ->> 'track' = ${release.track}
        AND content ->> 'versionCode' = ${String(release.versionCode)}
        AND observed_at <= clock_timestamp()
        AND (expires_at IS NULL OR expires_at > clock_timestamp())
      ORDER BY observed_at DESC, created_at DESC, id DESC
      LIMIT 1
    `;
    return rows[0] ? mapEvidence(rows[0]) : null;
  }

  async requireAll(
    applicationId: string,
    evidenceIds: readonly string[],
  ): Promise<void> {
    if (evidenceIds.length === 0) return;
    const rows = await this.sql<Array<{ id: string }>>`
      SELECT id FROM evidence_records
      WHERE application_id = ${applicationId} AND id = ANY(${this.sql.array([...evidenceIds])}::uuid[])
        AND (expires_at IS NULL OR expires_at > clock_timestamp())
    `;
    const found = new Set(rows.map((row) => row.id));
    const missing = [...new Set(evidenceIds)].filter((id) => !found.has(id));
    if (missing.length > 0) {
      throw new EvidenceNotFoundError(
        `Evidence is missing from application ${applicationId}: ${missing.join(", ")}`,
      );
    }
  }
}

/**
 * Reads one unexpired record inside a caller's transaction, so a writer can
 * check what it is about to insert against what is already committed without
 * leaving the transaction that serialises it.
 */
export async function readEvidenceInTransaction(
  transaction: Sql | TransactionSql,
  applicationId: string,
  id: string,
): Promise<Evidence | null> {
  const rows = await transaction<EvidenceRow[]>`
    SELECT id, company_id, application_id, source, observed_at, content,
           content_sha256, confidence, sensitivity, artifact_id, expires_at,
           provenance, trace_id, causation_id, correlation_id,
           created_by_kind, created_by_id, created_at
    FROM evidence_records
    WHERE application_id = ${applicationId}
      AND id = ${id}
      AND (expires_at IS NULL OR expires_at > clock_timestamp())
  `;
  return rows[0] ? mapEvidence(rows[0]) : null;
}

/**
 * Records one immutable evidence record inside the caller's transaction: the
 * insert, the `evidence.recorded` event, and — for a release-object record —
 * the lock it queues behind are one atomic write, so the handle has to be a
 * transaction in flight. Every statement here belongs to that write, so the
 * guard is unconditional; a pool-level handle would autocommit the record and
 * its event separately and release any lock as soon as its statement returned.
 * Several callers hold a transaction they type as `Sql` — those stores predate
 * the `TransactionSql` distinction — so the parameter stays a union and the
 * runtime check, not the type, is what refuses a pool connection.
 */
export async function recordEvidenceInTransaction(
  transaction: Sql | TransactionSql,
  raw: Evidence,
): Promise<Evidence> {
  requireTransactionHandle(transaction, "recordEvidenceInTransaction");
  const evidence = parseCompanyDefinition<Evidence>("Evidence", raw);
  const contentBytes = Buffer.byteLength(canonicalJson(evidence.content));
  if (contentBytes > MAX_EVIDENCE_CONTENT_BYTES) {
    throw new EvidenceContentTooLargeError(
      `Evidence content exceeds ${String(MAX_EVIDENCE_CONTENT_BYTES)} bytes`,
    );
  }
  if (canonicalSha256(evidence.content) !== evidence.contentSha256) {
    throw new EvidenceDigestMismatchError(
      `Evidence ${evidence.id} content digest does not match contentSha256`,
    );
  }
  // A release-object record is ordered against the other records of the same
  // release, so recording one queues behind a transition that is committing
  // against the newest record of that release rather than landing inside it.
  if (isReleaseObjectEvidenceSource(evidence.source)) {
    const release = releaseObjectIdentityFromContent(evidence.content);
    if (release) {
      await lockReleaseObjectEvidence(
        transaction,
        evidence.applicationId,
        release,
      );
    }
  }
  // The table has both scoped and global ID uniqueness. Serialize identical
  // scoped writes so concurrent replay cannot race the secondary unique index.
  await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${`${evidence.applicationId}:evidence:${evidence.id}`}, 0))`;
  const rows = await transaction<EvidenceRow[]>`
    INSERT INTO evidence_records (
      application_id, id, company_id, source, observed_at, content, content_sha256,
      confidence, sensitivity, artifact_id, expires_at, provenance,
      trace_id, causation_id, correlation_id, created_by_kind,
      created_by_id, created_at
    ) VALUES (
      ${evidence.applicationId}, ${evidence.id}, ${evidence.companyId},
      ${evidence.source}, ${evidence.observedAt}, ${transaction.json(evidence.content)}, ${evidence.contentSha256},
      ${evidence.confidence}, ${evidence.sensitivity}, ${evidence.artifactId ?? null},
      ${evidence.expiresAt ?? null}, ${transaction.json(evidence.provenance as never)},
      ${evidence.traceId}, ${evidence.causationId}, ${evidence.correlationId},
      ${evidence.createdBy.kind}, ${evidence.createdBy.id}, ${evidence.createdAt}
    )
    ON CONFLICT (application_id, id) DO UPDATE
      SET source = EXCLUDED.source
      WHERE evidence_records.content_sha256 = EXCLUDED.content_sha256
    RETURNING id, company_id, application_id, source, observed_at, content,
              content_sha256, confidence, sensitivity, artifact_id,
              expires_at, provenance, trace_id, causation_id,
              correlation_id, created_by_kind, created_by_id, created_at
  `;
  const stored = rows[0];
  if (!stored) {
    throw new EvidenceIdempotencyConflictError(
      `Evidence ${evidence.id} already exists with different content`,
    );
  }
  // Causation may identify a tool call/action, not a run. Never put an
  // unresolved or foreign cause into the event's run foreign key.
  await insertCompanyEvent(
    transaction,
    {
      companyId: evidence.companyId,
      applicationId: evidence.applicationId,
      runId: null,
      eventType: "evidence.recorded",
      aggregateType: "evidence",
      aggregateId: evidence.id,
      idempotencyKey: evidence.id,
      payload: {
        contentSha256: evidence.contentSha256,
        source: evidence.source,
        causationId: evidence.causationId,
      },
      occurredAt: evidence.createdAt,
    },
    evidence.causationId ? { runCausationId: evidence.causationId } : {},
  );
  return mapEvidence(stored);
}

export { mapEvidence as readEvidenceRecord };
function mapEvidence(row: EvidenceRow): Evidence {
  return parseCompanyDefinition<Evidence>("Evidence", {
    id: row.id,
    type: "evidence",
    schemaVersion: "1.0.0",
    companyId: row.company_id,
    applicationId: row.application_id,
    createdAt: row.created_at.toISOString(),
    createdBy: { kind: row.created_by_kind, id: row.created_by_id },
    traceId: row.trace_id,
    causationId: row.causation_id,
    correlationId: row.correlation_id,
    provenance: row.provenance,
    source: row.source,
    observedAt: row.observed_at.toISOString(),
    content: row.content,
    contentSha256: row.content_sha256,
    confidence: row.confidence,
    sensitivity: row.sensitivity,
    artifactId: row.artifact_id,
    expiresAt: row.expires_at?.toISOString() ?? null,
  });
}
