ALTER TABLE assets
  ADD COLUMN author_id text NOT NULL DEFAULT 'legacy-import';

CREATE TABLE content_review_policies (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  revision_sha256 text NOT NULL CHECK (revision_sha256 ~ '^[a-f0-9]{64}$'),
  policy jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, revision_sha256)
);

CREATE TABLE asset_revisions (
  application_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  asset_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  snapshot jsonb NOT NULL,
  author_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT asset_revisions_asset_fk FOREIGN KEY (application_id, asset_id)
    REFERENCES assets(application_id, id) ON DELETE CASCADE,
  CONSTRAINT asset_revisions_number_unique UNIQUE (application_id, asset_id, revision),
  CONSTRAINT asset_revisions_content_unique UNIQUE (application_id, asset_id, content_sha256)
);

CREATE TABLE asset_reviews (
  application_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  asset_id uuid NOT NULL,
  asset_revision_id uuid NOT NULL,
  policy_revision_sha256 text NOT NULL CHECK (policy_revision_sha256 ~ '^[a-f0-9]{64}$'),
  locale text NOT NULL,
  asset_risk risk_level NOT NULL,
  verdict text NOT NULL CHECK (verdict IN ('passed', 'failed')),
  issues jsonb NOT NULL,
  reviewer_id text NOT NULL,
  previous_review_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT asset_reviews_request_unique UNIQUE (application_id, request_id),
  CONSTRAINT asset_reviews_asset_fk FOREIGN KEY (application_id, asset_id)
    REFERENCES assets(application_id, id) ON DELETE CASCADE,
  CONSTRAINT asset_reviews_revision_fk FOREIGN KEY (application_id, asset_revision_id)
    REFERENCES asset_revisions(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT asset_reviews_policy_fk FOREIGN KEY (application_id, policy_revision_sha256)
    REFERENCES content_review_policies(application_id, revision_sha256) ON DELETE RESTRICT,
  CONSTRAINT asset_reviews_previous_fk FOREIGN KEY (application_id, previous_review_id)
    REFERENCES asset_reviews(application_id, id) ON DELETE RESTRICT
);

CREATE INDEX asset_reviews_current_idx
  ON asset_reviews (application_id, asset_id, policy_revision_sha256, created_at DESC);
