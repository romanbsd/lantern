ALTER TABLE market_scouting_cycle_state
  ADD COLUMN findings_projected_at timestamptz NULL,
  ADD COLUMN findings_projection jsonb NULL;

UPDATE market_scouting_cycle_state cycle
   SET findings_projected_at = receipt.settled_at,
      findings_projection = jsonb_build_object(
        'disposition', 'projected',
        'authorizingPolicyRevision', cycle.policy_revision,
        'supersededByPolicyRevision', NULL,
        'supersededReason', NULL,
        'findingCount', 0,
        'rejectedCount', 0,
        'findings', '[]'::jsonb
      )
  FROM market_scouting_cycle_receipts receipt
 WHERE receipt.cycle_id = cycle.id;

CREATE INDEX market_scouting_findings_projection_pending_idx
  ON market_scouting_cycle_state (updated_at)
  WHERE findings_projected_at IS NULL;
