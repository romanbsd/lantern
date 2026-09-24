-- M13-S02a: deterministic capability reliability scorecards and
-- critical-incident safety downgrades.
--
-- capability_reliability_configs holds immutable threshold revisions for an
-- exact (application, capability, action type) tuple; only the active ->
-- superseded transition may change a row, and a partial unique index keeps
-- one active revision per tuple.
--
-- capability_reliability_scorecards are immutable revisions computed from
-- canonical source records at an explicit cutoff. The same (config, cutoff)
-- always resolves to the first stored revision. There is no mutable "current
-- score": current is simply the latest revision.
--
-- capability_reliability_decisions record operator decisions on a scorecard.
-- A decision never grants authority; only an accepted downgrade may kill.
--
-- capability_reliability_safety_receipts make critical-incident kills
-- idempotent per (application, alert, occurrence) and retryable.

CREATE TABLE capability_reliability_configs (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  capability text NOT NULL
    CHECK (capability ~ '^[a-z][a-z0-9]*([._-][a-z0-9]+)*$' AND length(capability) <= 200),
  action_type text NOT NULL
    CHECK (action_type ~ '^[a-z][a-z0-9]*([._-][a-z0-9]+)*$' AND length(action_type) <= 200),
  version integer NOT NULL CHECK (version >= 1),
  status text NOT NULL CHECK (status IN ('active', 'superseded')),
  window_days integer NOT NULL CHECK (window_days BETWEEN 1 AND 366),
  min_completed_actions integer NOT NULL CHECK (min_completed_actions >= 1),
  max_failure_rate_bps integer NOT NULL CHECK (max_failure_rate_bps BETWEEN 0 AND 10000),
  max_unresolved_reconciliation_rate_bps integer NOT NULL
    CHECK (max_unresolved_reconciliation_rate_bps BETWEEN 0 AND 10000),
  max_serious_incidents integer NOT NULL CHECK (max_serious_incidents >= 0),
  min_evidence_coverage_bps integer NOT NULL
    CHECK (min_evidence_coverage_bps BETWEEN 0 AND 10000),
  -- Full validated body; the columns above mirror it for constraints.
  config jsonb NOT NULL,
  config_sha256 text NOT NULL CHECK (config_sha256 ~ '^[a-f0-9]{64}$'),
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  supersedes_config_id uuid,
  created_by_kind text NOT NULL CHECK (created_by_kind IN ('human', 'agent', 'service')),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL,
  superseded_at timestamptz,
  PRIMARY KEY (application_id, id),
  UNIQUE (application_id, id, capability, action_type),
  UNIQUE (application_id, capability, action_type, version),
  UNIQUE (application_id, request_id),
  FOREIGN KEY (application_id, supersedes_config_id)
    REFERENCES capability_reliability_configs(application_id, id) ON DELETE RESTRICT,
  CHECK (supersedes_config_id IS NULL OR supersedes_config_id <> id),
  CHECK ((status = 'superseded') = (superseded_at IS NOT NULL)),
  CHECK (
    config->>'capability' IS NOT DISTINCT FROM capability
    AND config->>'actionType' IS NOT DISTINCT FROM action_type
    AND (config->>'windowDays')::integer IS NOT DISTINCT FROM window_days
    AND (config->>'minCompletedActions')::integer IS NOT DISTINCT FROM min_completed_actions
    AND (config->>'maxFailureRateBps')::integer IS NOT DISTINCT FROM max_failure_rate_bps
    AND (config->>'maxUnresolvedReconciliationRateBps')::integer
      IS NOT DISTINCT FROM max_unresolved_reconciliation_rate_bps
    AND (config->>'maxSeriousIncidents')::integer IS NOT DISTINCT FROM max_serious_incidents
    AND (config->>'minEvidenceCoverageBps')::integer IS NOT DISTINCT FROM min_evidence_coverage_bps
  )
);

CREATE UNIQUE INDEX capability_reliability_configs_one_active
  ON capability_reliability_configs(application_id, capability, action_type)
  WHERE status = 'active';

CREATE OR REPLACE FUNCTION capability_reliability_configs_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'active' OR NEW.status <> 'superseded'
    OR (to_jsonb(NEW) - 'status' - 'superseded_at')
      IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'superseded_at')
  THEN
    RAISE EXCEPTION 'capability reliability configs are immutable'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER capability_reliability_configs_immutable
  BEFORE UPDATE ON capability_reliability_configs
  FOR EACH ROW EXECUTE FUNCTION capability_reliability_configs_immutable();

