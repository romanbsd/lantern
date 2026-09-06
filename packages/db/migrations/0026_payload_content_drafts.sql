CREATE TABLE payload_content_drafts (
  application_id uuid NOT NULL,
  id uuid NOT NULL,
  asset_id uuid NOT NULL,
  locale text NOT NULL,
  document_key text NOT NULL,
  provider_document_id text NOT NULL,
  remote_revision text NOT NULL,
  status text NOT NULL,
  content jsonb NOT NULL,
  content_sha256 text NOT NULL,
  request_sha256 text NOT NULL,
  last_idempotency_key text NOT NULL,
  preview_url text NOT NULL,
  preview_evidence_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT payload_content_drafts_asset_fk
    FOREIGN KEY (application_id, asset_id)
    REFERENCES assets(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT payload_content_drafts_evidence_fk
    FOREIGN KEY (application_id, preview_evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT payload_content_drafts_status
    CHECK (status IN ('draft', 'archived')),
  CONSTRAINT payload_content_drafts_locale
    CHECK (locale ~ '^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$'),
  CONSTRAINT payload_content_drafts_content_sha256
    CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  CONSTRAINT payload_content_drafts_request_sha256
    CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  CONSTRAINT payload_content_drafts_asset_locale_unique
    UNIQUE (application_id, asset_id, locale),
  CONSTRAINT payload_content_drafts_document_key_unique
    UNIQUE (application_id, document_key),
  CONSTRAINT payload_content_drafts_provider_document_unique
    UNIQUE (application_id, provider_document_id)
);

CREATE INDEX payload_content_drafts_application_status_idx
  ON payload_content_drafts (application_id, status, updated_at DESC, id);
