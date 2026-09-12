-- A caller retrying a lost/ambiguous response to a support-investigation
-- read must not re-hit the upstream Chatwoot API or append a duplicate
-- evidence/receipt row. idempotency_key is nullable (not the usual NOT NULL
-- convention for this codebase's idempotency columns) because an expired
-- receipt is redacted to a tombstone, per
-- support_investigation_receipts_expiry_redaction_check below, the same
-- reason requested_by/trace_id are already nullable on this table.
ALTER TABLE support_investigation_receipts
  ADD COLUMN idempotency_key text
    CHECK (idempotency_key IS NULL OR idempotency_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{15,199}$'),
  ADD COLUMN request_sha256 text
    CHECK (request_sha256 IS NULL OR request_sha256 ~ '^[a-f0-9]{64}$');

ALTER TABLE support_investigation_receipts
  ADD CONSTRAINT support_investigation_receipts_idempotency_unique
  UNIQUE (application_id, endpoint_id, investigation_kind, idempotency_key),
  ADD CONSTRAINT support_investigation_receipts_idempotency_pair_check
  CHECK ((idempotency_key IS NULL) = (request_sha256 IS NULL));

ALTER TABLE support_investigation_receipts
  DROP CONSTRAINT support_investigation_receipts_expiry_redaction_check;
ALTER TABLE support_investigation_receipts
  ADD CONSTRAINT support_investigation_receipts_expiry_redaction_check CHECK (
    expired_at IS NULL
    OR (
      requested_by IS NULL AND trace_id IS NULL
      AND provider_conversation_id IS NULL AND provider_message_id IS NULL
      AND evidence_id IS NULL AND reason_code IS NULL
      AND idempotency_key IS NULL AND request_sha256 IS NULL
    )
  );
