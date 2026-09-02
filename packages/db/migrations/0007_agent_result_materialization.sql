CREATE TABLE evidence_records (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  source text NOT NULL CHECK (length(source) > 0),
  observed_at timestamptz NOT NULL,
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  confidence double precision NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  sensitivity data_sensitivity NOT NULL,
  artifact_id uuid,
  expires_at timestamptz,
  provenance jsonb NOT NULL DEFAULT '[]'::jsonb,
  trace_id uuid NOT NULL,
  causation_id uuid,
  correlation_id uuid,
  created_by_kind text NOT NULL CHECK (created_by_kind IN ('human', 'agent', 'service')),
  created_by_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT evidence_records_id_unique UNIQUE (id),
  CONSTRAINT evidence_records_expiry CHECK (expires_at IS NULL OR expires_at > observed_at)
);
CREATE INDEX evidence_records_application_observed_idx
  ON evidence_records (application_id, observed_at DESC, id);
CREATE INDEX evidence_records_content_idx
  ON evidence_records (application_id, content_sha256);

CREATE TABLE memory_evidence (
  memory_id uuid NOT NULL REFERENCES memory_records(id) ON DELETE CASCADE,
  evidence_id uuid NOT NULL REFERENCES evidence_records(id) ON DELETE RESTRICT,
  PRIMARY KEY (memory_id, evidence_id)
);

ALTER TABLE external_actions
  ADD COLUMN company_id uuid REFERENCES companies(id) ON DELETE RESTRICT,
  ADD COLUMN trace_id uuid,
  ADD COLUMN causation_id uuid,
  ADD COLUMN correlation_id uuid,
  ADD COLUMN provenance jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN created_by_kind text NOT NULL DEFAULT 'agent'
    CHECK (created_by_kind IN ('human', 'agent', 'service')),
  ADD COLUMN created_by_id text NOT NULL DEFAULT 'lantern-worker',
  ADD COLUMN provider_reference text;

-- Backfill existing rows before tightening NOT NULL. company_id derives from
-- the owning application; trace_id from the agent run, or a fresh correlation
-- id for legacy rows that predate run scoping.
UPDATE external_actions ea
   SET company_id = a.company_id
  FROM applications a
 WHERE a.id = ea.application_id AND ea.company_id IS NULL;
UPDATE external_actions ea
   SET trace_id = COALESCE(r.trace_id, gen_random_uuid())
  FROM agent_runs r
 WHERE r.id = ea.run_id AND ea.trace_id IS NULL;
UPDATE external_actions SET trace_id = gen_random_uuid() WHERE trace_id IS NULL;

ALTER TABLE external_actions
  ALTER COLUMN company_id SET NOT NULL,
  ALTER COLUMN trace_id SET NOT NULL;
ALTER TABLE external_actions
  ADD CONSTRAINT external_actions_status CHECK (
    status IN ('proposed', 'pending_approval', 'approved', 'executing',
               'succeeded', 'failed', 'reconciling', 'rejected', 'cancelled')
  );
CREATE UNIQUE INDEX external_actions_id_unique ON external_actions (id);
CREATE INDEX external_actions_run_idx ON external_actions (run_id, created_at, id);

CREATE TABLE external_action_approvals (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  external_action_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  status approval_status NOT NULL DEFAULT 'pending',
  requested_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by text,
  reason text,
  PRIMARY KEY (application_id, id),
  CONSTRAINT external_action_approvals_id_unique UNIQUE (id),
  CONSTRAINT external_action_approvals_action_fk
    FOREIGN KEY (application_id, external_action_id)
    REFERENCES external_actions(application_id, id) ON DELETE CASCADE,
  CONSTRAINT external_action_approvals_action_unique UNIQUE (application_id, external_action_id),
  CONSTRAINT external_action_approvals_resolution CHECK (
    (status = 'pending' AND resolved_at IS NULL AND resolved_by IS NULL)
    OR (status IN ('approved', 'rejected') AND resolved_at IS NOT NULL AND resolved_by IS NOT NULL)
  )
);
ALTER TABLE external_actions
  ADD CONSTRAINT external_actions_approval_fk
  FOREIGN KEY (application_id, approval_id)
  REFERENCES external_action_approvals(application_id, id) ON DELETE RESTRICT;

CREATE TABLE company_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  application_id uuid REFERENCES applications(id) ON DELETE CASCADE,
  run_id uuid REFERENCES agent_runs(id) ON DELETE SET NULL,
  event_type text NOT NULL CHECK (length(event_type) > 0),
  aggregate_type text NOT NULL CHECK (length(aggregate_type) > 0),
  aggregate_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  publish_attempt_count integer NOT NULL DEFAULT 0 CHECK (publish_attempt_count >= 0),
  last_error text,
  CONSTRAINT company_events_idempotency_unique
    UNIQUE (company_id, event_type, idempotency_key)
);
CREATE INDEX company_events_pending_idx
  ON company_events (occurred_at, id) WHERE published_at IS NULL;
CREATE INDEX company_events_application_idx
  ON company_events (application_id, occurred_at DESC, id);

ALTER TABLE agent_runs ADD COLUMN cancelled_by text;
