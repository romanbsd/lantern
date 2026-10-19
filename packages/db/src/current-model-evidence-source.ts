import type { Sql, TransactionSql } from "postgres";
import {
  customerVoiceEvidenceSourcePrefix,
  socialListeningEvidenceSourcePrefix,
} from "@lantern/contracts";

// Returns one fully parenthesized boolean condition, safe to negate as a unit.
// Queries must alias evidence_records as evidence. This fragment owns only
// current-source pointers; callers retain application, expiry, sensitivity,
// and time checks.
export function currentModelEvidenceSource(sql: Sql | TransactionSql) {
  const customerVoicePattern = `${customerVoiceEvidenceSourcePrefix}%`;
  const socialListeningPattern = `${socialListeningEvidenceSourcePrefix}%`;
  return sql`((
    evidence.source NOT LIKE ${customerVoicePattern}
    OR EXISTS (
      SELECT 1 FROM customer_voice_items item
      WHERE item.application_id = evidence.application_id
        AND item.current_evidence_id = evidence.id
        AND item.lifecycle = 'active'
    )
  ) AND (
    evidence.source NOT LIKE ${socialListeningPattern}
    OR EXISTS (
      SELECT 1 FROM social_listening_mentions item
      WHERE item.application_id = evidence.application_id
        AND item.current_evidence_id = evidence.id
        AND item.lifecycle = 'active'
    )
  ))`;
}
