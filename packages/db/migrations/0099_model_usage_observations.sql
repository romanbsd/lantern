ALTER TABLE eve_run_bindings
  ADD COLUMN usage_accounting jsonb;

CREATE UNIQUE INDEX agent_runs_application_id_company_unique
  ON agent_runs (application_id, id, company_id);

CREATE TABLE eve_model_usage_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  application_id uuid NOT NULL,
  run_id uuid NOT NULL,
  session_id text,
  turn_id text,
  stream_index integer NOT NULL CHECK (stream_index >= 0),
  fact jsonb NOT NULL,
  fact_sha256 text NOT NULL CHECK (fact_sha256 ~ '^[a-f0-9]{64}$'),
  observed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT eve_model_usage_observations_stream_unique
    UNIQUE (application_id, run_id, stream_index),
  CONSTRAINT eve_model_usage_observations_binding_fk
    FOREIGN KEY (application_id, run_id)
    REFERENCES eve_run_bindings (application_id, run_id) ON DELETE RESTRICT,
  CONSTRAINT eve_model_usage_observations_run_company_fk
    FOREIGN KEY (application_id, run_id, company_id)
    REFERENCES agent_runs (application_id, id, company_id) ON DELETE RESTRICT
);

CREATE FUNCTION reject_eve_model_usage_observation_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Eve model usage observations are immutable';
END;
$$;

CREATE TRIGGER eve_model_usage_observations_immutable
BEFORE UPDATE OR DELETE ON eve_model_usage_observations
FOR EACH ROW EXECUTE FUNCTION reject_eve_model_usage_observation_mutation();
