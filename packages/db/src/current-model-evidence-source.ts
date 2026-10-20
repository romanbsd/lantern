import type { Sql, TransactionSql } from "postgres";
import {
  customerVoiceEvidenceSourcePrefix,
  socialListeningEvidenceSourcePrefix,
} from "@lantern/contracts";
import { currentOwnedReviewRatingEvidenceSource } from "./owned-review-snapshot-policy.js";

// Returns one fully parenthesized boolean condition, safe to negate as a unit.
// Queries must alias evidence_records as evidence. This fragment owns only
// current-source pointers; callers retain application, expiry, sensitivity,
// and time checks.
export function currentModelEvidenceSource(sql: Sql | TransactionSql) {
  return sql`((
    NOT starts_with(evidence.source, ${customerVoiceEvidenceSourcePrefix})
    OR EXISTS (
      SELECT 1 FROM customer_voice_items item
      WHERE item.application_id = evidence.application_id
        AND item.current_evidence_id = evidence.id
        AND item.lifecycle = 'active'
    )
  ) AND (
    NOT starts_with(evidence.source, ${socialListeningEvidenceSourcePrefix})
    OR EXISTS (
      SELECT 1 FROM social_listening_mentions item
      WHERE item.application_id = evidence.application_id
        AND item.current_evidence_id = evidence.id
        AND item.lifecycle = 'active'
    )
  ) AND ${currentOwnedReviewRatingEvidenceSource(sql)})`;
}
