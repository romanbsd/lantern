-- Keep the application-scoped latest decision for each scorecard bounded as
-- append-only decision history grows.
CREATE INDEX capability_reliability_decisions_scorecard_latest_idx
  ON capability_reliability_decisions
    (application_id, scorecard_id, decided_at DESC, id DESC);
