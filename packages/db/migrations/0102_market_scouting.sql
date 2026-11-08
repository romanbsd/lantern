CREATE TABLE market_scouting_policy_revisions (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  revision integer NOT NULL CHECK (revision > 0),
  config jsonb NOT NULL,
  policy_digest text NOT NULL CHECK (policy_digest ~ '^[a-f0-9]{64}$'),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, revision),
  UNIQUE (application_id, revision, policy_digest)
);

CREATE TABLE market_scouting_policy_heads (
  application_id uuid PRIMARY KEY REFERENCES applications(id) ON DELETE RESTRICT,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  revision integer NOT NULL,
  lifecycle text NOT NULL CHECK (lifecycle IN ('active', 'paused')),
  schedule_id uuid NULL REFERENCES run_schedules(id) ON DELETE RESTRICT,
  next_due_at timestamptz NULL,
  activation_request_id uuid NOT NULL,
  preview_digest text NOT NULL CHECK (preview_digest ~ '^[a-f0-9]{64}$'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (application_id, revision)
    REFERENCES market_scouting_policy_revisions(application_id, revision)
    ON DELETE RESTRICT
);
CREATE TABLE market_scouting_activation_intents (
application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
request_id uuid NOT NULL,
config jsonb NOT NULL,
policy_digest text NOT NULL CHECK (policy_digest ~ '^[a-f0-9]{64}$'),
preview_digest text NOT NULL CHECK (preview_digest ~ '^[a-f0-9]{64}$'),
created_by text NOT NULL,
expected_revision integer NULL,
expected_lifecycle text NULL CHECK
  (expected_lifecycle IS NULL OR expected_lifecycle IN ('active', 'paused')),
status text NOT NULL DEFAULT 'pending'
CHECK (status IN ('pending', 'completed', 'superseded')),
schedule_id uuid NULL REFERENCES run_schedules(id) ON DELETE RESTRICT,
policy_revision integer NULL,
created_at timestamptz NOT NULL DEFAULT now(),
updated_at timestamptz NOT NULL DEFAULT now(),
PRIMARY KEY (application_id, request_id),
FOREIGN KEY (application_id, expected_revision)
REFERENCES market_scouting_policy_revisions(application_id, revision)
ON DELETE RESTRICT,
FOREIGN KEY (application_id, policy_revision)
REFERENCES market_scouting_policy_revisions(application_id, revision)
ON DELETE RESTRICT,
CHECK (status <> 'completed' OR
  (schedule_id IS NOT NULL AND policy_revision IS NOT NULL)),
CHECK ((expected_revision IS NULL) = (expected_lifecycle IS NULL))
);
CREATE UNIQUE INDEX market_scouting_one_pending_activation_per_application
ON market_scouting_activation_intents(application_id)
WHERE status = 'pending';
CREATE INDEX market_scouting_pending_activation_intents_idx
ON market_scouting_activation_intents(updated_at)
WHERE status = 'pending';
CREATE FUNCTION protect_market_scouting_activation_intent()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
IF TG_OP = 'DELETE' THEN
RAISE EXCEPTION 'market_scouting_activation_intents cannot be deleted'
USING ERRCODE = '55000';
END IF;
IF OLD.application_id IS DISTINCT FROM NEW.application_id OR
OLD.company_id IS DISTINCT FROM NEW.company_id OR
OLD.request_id IS DISTINCT FROM NEW.request_id OR
OLD.config IS DISTINCT FROM NEW.config OR
OLD.policy_digest IS DISTINCT FROM NEW.policy_digest OR
OLD.preview_digest IS DISTINCT FROM NEW.preview_digest OR
OLD.created_by IS DISTINCT FROM NEW.created_by OR
OLD.expected_revision IS DISTINCT FROM NEW.expected_revision OR
OLD.expected_lifecycle IS DISTINCT FROM NEW.expected_lifecycle OR
OLD.created_at IS DISTINCT FROM NEW.created_at OR
(OLD.schedule_id IS NOT NULL AND OLD.schedule_id IS DISTINCT FROM NEW.schedule_id) OR
(OLD.policy_revision IS NOT NULL AND OLD.policy_revision IS DISTINCT FROM NEW.policy_revision) OR
OLD.status <> 'pending'
THEN
RAISE EXCEPTION 'market_scouting_activation_intents identity is immutable'
USING ERRCODE = '55000';
END IF;
RETURN NEW;
END
$$;
CREATE TRIGGER market_scouting_activation_intents_protected
BEFORE UPDATE OR DELETE ON market_scouting_activation_intents
FOR EACH ROW EXECUTE FUNCTION protect_market_scouting_activation_intent();
CREATE TABLE market_scouting_activation_requests (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  request_id uuid NOT NULL,
  revision integer NOT NULL,
  policy_digest text NOT NULL CHECK (policy_digest ~ '^[a-f0-9]{64}$'),
  preview_digest text NOT NULL CHECK (preview_digest ~ '^[a-f0-9]{64}$'),
  schedule_id uuid NOT NULL REFERENCES run_schedules(id) ON DELETE RESTRICT,
  next_due_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, request_id),
  FOREIGN KEY (application_id, revision, policy_digest)
    REFERENCES market_scouting_policy_revisions(application_id, revision, policy_digest)
    ON DELETE RESTRICT
);

