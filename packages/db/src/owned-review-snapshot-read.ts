import {
  OwnedReviewRatingObservationContentSchema,
  OwnedReviewRatingObservationEvidenceContentSchema,
  ownedReviewRatingObservationCollectorId,
  ownedReviewRatingObservationSource,
  type OwnedReviewRatingObservationEvidenceContent,
  type StoreListingSnapshot,
} from "@lantern/contracts";
import { buildOwnedReviewRatingObservationEvidenceContent } from "@lantern/core";
import type { Sql, TransactionSql } from "postgres";
import { canonicalJson, canonicalSha256 } from "./canonical-json.js";

type Query = Sql | TransactionSql;

export type OwnedReviewRatingSnapshotDto =
  | {
      status: "available";
      evidenceId: string;
      content: OwnedReviewRatingObservationEvidenceContent;
    }
  | { status: "unavailable"; evidenceId: string };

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

export type SnapshotObservationIdentity = Pick<
  StoreListingSnapshot,
  | "id"
  | "applicationId"
  | "platform"
  | "externalAppId"
  | "revisionSha256"
  | "evidenceIds"
>;

type EvidenceReadRecord = {
  id: string;
  source: string;
  content: unknown;
  contentSha256: string;
  applicationId: string;
  companyId: string;
};

export function timestampToIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function isOwnedReviewRatingCandidate(evidence: {
  source: string;
  content: unknown;
}): boolean {
  return (
    evidence.source === ownedReviewRatingObservationSource ||
    (typeof evidence.content === "object" &&
      evidence.content !== null &&
      !Array.isArray(evidence.content) &&
      "kind" in evidence.content &&
      evidence.content.kind === "owned_review_rating_observation")
  );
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

/**
 * Filters results from SQL queries that already apply the canonical reserved
 * source policy. SQL relation classification ensures only current rows tied to
 * an observation reach this verifier; the structural Evidence shape keeps this
 * leaf module independent from the writer and generic EvidenceStore modules.
 * This function never accepts ungated rows.
 */
export async function filterCurrentOwnedReviewRatingEvidence<
  T extends EvidenceReadRecord,
>(
  sql: Query,
  applicationId: string,
  evidence: readonly T[],
): Promise<readonly T[]> {
  if (evidence.length === 0) return evidence;
  const candidates = evidence.filter((item) =>
    isOwnedReviewRatingCandidate(item),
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
    (item) => !isOwnedReviewRatingCandidate(item) || currentIds.has(item.id),
  );
}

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
        Array<OwnedReviewObservationBatchRow & { snapshot_id: string }>
      >`
        SELECT observation.application_id::text, observation.evidence_id::text,
          observation.snapshot_id::text, observation.observation_sha256,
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
