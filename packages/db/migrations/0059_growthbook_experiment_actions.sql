CREATE TABLE growthbook_experiment_snapshots (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  integration_connection_id uuid NOT NULL,
  project_id text NOT NULL,
  environment_id text NOT NULL,
  feature_id text NOT NULL,
  experiment_id text,
  provider_revision integer NOT NULL CHECK (provider_revision >= 0),
  assignment_configuration_sha256 text NOT NULL CHECK (assignment_configuration_sha256 ~ '^[a-f0-9]{64}$'),
  provider_response_digest text NOT NULL CHECK (provider_response_digest ~ '^[a-f0-9]{64}$'),
  snapshot jsonb NOT NULL,
  observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT growthbook_experiment_snapshots_connection_fk
    FOREIGN KEY (application_id, integration_connection_id)
    REFERENCES integration_connections(application_id, id) ON DELETE RESTRICT
);

CREATE TABLE growthbook_experiment_proposals (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  idempotency_key text NOT NULL,
  integration_connection_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  operation text NOT NULL CHECK (operation IN (
    'create_experiment', 'change_allocation', 'change_targeting',
    'stop_experiment', 'rollback_feature_revision'
  )),
  status text NOT NULL CHECK (status IN ('previewed', 'superseded', 'refused')),
  preview_digest text NOT NULL CHECK (preview_digest ~ '^[a-f0-9]{64}$'),
  preview_evidence_id uuid NOT NULL,
  external_action_id uuid,
  approval_id uuid,
  decision_id uuid,
  expected_provider_revision integer NOT NULL CHECK (expected_provider_revision >= 0),
  expected_assignment_digest text NOT NULL CHECK (expected_assignment_digest ~ '^[a-f0-9]{64}$'),
  proposal jsonb NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id, revision),
  CONSTRAINT growthbook_experiment_proposals_snapshot_fk
    FOREIGN KEY (application_id, snapshot_id)
    REFERENCES growthbook_experiment_snapshots(application_id, id) ON DELETE CASCADE,
  CONSTRAINT growthbook_experiment_proposals_connection_fk
    FOREIGN KEY (application_id, integration_connection_id)
    REFERENCES integration_connections(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT growthbook_experiment_proposals_request_unique
    UNIQUE (application_id, request_id),
  CONSTRAINT growthbook_experiment_proposals_idempotency_unique
    UNIQUE (application_id, idempotency_key)
);

CREATE TABLE growthbook_experiment_proposal_events (
  application_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  revision integer NOT NULL,
  sequence integer NOT NULL CHECK (sequence > 0),
  kind text NOT NULL CHECK (kind IN ('previewed', 'superseded', 'refused', 'executed', 'reconciled')),
  actor_id text NOT NULL,
  detail jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, proposal_id, revision, sequence),
  CONSTRAINT growthbook_experiment_proposal_events_fk
    FOREIGN KEY (application_id, proposal_id, revision)
    REFERENCES growthbook_experiment_proposals(application_id, id, revision) ON DELETE CASCADE
);

CREATE TABLE growthbook_experiment_action_results (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  proposal_revision integer NOT NULL CHECK (proposal_revision > 0),
  external_action_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('succeeded', 'failed', 'reconciling')),
  provider_response_digest text NOT NULL CHECK (provider_response_digest ~ '^[a-f0-9]{64}$'),
  resulting_evidence_id uuid,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT growthbook_experiment_action_results_proposal_fk
    FOREIGN KEY (application_id, proposal_id, proposal_revision)
    REFERENCES growthbook_experiment_proposals(application_id, id, revision) ON DELETE CASCADE,
  CONSTRAINT growthbook_experiment_action_results_action_unique
    UNIQUE (application_id, external_action_id)
);
