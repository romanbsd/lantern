CREATE UNIQUE INDEX integration_connections_application_id_unique
  ON integration_connections (application_id, id) NULLS NOT DISTINCT;

CREATE TABLE customer_voice_items (
  application_id uuid NOT NULL,
  company_id uuid NOT NULL,
  provider text NOT NULL,
  stream text NOT NULL,
  connection_id uuid NOT NULL,
  external_key_sha256 text NOT NULL CHECK (external_key_sha256 ~ '^[a-f0-9]{64}$'),
  current_evidence_id uuid NOT NULL,
  lifecycle text NOT NULL CHECK (lifecycle IN ('active', 'deleted')),
  source_updated_at timestamptz NOT NULL,
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  PRIMARY KEY (application_id, provider, stream, external_key_sha256),
  CONSTRAINT customer_voice_items_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT customer_voice_items_connection_fk
    FOREIGN KEY (application_id, connection_id)
    REFERENCES integration_connections(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT customer_voice_items_evidence_fk
    FOREIGN KEY (application_id, current_evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT
);

CREATE INDEX customer_voice_items_current_idx
  ON customer_voice_items (application_id, lifecycle, source_updated_at DESC);
