CREATE TABLE run_schedules (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  name text NOT NULL,
  cron_expression text NOT NULL,
  timezone text NOT NULL,
  jitter_seconds integer NOT NULL DEFAULT 0,
  misfire_policy text NOT NULL DEFAULT 'latest',
  misfire_grace_seconds integer NOT NULL DEFAULT 300,
  max_catch_up_runs integer NOT NULL DEFAULT 1,
  enabled boolean NOT NULL DEFAULT true,
  template jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  next_scheduled_at timestamptz NOT NULL,
  next_run_at timestamptz NOT NULL,
  last_scheduled_at timestamptz,
  last_run_id uuid,
  skipped_occurrences bigint NOT NULL DEFAULT 0,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT run_schedules_application_unique UNIQUE (application_id, id),
  CONSTRAINT run_schedules_name_unique UNIQUE (application_id, name),
  CONSTRAINT run_schedules_application_fk FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT run_schedules_last_run_fk FOREIGN KEY (application_id, last_run_id)
    REFERENCES agent_runs(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT run_schedules_jitter_bound CHECK (jitter_seconds BETWEEN 0 AND 3600),
  CONSTRAINT run_schedules_misfire_policy CHECK (misfire_policy IN ('skip', 'latest', 'catch_up')),
  CONSTRAINT run_schedules_misfire_grace_bound CHECK (misfire_grace_seconds BETWEEN 60 AND 86400),
  CONSTRAINT run_schedules_catch_up_bound CHECK (max_catch_up_runs BETWEEN 1 AND 24),
  CONSTRAINT run_schedules_version_positive CHECK (version > 0),
  CONSTRAINT run_schedules_skipped_nonnegative CHECK (skipped_occurrences >= 0),
  CONSTRAINT run_schedules_next_order CHECK (next_run_at >= next_scheduled_at)
);

CREATE INDEX run_schedules_due_idx
  ON run_schedules (next_run_at, application_id)
  WHERE enabled;

CREATE TABLE schedule_occurrences (
  application_id uuid NOT NULL,
  schedule_id uuid NOT NULL,
  scheduled_at timestamptz NOT NULL,
  due_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'pending',
  lease_owner text,
  lease_expires_at timestamptz,
  attempt_count integer NOT NULL DEFAULT 0,
  run_id uuid,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, schedule_id, scheduled_at),
  CONSTRAINT schedule_occurrences_schedule_fk FOREIGN KEY (application_id, schedule_id)
    REFERENCES run_schedules(application_id, id) ON DELETE CASCADE,
  CONSTRAINT schedule_occurrences_run_fk FOREIGN KEY (application_id, run_id)
    REFERENCES agent_runs(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT schedule_occurrences_state CHECK (state IN ('pending', 'leasing', 'enqueued')),
  CONSTRAINT schedule_occurrences_lease_shape CHECK (
    (state = 'leasing' AND lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (state <> 'leasing' AND lease_owner IS NULL AND lease_expires_at IS NULL)
  ),
  CONSTRAINT schedule_occurrences_attempt_nonnegative CHECK (attempt_count >= 0),
  CONSTRAINT schedule_occurrences_due_order CHECK (due_at >= scheduled_at),
  CONSTRAINT schedule_occurrences_run_shape CHECK (
    (state = 'enqueued' AND run_id IS NOT NULL)
    OR (state <> 'enqueued' AND run_id IS NULL)
  )
);

CREATE UNIQUE INDEX schedule_occurrences_run_unique
  ON schedule_occurrences (run_id)
  WHERE run_id IS NOT NULL;

CREATE INDEX schedule_occurrences_claim_idx
  ON schedule_occurrences (state, lease_expires_at, due_at)
  WHERE state IN ('pending', 'leasing');
