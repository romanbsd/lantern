-- Read-only support investigation. Every conversation/message reference is a
-- hashed provider reference (sha256 of "<kind>:<raw id>"); raw Chatwoot ids,
-- contacts, attachments, and credentials never land in these tables.
CREATE TABLE support_investigation_receipts (
  application_id uuid NOT NULL,
  id uuid NOT NULL,
  company_id uuid NOT NULL,
  endpoint_id uuid NOT NULL,
  endpoint_revision integer NOT NULL CHECK (endpoint_revision > 0),
  connection_id uuid NOT NULL,
  provider text NOT NULL,
  investigation_kind text NOT NULL CHECK (investigation_kind IN ('conversation', 'message')),
  -- Nullable so an expired receipt can be redacted down to a non-sensitive
  -- tombstone (see support_investigation_receipts_message_kind_check and
  -- purgeExpiredReceipts): these fields are always populated on insert.
  provider_conversation_id text
    CHECK (provider_conversation_id IS NULL OR provider_conversation_id ~ '^[a-f0-9]{64}$'),
  provider_message_id text
    CHECK (provider_message_id IS NULL OR provider_message_id ~ '^[a-f0-9]{64}$'),
  requested_by text CHECK (requested_by IS NULL OR length(requested_by) BETWEEN 1 AND 200),
  trace_id text CHECK (trace_id IS NULL OR length(trace_id) BETWEEN 1 AND 200),
  occurred_at timestamptz,
  provider_updated_at timestamptz,
  content_state text NOT NULL CHECK (
    content_state IN ('redacted', 'withheld', 'content_free', 'not_applicable')
  ),
  is_correction boolean NOT NULL DEFAULT false,
  evidence_id uuid,
  reason_code text
    CHECK (reason_code IS NULL OR length(reason_code) BETWEEN 1 AND 80),
  requested_at timestamptz NOT NULL,
  retention_deadline timestamptz NOT NULL,
  expired_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT support_investigation_receipts_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT support_investigation_receipts_endpoint_fk
    FOREIGN KEY (application_id, endpoint_id)
    REFERENCES integration_connection_endpoints(application_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT support_investigation_receipts_connection_fk
    FOREIGN KEY (application_id, connection_id)
    REFERENCES integration_connections(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT support_investigation_receipts_evidence_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT support_investigation_receipts_message_kind_check CHECK (
    expired_at IS NOT NULL
    OR (investigation_kind = 'message' AND provider_message_id IS NOT NULL)
    OR (investigation_kind = 'conversation' AND provider_message_id IS NULL)
  ),
  CONSTRAINT support_investigation_receipts_expiry_redaction_check CHECK (
    expired_at IS NULL
    OR (
      requested_by IS NULL AND trace_id IS NULL
      AND provider_conversation_id IS NULL AND provider_message_id IS NULL
      AND evidence_id IS NULL AND reason_code IS NULL
    )
  ),
  CONSTRAINT support_investigation_receipts_retention_check CHECK (
    retention_deadline > requested_at
  )
);

CREATE INDEX support_investigation_receipts_endpoint_idx
  ON support_investigation_receipts(application_id, endpoint_id, requested_at DESC, id);
CREATE INDEX support_investigation_receipts_expiry_idx
  ON support_investigation_receipts(retention_deadline)
  WHERE expired_at IS NULL;

-- Current-state projection: the latest observed revision of each provider
-- message, keyed by its hashed reference. Ordering is monotonic on the
-- provider's own `updated_at`; an exact-timestamp conflict breaks the tie
-- deterministically on the evidence content digest so a stale or duplicate
-- read can never overwrite a newer or equally-current revision.
--
-- Keyed by external_account_id (not just the hashed message id): the hash is
-- sha256("message:<raw id>") alone, so two distinct Chatwoot accounts using
-- the same raw numeric message id would otherwise collide and let one
-- account's evidence silently replace another's current state.
CREATE TABLE support_investigation_message_state (
  application_id uuid NOT NULL,
  provider text NOT NULL,
  external_account_id text NOT NULL
    CHECK (length(external_account_id) BETWEEN 1 AND 120),
  provider_conversation_id text NOT NULL
    CHECK (provider_conversation_id ~ '^[a-f0-9]{64}$'),
  provider_message_id text NOT NULL
    CHECK (provider_message_id ~ '^[a-f0-9]{64}$'),
  endpoint_id uuid NOT NULL,
  provider_updated_at timestamptz NOT NULL,
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  evidence_id uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, provider, external_account_id, provider_message_id),
  CONSTRAINT support_investigation_message_state_endpoint_fk
    FOREIGN KEY (application_id, endpoint_id)
    REFERENCES integration_connection_endpoints(application_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT support_investigation_message_state_evidence_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT
);
