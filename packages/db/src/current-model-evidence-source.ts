import type { Sql, TransactionSql } from "postgres";

// Requires queries to alias evidence_records as evidence. This fragment owns
// current-source pointers only; callers retain application, expiry, and
// sensitivity checks.
export function currentModelEvidenceSource(sql: Sql | TransactionSql) {
  return sql`((
    evidence.source NOT LIKE 'customer_voice:%'
    OR EXISTS (
      SELECT 1 FROM customer_voice_items item
      WHERE item.application_id = evidence.application_id
        AND item.current_evidence_id = evidence.id
        AND item.lifecycle = 'active'
    )
  ) AND (
    evidence.source NOT LIKE 'social_listening:%'
    OR EXISTS (
      SELECT 1 FROM social_listening_mentions item
      WHERE item.application_id = evidence.application_id
        AND item.current_evidence_id = evidence.id
        AND item.lifecycle = 'active'
    )
  ))`;
}
