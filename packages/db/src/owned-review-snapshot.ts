import { randomUUID } from "node:crypto";
import { parseCompanyDefinition, type Evidence } from "@lantern/company-model";
import {
  OwnedReviewRatingObservationContentSchema,
  OwnedReviewRatingObservationEvidenceContentSchema,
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
import type { StoreListingSnapshot } from "@lantern/contracts";

type Query = Sql | TransactionSql;

export type OwnedReviewSnapshotIdentity = {
  applicationId: string;
  companyId: string;
  snapshotId: string;
  revisionSha256: string;
  listingEvidence: Evidence;
  capture: OwnedReviewCapture;
};

export type OwnedReviewRatingSnapshotDto =
  | {
      status: "available";
      evidenceId: string;
      content: OwnedReviewRatingObservationEvidenceContent;
    }
  | { status: "unavailable"; evidenceId: string };

export function createOwnedReviewRatingSnapshotEvidence(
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
        revision: String(
          (input.listingEvidence.content as Record<string, unknown>)
            .sourceRevision,
        ),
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

export async function insertOwnedReviewRatingObservation(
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
  for (const source of input.capture.sourceEvidenceRefs) {
    await insertSourceReference(sql, input, source, false);
  }
  if (input.capture.overflowEvidenceRef) {
    await insertSourceReference(
      sql,
      input,
      input.capture.overflowEvidenceRef,
      true,
    );
  }
}

async function insertSourceReference(
  sql: Query,
  input: OwnedReviewSnapshotIdentity,
  source: OwnedReviewCapture["sourceEvidenceRefs"][number],
  overflow: boolean,
): Promise<void> {
  await sql`
    INSERT INTO store_listing_owned_review_sources (
      application_id, snapshot_id, evidence_id, content_sha256,
      observed_at, source_updated_at, collection_run_id, is_overflow
    ) VALUES (
      ${input.applicationId}, ${input.snapshotId}, ${source.evidenceId},
      ${source.contentSha256}, ${source.observedAt}::text::timestamptz,
      ${source.sourceUpdatedAt}::text::timestamptz,
      ${source.collectionRunId}, ${overflow}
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

export type OwnedReviewObservationBatchRow = {
  application_id: string;
  evidence_id: string;
  observation_sha256: string;
  full_content: unknown;
  evidence_content: unknown;
  stored_evidence_content: unknown;
  evidence_content_sha256: string;
  evidence_company_id: string;
  evidence_observed_at: Date | string;
  evidence_sensitivity: string;
  evidence_source: string;
  evidence_created_by_id: string;
  is_current: boolean;
};

export function verifiedOwnedReviewRatingEvidenceContent(
  row: OwnedReviewObservationBatchRow,
): OwnedReviewRatingObservationEvidenceContent | null {
  const payload = verifyOwnedReviewRatingPayload({
    full: row.full_content,
    compact: row.evidence_content,
    storedEvidence: row.stored_evidence_content,
    observationSha256: row.observation_sha256,
    evidenceSha256: row.evidence_content_sha256,
    evidenceObservedAt: row.evidence_observed_at,
  });
  if (
    !payload ||
    !row.is_current ||
    row.evidence_source !== ownedReviewRatingObservationSource ||
    row.evidence_created_by_id !== ownedReviewRatingObservationCollectorId ||
    row.evidence_sensitivity !== "internal" ||
    row.evidence_company_id === ""
  ) {
    return null;
  }
  return payload;
}

export function isOwnedReviewRatingCandidate(evidence: Evidence): boolean {
  return (
    evidence.source === ownedReviewRatingObservationSource ||
    (typeof evidence.content === "object" &&
      evidence.content !== null &&
      "kind" in evidence.content &&
      evidence.content.kind === "owned_review_rating_observation")
  );
}

export function timestampToIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function verifyOwnedReviewRatingPayload(input: {
  full: unknown;
  compact: unknown;
  storedEvidence: unknown;
  observationSha256: string;
  evidenceSha256: string;
  evidenceObservedAt: Date | string;
}): OwnedReviewRatingObservationEvidenceContent | null {
  const full = OwnedReviewRatingObservationContentSchema.safeParse(input.full);
  const compact = OwnedReviewRatingObservationEvidenceContentSchema.safeParse(
    input.compact,
  );
  if (!full.success || !compact.success) return null;
  const fullSha = canonicalSha256(full.data);
  const projected = buildOwnedReviewRatingObservationEvidenceContent(full.data);
  if (
    fullSha !== input.observationSha256 ||
    compact.data.observationSha256 !== fullSha ||
    canonicalJson(projected) !== canonicalJson(compact.data) ||
    canonicalJson(input.storedEvidence) !== canonicalJson(compact.data) ||
    canonicalSha256(compact.data) !== input.evidenceSha256 ||
    timestampToIso(input.evidenceObservedAt) !== compact.data.sampledAt
  ) {
    return null;
  }
  return compact.data;
}

export async function filterCurrentOwnedReviewRatingEvidence(
  sql: Query,
  applicationId: string,
  evidence: readonly Evidence[],
): Promise<readonly Evidence[]> {
  if (evidence.length === 0) return evidence;
  const ids = evidence.map((item) => item.id);
  const relationRows = await sql<Array<{ evidence_id: string }>>`
    SELECT evidence_id::text FROM store_listing_owned_review_observations
     WHERE application_id = ${applicationId}
       AND evidence_id = ANY(${ids}::uuid[])
  `;
  const related = new Set(relationRows.map((row) => row.evidence_id));
  const candidates = evidence.filter(
    (item) => isOwnedReviewRatingCandidate(item) || related.has(item.id),
  );
  if (candidates.length === 0) return evidence;

  const currentIds = new Set<string>();
  for (let offset = 0; offset < candidates.length; offset += 200) {
    const batch = candidates.slice(offset, offset + 200);
    const batchIds = batch.map((item) => item.id);
    const rows = await sql<OwnedReviewObservationBatchRow[]>`
      SELECT observation.application_id::text, observation.evidence_id::text,
        observation.observation_sha256, observation.full_content,
        observation.evidence_content, evidence.content AS stored_evidence_content,
        evidence.content_sha256 AS evidence_content_sha256,
        evidence.company_id::text AS evidence_company_id,
        evidence.observed_at AS evidence_observed_at,
        evidence.sensitivity::text AS evidence_sensitivity,
        evidence.source AS evidence_source,
        evidence.created_by_id AS evidence_created_by_id,
        owned_review_rating_observation_is_current(
          observation.application_id, observation.evidence_id
        ) AS is_current
      FROM store_listing_owned_review_observations observation
      JOIN evidence_records evidence
        ON evidence.application_id = observation.application_id
       AND evidence.id = observation.evidence_id
      WHERE observation.application_id = ${applicationId}
        AND observation.evidence_id = ANY(${batchIds}::uuid[])
    `;
    for (const row of rows) {
      const payload = verifiedOwnedReviewRatingEvidenceContent(row);
      const record = batch.find((item) => item.id === row.evidence_id);
      if (
        payload &&
        record &&
        canonicalJson(record.content) === canonicalJson(payload) &&
        canonicalSha256(record.content) === record.contentSha256 &&
        record.applicationId === applicationId &&
        record.companyId === row.evidence_company_id
      ) {
        currentIds.add(row.evidence_id);
      }
    }
  }
  return evidence.filter(
    (item) =>
      (!isOwnedReviewRatingCandidate(item) && !related.has(item.id)) ||
      currentIds.has(item.id),
  );
}

export type SnapshotObservationIdentity = Pick<
  StoreListingSnapshot,
  | "id"
  | "applicationId"
  | "platform"
  | "externalAppId"
  | "revisionSha256"
  | "evidenceIds"
>;

export async function loadSnapshotRatingObservations(
  sql: Query,
  snapshots: readonly SnapshotObservationIdentity[],
): Promise<ReadonlyMap<string, OwnedReviewRatingSnapshotDto>> {
  const result = new Map<string, OwnedReviewRatingSnapshotDto>();
  const byApplication = new Map<string, SnapshotObservationIdentity[]>();
  for (const snapshot of snapshots) {
    if (snapshot.platform !== "google_play") continue;
    const batch = byApplication.get(snapshot.applicationId) ?? [];
    batch.push(snapshot);
    byApplication.set(snapshot.applicationId, batch);
  }
  for (const [applicationId, scopedSnapshots] of byApplication) {
    for (let offset = 0; offset < scopedSnapshots.length; offset += 200) {
      const batch = scopedSnapshots.slice(offset, offset + 200);
      const ids = batch.map((snapshot) => snapshot.id);
      const rows = await sql<
        Array<{
          evidence_id: string;
          snapshot_id: string;
          observation_sha256: string;
          full_content: unknown;
          evidence_content: unknown;
          stored_evidence_content: unknown;
          evidence_content_sha256: string;
          evidence_company_id: string;
          evidence_observed_at: Date | string;
          evidence_sensitivity: string;
          evidence_source: string;
          evidence_created_by_id: string;
          is_current: boolean;
        }>
      >`
      SELECT observation.evidence_id::text, observation.snapshot_id::text,
        observation.observation_sha256,
        observation.full_content, observation.evidence_content,
        evidence.content AS stored_evidence_content,
        evidence.content_sha256 AS evidence_content_sha256,
        evidence.company_id::text AS evidence_company_id,
        evidence.observed_at AS evidence_observed_at,
        evidence.sensitivity::text AS evidence_sensitivity,
        evidence.source AS evidence_source,
        evidence.created_by_id AS evidence_created_by_id,
        owned_review_rating_observation_is_current(
          observation.application_id, observation.evidence_id
        ) AS is_current
      FROM store_listing_owned_review_observations observation
      JOIN evidence_records evidence
        ON evidence.application_id = observation.application_id
       AND evidence.id = observation.evidence_id
      WHERE observation.application_id = ${applicationId}
        AND observation.snapshot_id = ANY(${ids}::uuid[])
      `;
      for (const row of rows) {
        const snapshot = batch.find((item) => item.id === row.snapshot_id);
        if (!snapshot?.evidenceIds.some((id) => id === row.evidence_id))
          continue;
        const content = verifyOwnedReviewRatingPayload({
          full: row.full_content,
          compact: row.evidence_content,
          storedEvidence: row.stored_evidence_content,
          observationSha256: row.observation_sha256,
          evidenceSha256: row.evidence_content_sha256,
          evidenceObservedAt: row.evidence_observed_at,
        });
        const contextMatches =
          content !== null &&
          content.applicationId === snapshot.applicationId &&
          content.listingSnapshotId === snapshot.id &&
          content.listingRevisionSha256 === snapshot.revisionSha256 &&
          content.platform === snapshot.platform &&
          content.externalAppId === snapshot.externalAppId &&
          row.evidence_company_id.length > 0 &&
          row.evidence_source === ownedReviewRatingObservationSource &&
          row.evidence_created_by_id ===
            ownedReviewRatingObservationCollectorId &&
          row.evidence_sensitivity === "internal";
        result.set(
          snapshot.id,
          contextMatches && row.is_current
            ? { status: "available", evidenceId: row.evidence_id, content }
            : { status: "unavailable", evidenceId: row.evidence_id },
        );
      }
    }
  }
  return result;
}
