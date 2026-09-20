-- M10-S01b: exactly-once effects for accepted experiment decisions.
CREATE TABLE experiment_decision_materializations (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  experiment_id uuid NOT NULL,
  decision_id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  lifecycle_request_id uuid NOT NULL,
  effect_kind text NOT NULL CHECK (effect_kind IN ('transitioned', 'no_change')),
  from_status experiment_status NOT NULL,
  to_status experiment_status NOT NULL,
  specification jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (application_id, id),
  CONSTRAINT experiment_decision_materializations_experiment_fk
    FOREIGN KEY (application_id, experiment_id)
    REFERENCES experiments(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT experiment_decision_materializations_decision_fk
    FOREIGN KEY (application_id, decision_id)
    REFERENCES experiment_decisions(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT experiment_decision_materializations_decision_unique
    UNIQUE (application_id, decision_id),
  CONSTRAINT experiment_decision_materializations_request_unique
    UNIQUE (application_id, request_id),
  CONSTRAINT experiment_decision_materializations_lifecycle_request_unique
    UNIQUE (application_id, lifecycle_request_id),
  CONSTRAINT experiment_decision_materializations_effect_check CHECK (
    (effect_kind = 'no_change' AND from_status = to_status)
    OR (effect_kind = 'transitioned' AND from_status <> to_status)
  ),
  CONSTRAINT experiment_decision_materializations_causation_check CHECK (
    request_id = decision_id AND lifecycle_request_id = decision_id
  ),
  CONSTRAINT experiment_decision_materializations_identity_check CHECK (
    specification->>'id' IS NOT DISTINCT FROM id::text
    AND specification->>'applicationId' IS NOT DISTINCT FROM application_id::text
    AND specification->>'experimentId' IS NOT DISTINCT FROM experiment_id::text
    AND specification->>'decisionId' IS NOT DISTINCT FROM decision_id::text
    AND specification->>'requestId' IS NOT DISTINCT FROM request_id::text
    AND specification->>'requestSha256' IS NOT DISTINCT FROM request_sha256
    AND specification->>'lifecycleRequestId' IS NOT DISTINCT FROM lifecycle_request_id::text
    AND specification->>'effectKind' IS NOT DISTINCT FROM effect_kind
    AND specification->>'fromStatus' IS NOT DISTINCT FROM from_status::text
    AND specification->>'toStatus' IS NOT DISTINCT FROM to_status::text
  )
);

CREATE INDEX experiment_decision_materializations_experiment_created_idx
  ON experiment_decision_materializations(application_id, experiment_id, created_at DESC, id DESC);
