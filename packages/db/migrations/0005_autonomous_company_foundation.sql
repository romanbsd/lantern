CREATE TYPE agent_run_status AS ENUM (
  'queued', 'running', 'waiting', 'completed', 'failed', 'cancelled', 'dead_letter'
);
CREATE TYPE agent_message_kind AS ENUM (
  'command', 'progress', 'result', 'failure', 'cancel', 'input_request', 'input_response'
);
CREATE TYPE memory_class AS ENUM (
  'episodic', 'semantic', 'procedural', 'decision', 'directive'
);
CREATE TYPE memory_scope AS ENUM ('company', 'application', 'department', 'agent');
CREATE TYPE data_sensitivity AS ENUM ('public', 'internal', 'confidential', 'restricted');

CREATE TABLE companies (
  id uuid PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'paused', 'retired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO companies (id, slug, name, status)
VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'lantern', 'Lantern', 'active');

ALTER TABLE applications
  ADD COLUMN company_id uuid REFERENCES companies(id) ON DELETE RESTRICT,
  ADD COLUMN opensoul_application_id text;
UPDATE applications
SET company_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
WHERE company_id IS NULL;
ALTER TABLE applications ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE applications ALTER COLUMN company_id
  SET DEFAULT 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
CREATE UNIQUE INDEX applications_opensoul_application_unique
  ON applications (company_id, opensoul_application_id)
  WHERE opensoul_application_id IS NOT NULL;

CREATE TABLE agent_runs (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  parent_run_id uuid REFERENCES agent_runs(id) ON DELETE SET NULL,
  role text NOT NULL,
  capability text NOT NULL,
  status agent_run_status NOT NULL DEFAULT 'queued',
  input jsonb NOT NULL,
  output jsonb,
  error jsonb,
  idempotency_key text NOT NULL,
  queue_job_id uuid,
  trace_id uuid NOT NULL,
  causation_id uuid,
  correlation_id uuid,
  requested_by_kind text NOT NULL CHECK (requested_by_kind IN ('human', 'agent', 'service')),
  requested_by_id text NOT NULL,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  cancel_requested_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  CONSTRAINT agent_runs_application_idempotency_unique
    UNIQUE (application_id, capability, idempotency_key),
  CONSTRAINT agent_runs_terminal_timestamp CHECK (
    (status IN ('completed', 'failed', 'cancelled', 'dead_letter') AND completed_at IS NOT NULL)
    OR (status NOT IN ('completed', 'failed', 'cancelled', 'dead_letter'))
  )
);
CREATE INDEX agent_runs_application_status_idx
  ON agent_runs (application_id, status, created_at);
CREATE INDEX agent_runs_parent_idx ON agent_runs (parent_run_id);

CREATE TABLE agent_messages (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  sender text NOT NULL,
  recipient text NOT NULL,
  kind agent_message_kind NOT NULL,
  capability text NOT NULL,
  payload jsonb NOT NULL,
  schema_ref text NOT NULL,
  schema_hash text NOT NULL CHECK (schema_hash ~ '^[a-f0-9]{64}$'),
  idempotency_key text NOT NULL,
  sequence bigint NOT NULL CHECK (sequence >= 0),
  deadline timestamptz,
  reply_to uuid REFERENCES agent_messages(id) ON DELETE SET NULL,
  trace_id uuid NOT NULL,
  causation_id uuid,
  correlation_id uuid,
  created_by_kind text NOT NULL CHECK (created_by_kind IN ('human', 'agent', 'service')),
  created_by_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agent_messages_run_sequence_unique UNIQUE (run_id, sequence),
  CONSTRAINT agent_messages_idempotency_unique UNIQUE (run_id, idempotency_key)
);
CREATE INDEX agent_messages_run_created_idx
  ON agent_messages (run_id, created_at);

CREATE TABLE memory_records (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  application_id uuid REFERENCES applications(id) ON DELETE CASCADE,
  memory_class memory_class NOT NULL,
  scope memory_scope NOT NULL,
  scope_id text,
  sensitivity data_sensitivity NOT NULL,
  content text NOT NULL CHECK (length(content) > 0),
  confidence double precision NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  valid_from timestamptz NOT NULL,
  valid_until timestamptz,
  evidence_ids uuid[] NOT NULL DEFAULT '{}',
  provenance jsonb NOT NULL DEFAULT '[]'::jsonb,
  supersedes_id uuid REFERENCES memory_records(id) ON DELETE RESTRICT,
  invalidated_at timestamptz,
  invalidation_reason text,
  trace_id uuid NOT NULL,
  causation_id uuid,
  correlation_id uuid,
  created_by_kind text NOT NULL CHECK (created_by_kind IN ('human', 'agent', 'service')),
  created_by_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT memory_records_scope_application CHECK (
    (scope = 'company' AND application_id IS NULL)
    OR (scope <> 'company' AND application_id IS NOT NULL)
  ),
  CONSTRAINT memory_records_validity CHECK (
    valid_until IS NULL OR valid_until > valid_from
  )
);
CREATE INDEX memory_records_recall_idx
  ON memory_records (company_id, application_id, scope, scope_id, memory_class, valid_from DESC)
  WHERE invalidated_at IS NULL;
CREATE UNIQUE INDEX memory_records_one_superseder
  ON memory_records (supersedes_id)
  WHERE supersedes_id IS NOT NULL;

CREATE TABLE memory_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  memory_id uuid REFERENCES memory_records(id) ON DELETE CASCADE,
  operation text NOT NULL CHECK (operation IN ('retain', 'supersede', 'invalidate', 'rebuild')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error text
);
CREATE INDEX memory_outbox_pending_idx
  ON memory_outbox (created_at, id)
  WHERE processed_at IS NULL;

CREATE TABLE adapter_manifests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  adapter_id text NOT NULL,
  adapter_version text NOT NULL,
  application_id uuid REFERENCES applications(id) ON DELETE CASCADE,
  manifest jsonb NOT NULL,
  manifest_sha256 text NOT NULL CHECK (manifest_sha256 ~ '^[a-f0-9]{64}$'),
  enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT adapter_manifests_version_unique
    UNIQUE NULLS NOT DISTINCT (adapter_id, adapter_version, application_id)
);

ALTER TABLE external_actions
  ADD COLUMN run_id uuid REFERENCES agent_runs(id) ON DELETE RESTRICT,
  ADD COLUMN approval_id uuid,
  ADD COLUMN risk_class integer NOT NULL DEFAULT 3 CHECK (risk_class BETWEEN 0 AND 4),
  ADD COLUMN request jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN approved_request_sha256 text;
ALTER TABLE external_actions
  ADD CONSTRAINT external_actions_approval_digest_match CHECK (
    approved_request_sha256 IS NULL OR approved_request_sha256 = request_sha256
  );
