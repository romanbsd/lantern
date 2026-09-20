-- M10-S01a: immutable experiment measurement bindings and decision ledger.
-- A measurement verdict remains evidence; this ledger records whether a
-- requested experiment action was deterministically accepted or refused.

CREATE TABLE experiment_measurement_bindings (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  experiment_id uuid NOT NULL,
  measurement_plan_id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (application_id, id),
  CONSTRAINT experiment_measurement_bindings_experiment_fk
    FOREIGN KEY (application_id, experiment_id)
    REFERENCES experiments(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT experiment_measurement_bindings_plan_fk
    FOREIGN KEY (application_id, measurement_plan_id)
    REFERENCES lifecycle_measurement_plans(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT experiment_measurement_bindings_experiment_unique
    UNIQUE (application_id, experiment_id),
  CONSTRAINT experiment_measurement_bindings_plan_unique
    UNIQUE (application_id, measurement_plan_id),
  CONSTRAINT experiment_measurement_bindings_request_unique
    UNIQUE (application_id, request_id)
);

CREATE TABLE experiment_decisions (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  experiment_id uuid NOT NULL,
  binding_id uuid NOT NULL,
  measurement_snapshot_id uuid NOT NULL,
  measurement_evidence_id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  action text NOT NULL CHECK (action IN ('stop', 'continue', 'scale')),
  verdict text NOT NULL CHECK (verdict IN ('accepted', 'refused')),
  specification jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (application_id, id),
  CONSTRAINT experiment_decisions_experiment_fk
    FOREIGN KEY (application_id, experiment_id)
    REFERENCES experiments(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT experiment_decisions_binding_fk
    FOREIGN KEY (application_id, binding_id)
    REFERENCES experiment_measurement_bindings(application_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT experiment_decisions_snapshot_fk
    FOREIGN KEY (application_id, measurement_snapshot_id)
    REFERENCES lifecycle_measurement_snapshots(application_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT experiment_decisions_evidence_fk
    FOREIGN KEY (application_id, measurement_evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT experiment_decisions_request_unique
    UNIQUE (application_id, request_id),
  CONSTRAINT experiment_decisions_snapshot_unique
    UNIQUE (application_id, experiment_id, measurement_snapshot_id),
  CONSTRAINT experiment_decisions_document_identity_check CHECK (
    specification->>'id' IS NOT DISTINCT FROM id::text
    AND specification->>'applicationId' IS NOT DISTINCT FROM application_id::text
    AND specification->>'experimentId' IS NOT DISTINCT FROM experiment_id::text
    AND specification->>'bindingId' IS NOT DISTINCT FROM binding_id::text
    AND specification->>'measurementSnapshotId' IS NOT DISTINCT FROM measurement_snapshot_id::text
    AND specification->>'measurementEvidenceId' IS NOT DISTINCT FROM measurement_evidence_id::text
    AND specification->>'requestId' IS NOT DISTINCT FROM request_id::text
    AND specification->>'requestSha256' IS NOT DISTINCT FROM request_sha256
    AND specification->>'action' IS NOT DISTINCT FROM action
    AND specification->>'verdict' IS NOT DISTINCT FROM verdict
  )
);

CREATE INDEX experiment_decisions_experiment_created_idx
  ON experiment_decisions(application_id, experiment_id, created_at DESC, id DESC);
