-- M15-S02a: Daytona-isolated coding jobs that produce reviewable patch
-- artifacts. PostgreSQL holds scope, immutable policy, lifecycle, command
-- outcome facts, and artifact metadata; artifact bytes live in the
-- ArtifactBlobStore and command output only in the transcript artifact.
-- Nothing here records a token, a provider credential, or command output.

CREATE TABLE coding_sandbox_policies (
  application_id uuid NOT NULL,
  company_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  repository_binding_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  policy jsonb NOT NULL CHECK (jsonb_typeof(policy) = 'object'),
  policy_sha256 text NOT NULL CHECK (policy_sha256 ~ '^[a-f0-9]{64}$'),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT coding_sandbox_policies_pin_key
    UNIQUE (application_id, id, repository_binding_id, revision, policy_sha256),
  CONSTRAINT coding_sandbox_policies_revision_unique
    UNIQUE (application_id, repository_binding_id, revision),
  CONSTRAINT coding_sandbox_policies_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT coding_sandbox_policies_binding_fk
    FOREIGN KEY (application_id, repository_binding_id)
    REFERENCES repository_bindings(application_id, id) ON DELETE RESTRICT
);

CREATE TABLE coding_sandbox_jobs (
  application_id uuid NOT NULL,
  company_id uuid NOT NULL,
  id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  repository_binding_id uuid NOT NULL,
  repository_identity text NOT NULL CHECK (length(repository_identity) BETWEEN 1 AND 200),
  policy_id uuid NOT NULL,
  policy_revision integer NOT NULL CHECK (policy_revision > 0),
  policy_sha256 text NOT NULL CHECK (policy_sha256 ~ '^[a-f0-9]{64}$'),
  role text NOT NULL CHECK (role IN ('planner', 'implementer', 'reviewer')),
  base_branch text NOT NULL CHECK (length(base_branch) BETWEEN 1 AND 250),
  base_commit_sha text NOT NULL CHECK (base_commit_sha ~ '^[a-f0-9]{40}$'),
  branch_name text NOT NULL CHECK (branch_name = 'lantern/job/' || id::text),
  -- The validated request (objective, criteria, ordered commands). Untrusted
  -- text, bounded by the contract; never a secret, URL, env map, or volume.
  request jsonb NOT NULL CHECK (jsonb_typeof(request) = 'object'),
  execution_network jsonb NOT NULL CHECK (jsonb_typeof(execution_network) = 'object'),
  parent_job_id uuid,
  run_id uuid,
  trace_id text,
  causation_id text,
  correlation_id text,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN (
    'queued', 'provisioning', 'cloning', 'running', 'collecting',
    'completed', 'failed', 'cancelled', 'reconciling'
  )),
  classification text CHECK (classification IN (
    'patch_ready', 'no_changes', 'policy_rejected', 'command_failed',
    'timed_out', 'cancelled', 'provider_failed', 'interrupted'
  )),
  -- The terminal state a reconciling job settles into once cleanup is
  -- confirmed; null while reconciliation must decide from provider state.
  reconcile_target text CHECK (reconcile_target IN ('completed', 'failed', 'cancelled')),
  error_code text CHECK (length(error_code) BETWEEN 1 AND 100),
  lease_owner text CHECK (length(lease_owner) BETWEEN 1 AND 200),
  lease_expires_at timestamptz,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 1),
  reconcile_attempt_count integer NOT NULL DEFAULT 0
    CHECK (reconcile_attempt_count >= 0),
  provider text NOT NULL CHECK (length(provider) BETWEEN 1 AND 50),
  provider_sandbox_id text CHECK (length(provider_sandbox_id) BETWEEN 1 AND 200),
  -- The provider operation in flight; an expired lease with one set means
  -- the outcome is unknown and must be reconciled, never replayed.
  provider_operation text CHECK (provider_operation IN (
    'create', 'configure_network', 'clone', 'execute', 'collect', 'delete'
  )),
  cleanup_status text NOT NULL DEFAULT 'pending'
    CHECK (cleanup_status IN ('pending', 'not_required', 'deleted', 'failed')),
  cancel_requested_at timestamptz,
  cancel_requested_by text CHECK (length(cancel_requested_by) BETWEEN 1 AND 200),
  cancel_reason text CHECK (length(cancel_reason) BETWEEN 1 AND 500),
  result jsonb CHECK (result IS NULL OR jsonb_typeof(result) = 'object'),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT coding_sandbox_jobs_request_unique UNIQUE (application_id, request_id),
  CONSTRAINT coding_sandbox_jobs_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT coding_sandbox_jobs_binding_fk
    FOREIGN KEY (application_id, repository_binding_id)
    REFERENCES repository_bindings(application_id, id) ON DELETE RESTRICT,
  -- Pins the exact policy row: id, binding, revision and digest together.
  CONSTRAINT coding_sandbox_jobs_policy_fk
    FOREIGN KEY (application_id, policy_id, repository_binding_id,
                 policy_revision, policy_sha256)
    REFERENCES coding_sandbox_policies(application_id, id,
                 repository_binding_id, revision, policy_sha256)
    ON DELETE RESTRICT,
  CONSTRAINT coding_sandbox_jobs_parent_fk
    FOREIGN KEY (application_id, parent_job_id)
    REFERENCES coding_sandbox_jobs(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT coding_sandbox_jobs_cancel_pair CHECK (
    (cancel_requested_at IS NULL) = (cancel_requested_by IS NULL)
  ),
  -- A terminal job has a classification, a finish time, no lease, and a
  -- sandbox that is confirmed gone (or was never created). A job whose
  -- cleanup is uncertain stays in 'reconciling' instead.
  CONSTRAINT coding_sandbox_jobs_terminal_shape CHECK (
    state NOT IN ('completed', 'failed', 'cancelled')
    OR (
      classification IS NOT NULL AND finished_at IS NOT NULL
      AND lease_owner IS NULL AND provider_operation IS NULL
      AND cleanup_status IN ('deleted', 'not_required')
    )
  ),
  CONSTRAINT coding_sandbox_jobs_lease_pair CHECK (
    (lease_owner IS NULL) = (lease_expires_at IS NULL)
  )
);

