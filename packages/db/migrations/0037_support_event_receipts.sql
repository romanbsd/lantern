-- Provider-neutral callback endpoint bindings. The opaque id is routing
-- identity only; provider authentication is mandatory and resolved separately.
CREATE TABLE integration_connection_endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  application_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  provider text NOT NULL,
  endpoint_kind text NOT NULL CHECK (endpoint_kind IN ('support_inbox')),
  external_account_id text NOT NULL
    CHECK (length(external_account_id) BETWEEN 1 AND 120),
  external_endpoint_id text NOT NULL
    CHECK (length(external_endpoint_id) BETWEEN 1 AND 120),
  authentication_scheme text NOT NULL
    CHECK (authentication_scheme ~ '^[a-z][a-z0-9._-]{2,79}$'),
  authentication_secret_ref text NOT NULL
    CHECK (authentication_secret_ref ~ '^[A-Z][A-Z0-9_]{2,127}$'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by text NOT NULL,
  CONSTRAINT integration_connection_endpoints_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT integration_connection_endpoints_connection_fk
    FOREIGN KEY (application_id, connection_id)
    REFERENCES integration_connections(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT integration_connection_endpoints_application_unique
    UNIQUE (application_id, id)
);

-- An active provider/account/endpoint mapping resolves to exactly one
-- application. Disabled bindings are excluded so a replacement can be created.
CREATE UNIQUE INDEX integration_connection_endpoints_active_binding_unique
  ON integration_connection_endpoints(
    provider, external_account_id, external_endpoint_id
  )
  WHERE enabled;
CREATE INDEX integration_connection_endpoints_connection_idx
  ON integration_connection_endpoints(application_id, connection_id, provider);

-- One replay-safe receipt per authenticated delivery. Raw bodies are never
-- persisted; only digests and the normalized policy-authorized subset survive.
CREATE TABLE support_event_receipts (
  application_id uuid NOT NULL,
  id uuid NOT NULL,
  company_id uuid NOT NULL,
  endpoint_id uuid NOT NULL,
  endpoint_revision integer NOT NULL CHECK (endpoint_revision > 0),
  connection_id uuid NOT NULL,
  provider text NOT NULL,
  external_account_id text NOT NULL,
  external_endpoint_id text NOT NULL,
  provider_delivery_id text
    CHECK (provider_delivery_id IS NULL OR length(provider_delivery_id) BETWEEN 1 AND 200),
  replay_fingerprint_sha256 text NOT NULL
    CHECK (replay_fingerprint_sha256 ~ '^[a-f0-9]{64}$'),
  provider_event_type text NOT NULL
    CHECK (length(provider_event_type) BETWEEN 1 AND 80),
  normalized_kind text NOT NULL CHECK (
    normalized_kind IN (
      'conversation_created', 'conversation_status_changed',
      'conversation_updated', 'message_created', 'message_updated',
      'unsupported'
    )
  ),
  provider_conversation_id text
    CHECK (provider_conversation_id IS NULL OR length(provider_conversation_id) BETWEEN 1 AND 120),
  provider_message_id text
    CHECK (provider_message_id IS NULL OR length(provider_message_id) BETWEEN 1 AND 120),
  occurred_at timestamptz,
  provider_updated_at timestamptz,
  received_at timestamptz NOT NULL,
  raw_body_sha256 text NOT NULL CHECK (raw_body_sha256 ~ '^[a-f0-9]{64}$'),
  normalized_content_sha256 text
    CHECK (normalized_content_sha256 IS NULL OR normalized_content_sha256 ~ '^[a-f0-9]{64}$'),
  lifecycle text NOT NULL CHECK (
    lifecycle IN ('recorded', 'ignored', 'quarantined', 'failed')
  ),
  content_state text NOT NULL CHECK (
    content_state IN ('redacted', 'withheld', 'content_free', 'not_applicable')
  ),
  evidence_id uuid,
  reason_code text
    CHECK (reason_code IS NULL OR length(reason_code) BETWEEN 1 AND 80),
  retention_deadline timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT support_event_receipts_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT support_event_receipts_endpoint_fk
    FOREIGN KEY (application_id, endpoint_id)
    REFERENCES integration_connection_endpoints(application_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT support_event_receipts_connection_fk
    FOREIGN KEY (application_id, connection_id)
    REFERENCES integration_connections(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT support_event_receipts_evidence_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT support_event_receipts_replay_unique
    UNIQUE (application_id, provider, replay_fingerprint_sha256),
  CONSTRAINT support_event_receipts_evidence_state_check CHECK (
    (lifecycle = 'recorded' AND evidence_id IS NOT NULL)
    OR (lifecycle <> 'recorded' AND evidence_id IS NULL)
  ),
  CONSTRAINT support_event_receipts_retention_check CHECK (
    (content_state = 'redacted' AND retention_deadline IS NOT NULL)
    OR (content_state <> 'redacted' AND retention_deadline IS NULL)
  )
);

CREATE INDEX support_event_receipts_endpoint_idx
  ON support_event_receipts(application_id, endpoint_id, received_at DESC, id);
CREATE INDEX support_event_receipts_lifecycle_idx
  ON support_event_receipts(application_id, lifecycle, received_at DESC);
