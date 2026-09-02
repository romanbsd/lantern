ALTER TABLE agent_runs
  ADD CONSTRAINT agent_runs_application_id_unique UNIQUE (application_id, id);

CREATE TABLE agent_lifecycle_materializations (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  run_id uuid PRIMARY KEY,
  result_sha256 text NOT NULL CHECK (result_sha256 ~ '^[a-f0-9]{64}$'),
  response_id text NOT NULL CHECK (length(response_id) > 0),
  model text NOT NULL CHECK (length(model) > 0),
  report jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agent_lifecycle_materializations_run_fk
    FOREIGN KEY (application_id, run_id)
    REFERENCES agent_runs(application_id, id) ON DELETE CASCADE
);

CREATE INDEX agent_lifecycle_materializations_application_created_idx
  ON agent_lifecycle_materializations (application_id, created_at DESC);
