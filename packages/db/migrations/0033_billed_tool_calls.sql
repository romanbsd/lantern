CREATE TABLE billed_tool_calls (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL,
  session_id text NOT NULL CHECK (length(session_id) BETWEEN 1 AND 500),
  call_id text NOT NULL CHECK (
    call_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
    AND length(call_id) <= 200
  ),
  tool_id text NOT NULL CHECK (
    tool_id ~ '^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$'
    AND length(tool_id) <= 200
  ),
  connection_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  estimated_cost_micros bigint NOT NULL CHECK (estimated_cost_micros > 0),
  budget_reservation_id uuid,
  state text NOT NULL DEFAULT 'preparing' CHECK (
    state IN (
      'preparing', 'authorized', 'executing', 'settling',
      'succeeded', 'failed', 'released', 'ambiguous'
    )
  ),
  outcome_sha256 text CHECK (
    outcome_sha256 IS NULL OR outcome_sha256 ~ '^[a-f0-9]{64}$'
  ),
  outcome jsonb,
  ambiguity_reason text CHECK (
    ambiguity_reason IS NULL OR length(ambiguity_reason) BETWEEN 1 AND 100
  ),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT billed_tool_calls_run_fk
    FOREIGN KEY (application_id, run_id)
    REFERENCES agent_runs(application_id, id)
    ON DELETE CASCADE,
  CONSTRAINT billed_tool_calls_connection_fk
    FOREIGN KEY (application_id, connection_id)
    REFERENCES integration_connections(application_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT billed_tool_calls_budget_fk
    FOREIGN KEY (application_id, budget_reservation_id)
    REFERENCES budget_reservations(application_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT billed_tool_calls_invocation_unique
    UNIQUE (application_id, session_id, call_id),
  CONSTRAINT billed_tool_calls_state_shape CHECK (
    (
      state = 'preparing'
      AND budget_reservation_id IS NULL
      AND outcome_sha256 IS NULL
      AND outcome IS NULL
      AND ambiguity_reason IS NULL
    )
    OR (
      state IN ('authorized', 'executing')
      AND budget_reservation_id IS NOT NULL
      AND outcome_sha256 IS NULL
      AND outcome IS NULL
      AND ambiguity_reason IS NULL
    )
    OR (
      state = 'ambiguous'
      AND budget_reservation_id IS NOT NULL
      AND outcome_sha256 IS NULL
      AND outcome IS NULL
      AND ambiguity_reason IS NOT NULL
    )
    OR (
      state IN ('settling', 'succeeded', 'failed', 'released')
      AND budget_reservation_id IS NOT NULL
      AND outcome_sha256 IS NOT NULL
      AND outcome IS NOT NULL
      AND ambiguity_reason IS NULL
    )
  )
);

CREATE INDEX billed_tool_calls_recovery_idx
  ON billed_tool_calls (state, updated_at)
  WHERE state IN ('preparing', 'authorized', 'executing', 'settling', 'ambiguous');
