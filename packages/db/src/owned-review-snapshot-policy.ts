import {
  ownedReviewRatingObservationKind,
  ownedReviewRatingObservationSource,
} from "@lantern/contracts";
import type { Sql, TransactionSql } from "postgres";

type Query = Sql | TransactionSql;

/** SQL gate for the immutable observation's relational and current-source policy. */
export function ownedReviewRatingObservationIsCurrent(
  sql: Query,
  applicationId: string,
  evidenceId: string,
) {
  return sql`owned_review_rating_observation_is_current(
    ${applicationId}::uuid, ${evidenceId}::uuid
  )`;
}

/**
 * Adds the canonical observation gate when an Evidence row claims the reserved
 * source/kind or an actual immutable observation row owns its ID. The SQL
 * function is definition-time bound by migration 0096 and is SECURITY INVOKER.
 */
export function currentOwnedReviewRatingEvidenceSource(sql: Query) {
  return sql`(
    (
      evidence.source IS DISTINCT FROM ${ownedReviewRatingObservationSource}
      AND evidence.content->>'kind' IS DISTINCT FROM ${ownedReviewRatingObservationKind}
      AND NOT EXISTS (
        SELECT 1 FROM store_listing_owned_review_observations observation
         WHERE observation.application_id = evidence.application_id
           AND observation.evidence_id = evidence.id
      )
    )
    OR owned_review_rating_observation_is_current(
      evidence.application_id, evidence.id
    )
  )`;
}