CREATE TABLE market_scouting_cycle_state (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  policy_revision integer NOT NULL,
  policy_digest text NOT NULL CHECK (policy_digest ~ '^[a-f0-9]{64}$'),
  cycle_key text NOT NULL,
run_id uuid NULL,
  schedule_id uuid NULL REFERENCES run_schedules(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('admitted', 'executing', 'completed', 'partial', 'failed', 'unknown')),
  started_at timestamptz NOT NULL,
  finished_at timestamptz NULL,
  next_due_at timestamptz NULL,
  progress jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (application_id, policy_revision, cycle_key),
  FOREIGN KEY (application_id, policy_revision, policy_digest)
    REFERENCES market_scouting_policy_revisions(application_id, revision, policy_digest)
ON DELETE RESTRICT,
FOREIGN KEY (application_id, run_id)
REFERENCES agent_runs(application_id, id) ON DELETE RESTRICT
);
CREATE TABLE market_scouting_cycle_receipts (
  cycle_id uuid PRIMARY KEY REFERENCES market_scouting_cycle_state(id) ON DELETE RESTRICT,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  policy_revision integer NOT NULL,
  cycle_key text NOT NULL,
  receipt jsonb NOT NULL,
  settled_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (application_id, policy_revision, cycle_key)
);

CREATE INDEX market_scouting_cycle_state_due_idx
  ON market_scouting_cycle_state(application_id, started_at DESC);

CREATE FUNCTION reject_market_scouting_immutable_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is immutable', TG_TABLE_NAME
    USING ERRCODE = '55000';
END
$$;

CREATE TRIGGER market_scouting_policy_revisions_immutable
  BEFORE UPDATE OR DELETE ON market_scouting_policy_revisions
  FOR EACH ROW EXECUTE FUNCTION reject_market_scouting_immutable_mutation();
CREATE TRIGGER market_scouting_activation_requests_immutable
  BEFORE UPDATE OR DELETE ON market_scouting_activation_requests
  FOR EACH ROW EXECUTE FUNCTION reject_market_scouting_immutable_mutation();
CREATE TRIGGER market_scouting_cycle_receipts_immutable
  BEFORE UPDATE OR DELETE ON market_scouting_cycle_receipts
  FOR EACH ROW EXECUTE FUNCTION reject_market_scouting_immutable_mutation();

CREATE FUNCTION reject_market_scouting_immutable_truncate()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% cannot be truncated', TG_TABLE_NAME
    USING ERRCODE = '55000';
END
$$;

CREATE TRIGGER market_scouting_policy_revisions_no_truncate
  BEFORE TRUNCATE ON market_scouting_policy_revisions
  FOR EACH STATEMENT EXECUTE FUNCTION reject_market_scouting_immutable_truncate();
CREATE TRIGGER market_scouting_activation_requests_no_truncate
  BEFORE TRUNCATE ON market_scouting_activation_requests
  FOR EACH STATEMENT EXECUTE FUNCTION reject_market_scouting_immutable_truncate();
CREATE TRIGGER market_scouting_activation_intents_no_truncate
BEFORE TRUNCATE ON market_scouting_activation_intents
FOR EACH STATEMENT EXECUTE FUNCTION reject_market_scouting_immutable_truncate();
CREATE TRIGGER market_scouting_cycle_receipts_no_truncate
  BEFORE TRUNCATE ON market_scouting_cycle_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION reject_market_scouting_immutable_truncate();
