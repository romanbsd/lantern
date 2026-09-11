CREATE TABLE release_trains (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  artifact_id uuid NOT NULL,
  request_id text NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN (
    'draft', 'eligible', 'rolling_out', 'paused',
    'completed', 'rolling_back', 'rolled_back', 'cancelled'
  )),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  stage_index integer NOT NULL DEFAULT 0 CHECK (stage_index >= 0),
  intent jsonb NOT NULL,
  pause_reason text CHECK (pause_reason IS NULL OR pause_reason IN (
    'operator_request', 'guardrail_breach', 'guardrail_unconfirmed',
    'provider_state_ambiguous', 'provider_state_rejected'
  )),
  rollback_reason text CHECK (rollback_reason IS NULL OR length(rollback_reason) BETWEEN 1 AND 500),
  last_observation_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT release_trains_campaign_fk
    FOREIGN KEY (application_id, campaign_id)
    REFERENCES campaigns(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT release_trains_artifact_fk
    FOREIGN KEY (application_id, artifact_id)
    REFERENCES release_artifacts(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT release_trains_request_unique UNIQUE (application_id, request_id)
);

CREATE INDEX release_trains_state_idx
  ON release_trains(application_id, state, created_at DESC, id DESC);

-- Immutable lineage of every state change, including automatic ones.
CREATE TABLE release_train_transitions (
  application_id uuid NOT NULL,
  train_id uuid NOT NULL,
  sequence integer NOT NULL CHECK (sequence > 0),
  from_state text NOT NULL CHECK (from_state IN (
    'draft', 'eligible', 'rolling_out', 'paused',
    'completed', 'rolling_back', 'rolled_back', 'cancelled'
  )),
  to_state text NOT NULL CHECK (to_state IN (
    'draft', 'eligible', 'rolling_out', 'paused',
    'completed', 'rolling_back', 'rolled_back', 'cancelled'
  )),
  action text NOT NULL CHECK (action IN (
    'mark_eligible', 'start_rollout', 'pause', 'resume', 'complete',
    'start_rollback', 'finish_rollback', 'cancel', 'observe'
  )),
  reason text CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
  pause_reason text CHECK (pause_reason IS NULL OR pause_reason IN (
    'operator_request', 'guardrail_breach', 'guardrail_unconfirmed',
    'provider_state_ambiguous', 'provider_state_rejected'
  )),
  stage_index integer NOT NULL CHECK (stage_index >= 0),
  actor_id text NOT NULL,
  request_id text NOT NULL,
  occurred_at timestamptz NOT NULL,
  -- The approval that authorized a rollback, written in the same transaction as
  -- the transition so the lineage survives without an audit sink.
  rollback_approval jsonb,
  PRIMARY KEY (application_id, train_id, sequence),
  CONSTRAINT release_train_transitions_train_fk
    FOREIGN KEY (application_id, train_id)
    REFERENCES release_trains(application_id, id) ON DELETE CASCADE,
  CONSTRAINT release_train_transitions_rollback_approval_check
    CHECK (rollback_approval IS NULL OR action = 'start_rollback')
);

-- Every observation is preserved, including stale ones that changed nothing.
CREATE TABLE release_train_observations (
  application_id uuid NOT NULL,
  train_id uuid NOT NULL,
  observation_id uuid NOT NULL,
  request_id text NOT NULL,
  observed_at timestamptz NOT NULL,
  stage_key text NOT NULL,
  source jsonb NOT NULL,
  provider_state text NOT NULL CHECK (provider_state IN (
    'not_applied', 'applying', 'applied', 'reconciled',
    'ambiguous', 'rejected', 'unknown'
  )),
  provider_reference text,
  metrics jsonb NOT NULL,
  assessment jsonb NOT NULL,
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, observation_id),
  CONSTRAINT release_train_observations_train_fk
    FOREIGN KEY (application_id, train_id)
    REFERENCES release_trains(application_id, id) ON DELETE CASCADE,
  CONSTRAINT release_train_observations_request_unique
    UNIQUE (application_id, request_id)
);

CREATE INDEX release_train_observations_train_idx
  ON release_train_observations(application_id, train_id, observed_at DESC, observation_id);

-- Idempotency ledger: one row per accepted command, including no-op
-- evaluations, with the exact response that was returned.
CREATE TABLE release_train_mutations (
  application_id uuid NOT NULL,
  request_id text NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  train_id uuid NOT NULL,
  operation text NOT NULL CHECK (operation IN (
    'create', 'mark_eligible', 'start_rollout', 'pause', 'resume', 'complete',
    'start_rollback', 'finish_rollback', 'cancel', 'observe'
  )),
  result jsonb NOT NULL,
  result_revision integer NOT NULL CHECK (result_revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, request_id),
  CONSTRAINT release_train_mutations_train_fk
    FOREIGN KEY (application_id, train_id)
    REFERENCES release_trains(application_id, id) ON DELETE CASCADE
);