CREATE TRIGGER capability_reliability_configs_no_delete
  BEFORE DELETE ON capability_reliability_configs
  FOR EACH ROW EXECUTE FUNCTION capability_autonomy_no_delete(
    'capability reliability configs are immutable'
  );

CREATE TABLE capability_reliability_scorecards (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  capability text NOT NULL,
  action_type text NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  config_id uuid NOT NULL,
  config_sha256 text NOT NULL CHECK (config_sha256 ~ '^[a-f0-9]{64}$'),
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  source_watermarks jsonb NOT NULL,
  source_facts jsonb NOT NULL,
  source_records_sha256 text NOT NULL CHECK (source_records_sha256 ~ '^[a-f0-9]{64}$'),
  evaluation jsonb NOT NULL,
  evaluation_sha256 text NOT NULL CHECK (evaluation_sha256 ~ '^[a-f0-9]{64}$'),
  recommendation text NOT NULL CHECK (recommendation IN ('promote', 'hold', 'downgrade')),
  record_count integer NOT NULL CHECK (record_count BETWEEN 0 AND 10000),
  completed_count integer NOT NULL CHECK (completed_count >= 0),
  failed_count integer NOT NULL CHECK (failed_count >= 0),
  unresolved_reconciliation_count integer NOT NULL CHECK (unresolved_reconciliation_count >= 0),
  serious_incident_count integer NOT NULL CHECK (serious_incident_count >= 0),
  critical_incident_count integer NOT NULL CHECK (critical_incident_count >= 0),
  trigger text NOT NULL CHECK (trigger IN ('operator', 'safety_receipt')),
  created_by_kind text NOT NULL CHECK (created_by_kind IN ('human', 'agent', 'service')),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (application_id, id),
  UNIQUE (application_id, id, recommendation),
  UNIQUE (application_id, capability, action_type, version),
  -- Idempotent recompute: one revision per config and cutoff.
  UNIQUE (application_id, config_id, window_end),
  -- The scorecard's tuple is its config's tuple. Deferred NO ACTION lets
  -- application deletion cascade in any order.
  FOREIGN KEY (application_id, config_id, capability, action_type)
    REFERENCES capability_reliability_configs(application_id, id, capability, action_type)
    ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED,
  CHECK (window_start < window_end),
  CHECK (window_end <= created_at),
  CHECK (failed_count <= completed_count AND completed_count <= record_count),
  CHECK (unresolved_reconciliation_count <= record_count),
  CHECK (critical_incident_count <= serious_incident_count),
  CHECK (jsonb_typeof(evaluation->'dimensions') = 'array'
    AND jsonb_array_length(evaluation->'dimensions') = 8),
  CHECK (
    evaluation->>'recommendation' IS NOT DISTINCT FROM recommendation
    AND (evaluation->'sampleCounts'->>'records')::integer IS NOT DISTINCT FROM record_count
    AND (evaluation->'sampleCounts'->>'completed')::integer IS NOT DISTINCT FROM completed_count
    AND (evaluation->'sampleCounts'->>'failed')::integer IS NOT DISTINCT FROM failed_count
    AND (evaluation->'sampleCounts'->>'unresolvedReconciliations')::integer
      IS NOT DISTINCT FROM unresolved_reconciliation_count
    AND (evaluation->'sampleCounts'->>'seriousIncidents')::integer
      IS NOT DISTINCT FROM serious_incident_count
    AND (evaluation->'sampleCounts'->>'criticalIncidents')::integer
      IS NOT DISTINCT FROM critical_incident_count
    AND (source_watermarks->>'cutoff')::timestamptz IS NOT DISTINCT FROM window_end
  )
);

-- Current and history reads.
CREATE INDEX capability_reliability_scorecards_tuple_window
  ON capability_reliability_scorecards(application_id, capability, action_type, window_end DESC, version DESC);

CREATE OR REPLACE FUNCTION capability_reliability_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '%', TG_ARGV[0]
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

CREATE TRIGGER capability_reliability_scorecards_immutable
  BEFORE UPDATE ON capability_reliability_scorecards
  FOR EACH ROW EXECUTE FUNCTION capability_reliability_append_only(
    'capability reliability scorecards are immutable'
  );

