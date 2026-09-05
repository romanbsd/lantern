ALTER TABLE customer_voice_items
  DROP CONSTRAINT customer_voice_items_lifecycle_check,
  ADD CONSTRAINT customer_voice_items_lifecycle_check
    CHECK (lifecycle IN ('active', 'redacted', 'deleted'));

CREATE TABLE customer_voice_privacy_requests (
  request_id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  application_id uuid NOT NULL,
  provider text NOT NULL,
  stream text NOT NULL,
  external_key_sha256 text NOT NULL CHECK (external_key_sha256 ~ '^[a-f0-9]{64}$'),
  target_evidence_id uuid NOT NULL,
  tombstone_evidence_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('redact', 'delete')),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 2000),
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL,
  invalidated_memory_count integer NOT NULL DEFAULT 0 CHECK (invalidated_memory_count >= 0),
  CONSTRAINT customer_voice_privacy_requests_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT customer_voice_privacy_requests_target_evidence_fk
    FOREIGN KEY (application_id, target_evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT customer_voice_privacy_requests_tombstone_evidence_fk
    FOREIGN KEY (application_id, tombstone_evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  UNIQUE (application_id, target_evidence_id, action)
);

CREATE INDEX customer_voice_privacy_requests_item_idx
  ON customer_voice_privacy_requests (
    application_id, provider, stream, external_key_sha256, requested_at DESC
  );
