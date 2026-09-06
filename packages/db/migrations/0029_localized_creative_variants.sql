CREATE TABLE localized_creative_variants (
  application_id uuid NOT NULL,
  id uuid NOT NULL,
  source_asset_id uuid NOT NULL,
  source_revision_id uuid NOT NULL,
  source_content_sha256 text NOT NULL CHECK (source_content_sha256 ~ '^[a-f0-9]{64}$'),
  locale text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('translation', 'transcreation', 'market_claim')),
  content jsonb NOT NULL,
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  payload_content_sha256 text NOT NULL CHECK (payload_content_sha256 ~ '^[a-f0-9]{64}$'),
  terminology jsonb NOT NULL DEFAULT '[]'::jsonb,
  fallback_locale text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'reviewed', 'stale')),
  reviewer_id text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT localized_creative_variants_source_fk
    FOREIGN KEY (application_id, source_asset_id)
    REFERENCES assets(application_id, id) ON DELETE CASCADE,
  CONSTRAINT localized_creative_variants_source_revision_fk
    FOREIGN KEY (application_id, source_revision_id, source_asset_id)
    REFERENCES asset_revisions(application_id, id, asset_id) ON DELETE RESTRICT,
  CONSTRAINT localized_creative_variants_locale_unique
    UNIQUE (application_id, source_asset_id, locale),
  CONSTRAINT localized_creative_variants_fallback_distinct
    CHECK (fallback_locale IS NULL OR fallback_locale <> locale),
  CONSTRAINT localized_creative_variants_review_state CHECK (
    (status = 'reviewed' AND reviewer_id IS NOT NULL AND reviewed_at IS NOT NULL)
    OR (status <> 'reviewed' AND reviewer_id IS NULL AND reviewed_at IS NULL)
  )
);

CREATE TABLE localized_creative_variant_revisions (
  application_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  variant_id uuid NOT NULL,
  source_revision_id uuid NOT NULL,
  source_content_sha256 text NOT NULL CHECK (source_content_sha256 ~ '^[a-f0-9]{64}$'),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  snapshot jsonb NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT localized_variant_revisions_variant_fk
    FOREIGN KEY (application_id, variant_id)
    REFERENCES localized_creative_variants(application_id, id) ON DELETE CASCADE,
  CONSTRAINT localized_variant_revisions_content_unique
    UNIQUE (application_id, variant_id, content_sha256)
);

CREATE TABLE localized_creative_variant_evidence (
  application_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  purpose text NOT NULL CHECK (purpose = 'market_claim'),
  PRIMARY KEY (application_id, variant_id, evidence_id),
  CONSTRAINT localized_variant_evidence_variant_fk
    FOREIGN KEY (application_id, variant_id)
    REFERENCES localized_creative_variants(application_id, id) ON DELETE CASCADE,
  CONSTRAINT localized_variant_evidence_record_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT
);

CREATE TABLE localized_creative_variant_reviews (
  application_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  variant_id uuid NOT NULL,
  source_content_sha256 text NOT NULL CHECK (source_content_sha256 ~ '^[a-f0-9]{64}$'),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  reviewer_id text NOT NULL,
  notes text,
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT localized_variant_reviews_variant_fk
    FOREIGN KEY (application_id, variant_id)
    REFERENCES localized_creative_variants(application_id, id) ON DELETE CASCADE
);

ALTER TABLE payload_publication_events
  ADD COLUMN variant_id uuid,
  ADD CONSTRAINT payload_publication_events_variant_fk
    FOREIGN KEY (application_id, variant_id)
    REFERENCES localized_creative_variants(application_id, id) ON DELETE RESTRICT;

CREATE TABLE localized_creative_variant_outcomes (
  application_id uuid NOT NULL,
  id uuid NOT NULL,
  variant_id uuid NOT NULL,
  publication_id uuid NOT NULL,
  experiment_id uuid NOT NULL,
  metric text NOT NULL CHECK (length(metric) > 0),
  value double precision NOT NULL,
  confidence double precision NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  evidence_id uuid NOT NULL,
  measured_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT localized_variant_outcomes_variant_fk
    FOREIGN KEY (application_id, variant_id)
    REFERENCES localized_creative_variants(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT localized_variant_outcomes_publication_fk
    FOREIGN KEY (application_id, publication_id)
    REFERENCES payload_publication_events(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT localized_variant_outcomes_experiment_fk
    FOREIGN KEY (application_id, experiment_id)
    REFERENCES experiments(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT localized_variant_outcomes_evidence_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT
);

CREATE INDEX localized_creative_variants_application_status_idx
  ON localized_creative_variants (application_id, status, locale, updated_at DESC);
CREATE INDEX localized_creative_variant_outcomes_variant_idx
  ON localized_creative_variant_outcomes (application_id, variant_id, measured_at DESC);

CREATE FUNCTION stale_localized_creative_variants_after_source_edit()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.content_sha256 IS DISTINCT FROM NEW.content_sha256 THEN
    UPDATE localized_creative_variants
       SET status = 'stale', reviewer_id = NULL, reviewed_at = NULL,
           updated_at = clock_timestamp()
     WHERE application_id = NEW.application_id
       AND source_asset_id = NEW.id
       AND source_content_sha256 <> NEW.content_sha256;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER assets_stale_localized_creative_variants
AFTER UPDATE OF content_sha256 ON assets
FOR EACH ROW EXECUTE FUNCTION stale_localized_creative_variants_after_source_edit();