CREATE TRIGGER capability_reliability_scorecards_no_delete
  BEFORE DELETE ON capability_reliability_scorecards
  FOR EACH ROW EXECUTE FUNCTION capability_autonomy_no_delete(
    'capability reliability scorecards are immutable'
  );

CREATE TABLE capability_reliability_decisions (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  scorecard_id uuid NOT NULL,
  recommendation text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('accept', 'decline')),
  apply_kill boolean NOT NULL,
  kill_request_id uuid,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
  decided_by_kind text NOT NULL CHECK (decided_by_kind IN ('human', 'agent', 'service')),
  decided_by text NOT NULL CHECK (length(decided_by) BETWEEN 1 AND 200),
  decided_at timestamptz NOT NULL,
  PRIMARY KEY (application_id, id),
  UNIQUE (application_id, request_id),
  FOREIGN KEY (application_id, scorecard_id, recommendation)
    REFERENCES capability_reliability_scorecards(application_id, id, recommendation)
    ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED,
  CHECK (apply_kill = (kill_request_id IS NOT NULL)),
  -- Decisions only reduce authority: an accepted downgrade may kill.
  CHECK (NOT apply_kill OR (decision = 'accept' AND recommendation = 'downgrade'))
);

CREATE TRIGGER capability_reliability_decisions_immutable
  BEFORE UPDATE ON capability_reliability_decisions
  FOR EACH ROW EXECUTE FUNCTION capability_reliability_append_only(
    'capability reliability decisions are append-only'
  );

CREATE TRIGGER capability_reliability_decisions_no_delete
  BEFORE DELETE ON capability_reliability_decisions
  FOR EACH ROW EXECUTE FUNCTION capability_autonomy_no_delete(
    'capability reliability decisions are append-only'
  );

CREATE TABLE capability_reliability_safety_receipts (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  capability text NOT NULL
    CHECK (capability ~ '^[a-z][a-z0-9]*([._-][a-z0-9]+)*$' AND length(capability) <= 200),
  -- No foreign key: the receipt outlives alert housekeeping.
  alert_id uuid NOT NULL,
  alert_fingerprint text NOT NULL CHECK (length(alert_fingerprint) BETWEEN 1 AND 240),
  alert_occurrence integer NOT NULL CHECK (alert_occurrence >= 1),
  severity text NOT NULL CHECK (severity = 'critical'),
  kill_request_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'applied')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at timestamptz NOT NULL,
  last_error_code text CHECK (length(last_error_code) BETWEEN 1 AND 200),
  detected_at timestamptz NOT NULL,
  applied_at timestamptz,
  PRIMARY KEY (application_id, id),
  UNIQUE (application_id, alert_id, alert_occurrence),
  UNIQUE (application_id, kill_request_id),
  CHECK ((status = 'applied') = (applied_at IS NOT NULL))
);

CREATE INDEX capability_reliability_safety_receipts_due
  ON capability_reliability_safety_receipts(next_attempt_at)
  WHERE status = 'pending';

-- Only delivery state changes, and applied is terminal.
CREATE OR REPLACE FUNCTION capability_reliability_receipts_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'applied'
    OR (to_jsonb(NEW) - 'status' - 'attempt_count' - 'next_attempt_at'
        - 'last_error_code' - 'applied_at')
      IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'attempt_count'
        - 'next_attempt_at' - 'last_error_code' - 'applied_at')
  THEN
    RAISE EXCEPTION 'capability reliability safety receipts are immutable once applied'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER capability_reliability_receipts_guard
  BEFORE UPDATE ON capability_reliability_safety_receipts
  FOR EACH ROW EXECUTE FUNCTION capability_reliability_receipts_guard();

CREATE TRIGGER capability_reliability_receipts_no_delete
  BEFORE DELETE ON capability_reliability_safety_receipts
  FOR EACH ROW EXECUTE FUNCTION capability_autonomy_no_delete(
    'capability reliability safety receipts cannot be deleted'
  );

-- The safety projector scans recent critical alerts regardless of status;
-- operational_alerts_open_idx only covers open ones.
CREATE INDEX operational_alerts_critical_seen_idx
  ON operational_alerts (last_seen_at)
  WHERE severity = 'critical';
