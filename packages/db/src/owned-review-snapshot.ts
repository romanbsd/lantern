import { randomUUID } from "node:crypto";
import { parseCompanyDefinition, type Evidence } from "@lantern/company-model";
import {
  ownedReviewRatingObservationCollectorId,
  ownedReviewRatingObservationSource,
  type OwnedReviewRatingObservationContent,
  type OwnedReviewRatingObservationEvidenceContent,
} from "@lantern/contracts";
import {
  buildOwnedReviewRatingObservation,
  buildOwnedReviewRatingObservationEvidenceContent,
  ownedReviewRatingObservationSha256,
} from "@lantern/core";
import type { Sql, TransactionSql } from "postgres";
import { canonicalJson, canonicalSha256 } from "./canonical-json.js";
import {
  EvidenceContentTooLargeError,
  recordEvidenceInTransaction,
} from "./evidence-store.js";
import type { OwnedReviewCapture } from "./owned-review-read.js";

type Query = Sql | TransactionSql;

export type OwnedReviewSnapshotIdentity = {
  applicationId: string;
  companyId: string;
  snapshotId: string;
  revisionSha256: string;
  sourceRevision: string;
  listingEvidence: Evidence;
  capture: OwnedReviewCapture;
};

function createOwnedReviewRatingSnapshotEvidence(
  input: OwnedReviewSnapshotIdentity,
): {
  evidence: Evidence;
  fullContent: OwnedReviewRatingObservationContent;
  compactContent: OwnedReviewRatingObservationEvidenceContent;
  observationSha256: string;
} {
  const fullContent = buildOwnedReviewRatingObservation({
    applicationId: input.applicationId,
    listingSnapshotId: input.snapshotId,
    listingRevisionSha256: input.revisionSha256,
    coverage: input.capture.coverage,
    sourceAccountIdentity: input.capture.accountIdentity,
    sourceManifestRevision: input.capture.manifestRevision,
    sourceEvidenceRefs: input.capture.sourceEvidenceRefs,
    overflowEvidenceRef: input.capture.overflowEvidenceRef,
  });
  const observationSha256 = ownedReviewRatingObservationSha256(fullContent);
  const compactContent =
    buildOwnedReviewRatingObservationEvidenceContent(fullContent);
  const evidence = parseCompanyDefinition<Evidence>("Evidence", {
    id: randomUUID(),
    type: "evidence",
    schemaVersion: "1.0.0",
    companyId: input.companyId,
    applicationId: input.applicationId,
    createdAt: input.capture.sampledAt,
    createdBy: { kind: "service", id: ownedReviewRatingObservationCollectorId },
    traceId: input.listingEvidence.traceId,
    causationId: input.listingEvidence.causationId,
    correlationId: input.listingEvidence.correlationId,
    provenance: [
      {
        kind: "evidence",
        source: input.listingEvidence.id,
        observedAt: input.listingEvidence.observedAt,
        contentSha256: input.listingEvidence.contentSha256,
        revision: input.sourceRevision,
      },
      {
        kind: "tool",
        source: "owned-review-rating-observation",
        observedAt: input.capture.sampledAt,
        contentSha256: observationSha256,
        revision: input.capture.manifestRevision,
      },
    ],
    source: ownedReviewRatingObservationSource,
    observedAt: input.capture.sampledAt,
    content: compactContent,
    contentSha256: canonicalSha256(compactContent),
    confidence: 1,
    sensitivity: "internal",
    artifactId: null,
    expiresAt: null,
  });
  if (
    Buffer.byteLength(canonicalJson(fullContent), "utf8") > 200 * 1_024 ||
    Buffer.byteLength(canonicalJson(compactContent), "utf8") > 32 * 1_024
  ) {
    throw new EvidenceContentTooLargeError(
      "Owned review observation exceeds its scoped canonical content limit",
    );
  }
  return { evidence, fullContent, compactContent, observationSha256 };
}

async function insertOwnedReviewRatingObservation(
  sql: Query,
  input: OwnedReviewSnapshotIdentity,
  built: ReturnType<typeof createOwnedReviewRatingSnapshotEvidence>,
): Promise<void> {
  const content = built.fullContent;
  await sql`
    INSERT INTO store_listing_owned_review_observations (
      application_id, snapshot_id, evidence_id, listing_evidence_id,
      company_id, connection_id, collection_run_id, source_account_identity,
      manifest_revision, sampled_at, window_start, window_end,
      observation_sha256, full_content, evidence_content
    ) VALUES (
      ${input.applicationId}, ${input.snapshotId}, ${built.evidence.id},
      ${input.listingEvidence.id}, ${input.companyId},
      ${input.capture.connectionId}, ${input.listingEvidence.causationId},
      ${input.capture.accountIdentity}, ${input.capture.manifestRevision},
      ${input.capture.sampledAt}, ${content.windowStart}, ${content.windowEnd},
      ${built.observationSha256}, ${sql.json(content)},
      ${sql.json(built.compactContent)}
    )
  `;
  const sourceRows = [
    ...input.capture.sourceEvidenceRefs.map((source) => ({
      evidence_id: source.evidenceId,
      content_sha256: source.contentSha256,
      observed_at: source.observedAt,
      source_updated_at: source.sourceUpdatedAt,
      collection_run_id: source.collectionRunId,
      is_overflow: false,
    })),
    ...(input.capture.overflowEvidenceRef
      ? [
          {
            evidence_id: input.capture.overflowEvidenceRef.evidenceId,
            content_sha256: input.capture.overflowEvidenceRef.contentSha256,
            observed_at: input.capture.overflowEvidenceRef.observedAt,
            source_updated_at:
              input.capture.overflowEvidenceRef.sourceUpdatedAt,
            collection_run_id:
              input.capture.overflowEvidenceRef.collectionRunId,
            is_overflow: true,
          },
        ]
      : []),
  ];
  if (sourceRows.length === 0) return;
  await sql`
    INSERT INTO store_listing_owned_review_sources (
      application_id, snapshot_id, evidence_id, content_sha256,
      observed_at, source_updated_at, collection_run_id, is_overflow
    )
    SELECT ${input.applicationId}::uuid, ${input.snapshotId}::uuid,
      source.evidence_id, source.content_sha256,
      source.observed_at::text::timestamptz,
      source.source_updated_at::text::timestamptz,
      source.collection_run_id, source.is_overflow
    FROM jsonb_to_recordset(${sql.json(sourceRows)}::jsonb) AS source(
      evidence_id uuid, content_sha256 text, observed_at text,
      source_updated_at text, collection_run_id uuid, is_overflow boolean
    )
  `;
}

export async function recordOwnedReviewRatingObservation(
  sql: Query,
  input: OwnedReviewSnapshotIdentity,
): Promise<string> {
  const built = createOwnedReviewRatingSnapshotEvidence(input);
  await recordEvidenceInTransaction(sql, built.evidence);
  await insertOwnedReviewRatingObservation(sql, input, built);
  return built.evidence.id;
}
