CREATE TABLE growthbook_experiment_bindings (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  lantern_experiment_id uuid NOT NULL,
  integration_connection_id uuid NOT NULL,
  provider_experiment_id text NOT NULL,
  project_id text NOT NULL,
  environment_id text NOT NULL,
  feature_id text NOT NULL,
  created_by_action_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, lantern_experiment_id),
  CONSTRAINT growthbook_experiment_bindings_experiment_fk
    FOREIGN KEY (application_id, lantern_experiment_id)
    REFERENCES experiments(application_id, id) ON DELETE CASCADE,
  CONSTRAINT growthbook_experiment_bindings_connection_fk
    FOREIGN KEY (application_id, integration_connection_id)
    REFERENCES integration_connections(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT growthbook_experiment_bindings_action_fk
    FOREIGN KEY (application_id, created_by_action_id)
    REFERENCES external_actions(application_id, id) ON DELETE CASCADE,
  CONSTRAINT growthbook_experiment_bindings_provider_unique
    UNIQUE (application_id, integration_connection_id, provider_experiment_id),
  CONSTRAINT growthbook_experiment_bindings_feature_unique
    UNIQUE (application_id, integration_connection_id, feature_id, environment_id)
);

CREATE TABLE growthbook_experiment_create_step_events (
  application_id uuid NOT NULL,
  external_action_id uuid NOT NULL,
  step text NOT NULL CHECK (step IN ('experiment', 'feature')),
  event_type text NOT NULL CHECK (event_type IN ('intent', 'response', 'confirmed')),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  provider_experiment_id text,
  provider_response_digest text CHECK (
    provider_response_digest IS NULL OR provider_response_digest ~ '^[a-f0-9]{64}$'
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, external_action_id, step, event_type),
  CONSTRAINT growthbook_experiment_create_step_events_action_fk
    FOREIGN KEY (application_id, external_action_id)
    REFERENCES external_actions(application_id, id) ON DELETE CASCADE,
  CONSTRAINT growthbook_experiment_create_step_events_payload_check CHECK (
    (event_type = 'intent' AND provider_response_digest IS NULL)
    OR (event_type IN ('response', 'confirmed') AND provider_experiment_id IS NOT NULL)
  )
);