CREATE INDEX coding_sandbox_jobs_history_idx
  ON coding_sandbox_jobs (application_id, created_at DESC, id);

CREATE INDEX coding_sandbox_jobs_claim_idx
  ON coding_sandbox_jobs (state, created_at)
  WHERE state IN ('queued', 'provisioning', 'cloning', 'running', 'collecting', 'reconciling');

CREATE TABLE coding_sandbox_job_events (
  application_id uuid NOT NULL,
  job_id uuid NOT NULL,
  sequence integer NOT NULL CHECK (sequence > 0),
  event_type text NOT NULL CHECK (event_type ~ '^[a-z_]+(\.[a-z_]+)*$'),
  from_state text,
  to_state text,
  actor_id text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 200),
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, job_id, sequence),
  CONSTRAINT coding_sandbox_job_events_job_fk
    FOREIGN KEY (application_id, job_id)
    REFERENCES coding_sandbox_jobs(application_id, id) ON DELETE CASCADE
);

CREATE TABLE coding_sandbox_command_results (
  application_id uuid NOT NULL,
  job_id uuid NOT NULL,
  command_index integer NOT NULL CHECK (command_index BETWEEN 0 AND 19),
  command_sha256 text NOT NULL CHECK (command_sha256 ~ '^[a-f0-9]{64}$'),
  status text NOT NULL CHECK (status IN (
    'running', 'succeeded', 'failed', 'timed_out', 'cancelled', 'ambiguous'
  )),
  exit_code integer,
  timeout_seconds integer NOT NULL CHECK (timeout_seconds > 0),
  output_bytes integer NOT NULL DEFAULT 0 CHECK (output_bytes >= 0),
  output_truncated boolean NOT NULL DEFAULT false,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  PRIMARY KEY (application_id, job_id, command_index),
  CONSTRAINT coding_sandbox_command_results_job_fk
    FOREIGN KEY (application_id, job_id)
    REFERENCES coding_sandbox_jobs(application_id, id) ON DELETE CASCADE,
  CONSTRAINT coding_sandbox_command_results_finished CHECK (
    (status = 'running') = (finished_at IS NULL)
  )
);

CREATE TABLE coding_sandbox_artifacts (
  application_id uuid NOT NULL,
  job_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('manifest', 'patch', 'transcript')),
  object_key text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size >= 0),
  media_type text NOT NULL CHECK (length(media_type) BETWEEN 1 AND 100),
  sensitivity text NOT NULL
    CHECK (sensitivity IN ('public', 'internal', 'confidential', 'restricted')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, job_id, kind),
  CONSTRAINT coding_sandbox_artifacts_job_fk
    FOREIGN KEY (application_id, job_id)
    REFERENCES coding_sandbox_jobs(application_id, id) ON DELETE CASCADE,
  CONSTRAINT coding_sandbox_artifacts_key_scope CHECK (
    object_key = 'applications/' || application_id::text || '/coding-jobs/'
      || job_id::text || '/' || CASE kind
        WHEN 'manifest' THEN 'manifest.json'
        WHEN 'patch' THEN 'changes.patch'
        ELSE 'transcript.jsonl'
      END
  )
);

-- Policies, events, and artifact metadata are append-only. Only the
-- application's own deletion may remove rows (the parent row is already gone
-- when its cascade arrives).
CREATE FUNCTION coding_sandbox_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND NOT EXISTS (SELECT 1 FROM applications WHERE id = OLD.application_id)
  THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

CREATE TRIGGER coding_sandbox_policies_append_only
  BEFORE UPDATE OR DELETE ON coding_sandbox_policies
  FOR EACH ROW EXECUTE FUNCTION coding_sandbox_append_only();
