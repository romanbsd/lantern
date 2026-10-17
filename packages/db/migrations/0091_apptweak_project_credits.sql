CREATE TABLE apptweak_credit_calls (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  run_id uuid NOT NULL,
  company_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  account_identity text NOT NULL,
  adapter_revision text NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  period_start timestamptz NOT NULL,
  estimated_credits bigint NOT NULL CHECK (estimated_credits > 0),
  reserved_credits bigint NOT NULL CHECK (reserved_credits >= estimated_credits),
  limit_at_admission bigint NOT NULL CHECK (limit_at_admission >= reserved_credits),
  configuration_version integer NOT NULL CHECK (configuration_version > 0),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deadline_at timestamptz NOT NULL CHECK (deadline_at > started_at),
  PRIMARY KEY (application_id, run_id),
  FOREIGN KEY (application_id, run_id) REFERENCES agent_runs(application_id, id),
  FOREIGN KEY (application_id, connection_id) REFERENCES integration_connections(application_id, id),
  CHECK (period_start = date_trunc('month', started_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
);
CREATE INDEX apptweak_credit_call_period ON apptweak_credit_calls(application_id, period_start);

CREATE TABLE apptweak_credit_outcomes (
  application_id uuid NOT NULL,
  run_id uuid NOT NULL,
  outcome_sha256 text NOT NULL CHECK (outcome_sha256 ~ '^[a-f0-9]{64}$'),
  reported_credits bigint CHECK (reported_credits >= 0),
  record jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, run_id),
  FOREIGN KEY (application_id, run_id) REFERENCES apptweak_credit_calls(application_id, run_id) ON DELETE CASCADE,
  CHECK ((record->>'creditsCharged')::bigint IS NOT DISTINCT FROM reported_credits)
);

CREATE TABLE apptweak_credit_settlements (
  application_id uuid NOT NULL,
  run_id uuid NOT NULL,
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  request_id text NOT NULL CHECK (length(request_id) BETWEEN 1 AND 200),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  actual_credits bigint NOT NULL CHECK (actual_credits >= 0),
  kind text NOT NULL CHECK (kind IN ('provider', 'operator')),
  outcome_sha256 text,
  actor_id text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 200),
  source_reference text NOT NULL CHECK (length(source_reference) BETWEEN 1 AND 500),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 2000),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, request_id),
  FOREIGN KEY (application_id, run_id) REFERENCES apptweak_credit_calls(application_id, run_id) ON DELETE CASCADE,
  CHECK (outcome_sha256 IS NULL OR outcome_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE INDEX apptweak_credit_settlement_call ON apptweak_credit_settlements(application_id, run_id, sequence DESC);

-- Current accounting is a read projection, never a second mutable balance.
CREATE VIEW apptweak_credit_accounting AS
SELECT c.*, r.status AS run_status,
  o.outcome_sha256, o.reported_credits,
  greatest(coalesce(s.actual_credits, 0), coalesce(o.reported_credits, 0)) AS credited_credits,
  coalesce(s.settlement_count, 0) > 0 AS has_settlement,
  m.sequence AS operator_sequence,
  m.outcome_sha256 AS operator_outcome_sha256,
  (m.sequence IS NOT NULL
    AND m.outcome_sha256 IS NOT DISTINCT FROM o.outcome_sha256
    AND m.actual_credits >= greatest(coalesce(s.actual_credits, 0), coalesce(o.reported_credits, 0))) AS acknowledged
FROM apptweak_credit_calls c
JOIN agent_runs r ON r.application_id=c.application_id AND r.id=c.run_id
LEFT JOIN apptweak_credit_outcomes o ON o.application_id=c.application_id AND o.run_id=c.run_id
LEFT JOIN LATERAL (
  SELECT max(actual_credits) AS actual_credits, count(*) AS settlement_count
  FROM apptweak_credit_settlements s WHERE s.application_id=c.application_id AND s.run_id=c.run_id
) s ON true
LEFT JOIN LATERAL (
  SELECT sequence, outcome_sha256, actual_credits FROM apptweak_credit_settlements m
  WHERE m.application_id=c.application_id AND m.run_id=c.run_id AND m.kind='operator'
  ORDER BY sequence DESC LIMIT 1
) m ON true;

CREATE FUNCTION protect_apptweak_credit_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM applications WHERE id = OLD.application_id) THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION 'AppTweak credit accounting is append-only' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER apptweak_credit_calls_immutable BEFORE UPDATE OR DELETE ON apptweak_credit_calls
FOR EACH ROW EXECUTE FUNCTION protect_apptweak_credit_record();
CREATE TRIGGER apptweak_credit_outcomes_immutable BEFORE UPDATE OR DELETE ON apptweak_credit_outcomes
FOR EACH ROW EXECUTE FUNCTION protect_apptweak_credit_record();
CREATE TRIGGER apptweak_credit_settlements_immutable BEFORE UPDATE OR DELETE ON apptweak_credit_settlements
FOR EACH ROW EXECUTE FUNCTION protect_apptweak_credit_record();
CREATE TRIGGER apptweak_credit_calls_no_truncate BEFORE TRUNCATE ON apptweak_credit_calls
FOR EACH STATEMENT EXECUTE FUNCTION protect_apptweak_credit_record();
CREATE TRIGGER apptweak_credit_outcomes_no_truncate BEFORE TRUNCATE ON apptweak_credit_outcomes
FOR EACH STATEMENT EXECUTE FUNCTION protect_apptweak_credit_record();
CREATE TRIGGER apptweak_credit_settlements_no_truncate BEFORE TRUNCATE ON apptweak_credit_settlements
FOR EACH STATEMENT EXECUTE FUNCTION protect_apptweak_credit_record();
