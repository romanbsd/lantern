ALTER TABLE asset_reviews
  ADD COLUMN review_kind text NOT NULL DEFAULT 'deterministic',
  ADD COLUMN run_id uuid,
  ADD COLUMN response_id text,
  ADD COLUMN model text,
  ADD COLUMN role_revision text,
  ADD COLUMN critique jsonb,
  ADD CONSTRAINT asset_reviews_kind
    CHECK (review_kind IN ('deterministic', 'model')),
  ADD CONSTRAINT asset_reviews_provenance CHECK (
    (review_kind = 'deterministic' AND run_id IS NULL AND response_id IS NULL
      AND model IS NULL AND role_revision IS NULL AND critique IS NULL)
    OR
    (review_kind = 'model' AND run_id IS NOT NULL AND response_id IS NOT NULL
      AND model IS NOT NULL AND role_revision IS NOT NULL AND critique IS NOT NULL)
  ),
  ADD CONSTRAINT asset_reviews_run_fk
    FOREIGN KEY (application_id, run_id)
    REFERENCES agent_runs(application_id, id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX asset_reviews_run_unique
  ON asset_reviews (application_id, run_id)
  WHERE run_id IS NOT NULL;
