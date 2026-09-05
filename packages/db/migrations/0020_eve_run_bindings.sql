CREATE TABLE eve_run_bindings (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  run_id uuid NOT NULL,
  agent_id text NOT NULL CHECK (length(agent_id) > 0),
  agent_revision text NOT NULL CHECK (length(agent_revision) > 0),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  session_id text,
  turn_id text,
  status text NOT NULL DEFAULT 'creating'
    CHECK (status IN ('creating', 'active', 'waiting', 'completed', 'failed', 'cancelled')),
  model_class text NOT NULL CHECK (model_class IN ('default', 'large')),
  tool_grants jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(tool_grants) = 'array'),
  connection_grants jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(connection_grants) = 'array'),
  stream_index integer NOT NULL DEFAULT 0 CHECK (stream_index >= 0),
  input_tokens bigint NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens bigint NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cache_read_tokens bigint NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  cache_write_tokens bigint NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  cost_micros bigint NOT NULL DEFAULT 0 CHECK (cost_micros >= 0),
  output jsonb,
  error jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, run_id),
  CONSTRAINT eve_run_bindings_run_fk
    FOREIGN KEY (application_id, run_id)
    REFERENCES agent_runs(application_id, id) ON DELETE CASCADE,
  CONSTRAINT eve_run_bindings_session_unique UNIQUE (session_id),
  CONSTRAINT eve_run_bindings_session_state CHECK (
    (status = 'creating' AND session_id IS NULL)
    OR (status <> 'creating' AND session_id IS NOT NULL)
  )
);

CREATE INDEX eve_run_bindings_recovery_idx
  ON eve_run_bindings (status, updated_at)
  WHERE status IN ('creating', 'active', 'waiting');
