-- M10-S02a: immutable, application-scoped attribution confidence assessments.
-- Evidence payloads remain in evidence_records; this table retains only
-- canonical identifiers and deterministic evaluator output.
CREATE TABLE attribution_confidence_assessments (
  application_id uuid NOT NULL,
  id uuid NOT NULL,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  subject_type text NOT NULL CHECK (subject_type IN (
    'lifecycle_measurement_plan',
    'external_action',
    'experiment',
    'release_train_transition',
    'publication'
  )),
  subject_key text NOT NULL CHECK (length(subject_key) BETWEEN 3 AND 200),
  subject jsonb NOT NULL,
  evaluator_name text NOT NULL,
  evaluator_version text NOT NULL CHECK (
    evaluator_version ~ '^[0-9]{1,6}(?:\.[0-9]{1,6}){1,3}$'
  ),
  idempotency_key text NOT NULL CHECK (
    idempotency_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{15,199}$'
  ),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  grade text NOT NULL CHECK (grade IN ('unusable', 'weak', 'moderate', 'strong')),
  dimensions jsonb NOT NULL,
  reason_codes text[] NOT NULL,
  authorized_uses text[] NOT NULL,
  evidence_ids uuid[] NOT NULL CHECK (cardinality(evidence_ids) BETWEEN 1 AND 100),
  evaluated_at timestamptz NOT NULL,
  supersedes_assessment_id uuid,
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT attribution_confidence_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT attribution_confidence_subject_kind_check
    CHECK (subject ->> 'kind' IS NOT DISTINCT FROM subject_type),
  CONSTRAINT attribution_confidence_dimensions_check
    CHECK (jsonb_typeof(dimensions) = 'array' AND jsonb_array_length(dimensions) = 8),
  CONSTRAINT attribution_confidence_idempotency_unique
    UNIQUE (application_id, idempotency_key),
  CONSTRAINT attribution_confidence_request_unique
    UNIQUE (application_id, request_sha256),
  CONSTRAINT attribution_confidence_supersedes_fk
    FOREIGN KEY (application_id, supersedes_assessment_id)
    REFERENCES attribution_confidence_assessments(application_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT attribution_confidence_no_self_supersession
    CHECK (supersedes_assessment_id IS NULL OR supersedes_assessment_id <> id)
);

CREATE INDEX attribution_confidence_subject_idx
  ON attribution_confidence_assessments (
    application_id, subject_type, subject_key, evaluated_at DESC, id DESC
  );
