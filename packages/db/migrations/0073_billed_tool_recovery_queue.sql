-- Immutable oldest-first cursor order over nonterminal calls; ledger status is
-- checked by the scoped join. This is read-side indexing, not release authority.
CREATE INDEX billed_tool_calls_recovery_queue_idx
  ON billed_tool_calls(application_id, created_at, id)
  WHERE state IN ('preparing', 'authorized', 'executing', 'settling', 'ambiguous');
