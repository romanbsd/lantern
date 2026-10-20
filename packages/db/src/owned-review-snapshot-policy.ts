import {
  ownedReviewRatingObservationKind,
  ownedReviewRatingObservationSource,
} from "@lantern/contracts";
import type { Sql, TransactionSql } from "postgres";

type Query = Sql | TransactionSql;

/**
 * Adds the canonical observation gate when an Evidence row claims the reserved
 * source/kind or an actual immutable observation row owns its ID. The SQL
 * function is definition-time bound by migration 0096 and is SECURITY INVOKER.
 * Callers must expose their Evidence relation under the SQL alias `evidence`;
 * this fragment deliberately references that alias and its canonical columns.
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