CREATE TRIGGER coding_sandbox_job_events_append_only
  BEFORE UPDATE OR DELETE ON coding_sandbox_job_events
  FOR EACH ROW EXECUTE FUNCTION coding_sandbox_append_only();
CREATE TRIGGER coding_sandbox_artifacts_append_only
  BEFORE UPDATE OR DELETE ON coding_sandbox_artifacts
  FOR EACH ROW EXECUTE FUNCTION coding_sandbox_append_only();

-- Command results settle once: a running row may finish, a finished row is
-- frozen, and nothing is deleted except by application deletion.
CREATE FUNCTION coding_sandbox_command_results_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM applications WHERE id = OLD.application_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'coding sandbox command results are append-only'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status <> 'running'
     OR NEW.command_sha256 IS DISTINCT FROM OLD.command_sha256
     OR NEW.started_at IS DISTINCT FROM OLD.started_at
     OR NEW.timeout_seconds IS DISTINCT FROM OLD.timeout_seconds
  THEN
    RAISE EXCEPTION 'coding sandbox command result is settled'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER coding_sandbox_command_results_guard
  BEFORE UPDATE OR DELETE ON coding_sandbox_command_results
  FOR EACH ROW EXECUTE FUNCTION coding_sandbox_command_results_guard();

-- The job lifecycle is enforced here as well as in @lantern/core, so no
-- writer can move a terminal job back to an executable state or rewrite the
-- scope, request, or policy a job was admitted under.
CREATE FUNCTION coding_sandbox_jobs_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM applications WHERE id = OLD.application_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'coding sandbox jobs cannot be deleted'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.state IN ('completed', 'failed', 'cancelled') THEN
    RAISE EXCEPTION 'coding sandbox job % is terminal', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.application_id IS DISTINCT FROM OLD.application_id
     OR NEW.company_id IS DISTINCT FROM OLD.company_id
     OR NEW.request_id IS DISTINCT FROM OLD.request_id
     OR NEW.request_sha256 IS DISTINCT FROM OLD.request_sha256
     OR NEW.request IS DISTINCT FROM OLD.request
     OR NEW.repository_binding_id IS DISTINCT FROM OLD.repository_binding_id
     OR NEW.repository_identity IS DISTINCT FROM OLD.repository_identity
     OR NEW.policy_id IS DISTINCT FROM OLD.policy_id
     OR NEW.policy_sha256 IS DISTINCT FROM OLD.policy_sha256
     OR NEW.policy_revision IS DISTINCT FROM OLD.policy_revision
     OR NEW.base_branch IS DISTINCT FROM OLD.base_branch
     OR NEW.branch_name IS DISTINCT FROM OLD.branch_name
     OR NEW.provider IS DISTINCT FROM OLD.provider
     OR NEW.parent_job_id IS DISTINCT FROM OLD.parent_job_id
     OR NEW.run_id IS DISTINCT FROM OLD.run_id
     OR NEW.trace_id IS DISTINCT FROM OLD.trace_id
     OR NEW.causation_id IS DISTINCT FROM OLD.causation_id
     OR NEW.correlation_id IS DISTINCT FROM OLD.correlation_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.role IS DISTINCT FROM OLD.role
     OR NEW.base_commit_sha IS DISTINCT FROM OLD.base_commit_sha
     OR NEW.execution_network IS DISTINCT FROM OLD.execution_network
     OR (OLD.provider_sandbox_id IS NOT NULL
         AND NEW.provider_sandbox_id IS DISTINCT FROM OLD.provider_sandbox_id)
     OR (OLD.cancel_requested_at IS NOT NULL
         AND NEW.cancel_requested_at IS DISTINCT FROM OLD.cancel_requested_at)
  THEN
    RAISE EXCEPTION 'coding sandbox job admission facts are immutable'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.state <> OLD.state AND NOT (
    (OLD.state = 'queued' AND NEW.state IN ('provisioning', 'cancelled'))
    OR (OLD.state IN ('provisioning', 'cloning', 'running', 'collecting')
        AND NEW.state IN ('failed', 'cancelled', 'reconciling'))
    OR (OLD.state = 'provisioning' AND NEW.state = 'cloning')
    OR (OLD.state = 'cloning' AND NEW.state = 'running')
    OR (OLD.state = 'running' AND NEW.state = 'collecting')
    OR (OLD.state = 'collecting' AND NEW.state = 'completed')
    OR (OLD.state = 'reconciling' AND NEW.state IN ('completed', 'failed', 'cancelled'))
  ) THEN
    RAISE EXCEPTION 'coding sandbox job cannot move from % to %', OLD.state, NEW.state
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;

CREATE TRIGGER coding_sandbox_jobs_guard
  BEFORE UPDATE OR DELETE ON coding_sandbox_jobs
  FOR EACH ROW EXECUTE FUNCTION coding_sandbox_jobs_guard();
