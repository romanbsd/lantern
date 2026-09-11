ALTER TABLE campaign_deliverables
  ADD CONSTRAINT campaign_deliverables_application_campaign_unique
  UNIQUE (application_id, campaign_id, id);

CREATE TABLE social_export_packages (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  deliverable_id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT social_export_packages_campaign_fk
    FOREIGN KEY (application_id, campaign_id)
    REFERENCES campaigns(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT social_export_packages_deliverable_fk
    FOREIGN KEY (application_id, campaign_id, deliverable_id)
    REFERENCES campaign_deliverables(application_id, campaign_id, id) ON DELETE RESTRICT,
  CONSTRAINT social_export_packages_deliverable_unique
    UNIQUE (application_id, campaign_id, deliverable_id),
  CONSTRAINT social_export_packages_exact_binding_unique
    UNIQUE (application_id, id, campaign_id, deliverable_id)
);

-- Revision continuity (revision = max + 1) is enforced by the store under an
-- advisory lock; PostgreSQL rejects subquery CHECK constraints.
CREATE TABLE social_export_package_revisions (
  application_id uuid NOT NULL,
  package_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  deliverable_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  package_sha256 text NOT NULL CHECK (package_sha256 ~ '^[a-f0-9]{64}$'),
  campaign_revision integer NOT NULL CHECK (campaign_revision > 0),
  deliverable_revision integer NOT NULL CHECK (deliverable_revision > 0),
  constraint_pack_key text NOT NULL CHECK (length(constraint_pack_key) BETWEEN 1 AND 80),
  constraint_pack_revision integer NOT NULL CHECK (constraint_pack_revision > 0),
  constraint_pack_platform text NOT NULL CHECK (length(constraint_pack_platform) BETWEEN 1 AND 40),
  constraint_pack_placement text NOT NULL CHECK (length(constraint_pack_placement) BETWEEN 1 AND 40),
  account_ref text CHECK (account_ref IS NULL OR length(account_ref) BETWEEN 3 AND 80),
  locale text NOT NULL CHECK (length(locale) BETWEEN 2 AND 35),
  copy text NOT NULL,
  thread jsonb NOT NULL,
  media jsonb NOT NULL,
  destination jsonb,
  scheduled_at timestamptz,
  checklist jsonb NOT NULL,
  source_evidence_ids uuid[] NOT NULL DEFAULT '{}',
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, package_id, revision),
  CONSTRAINT social_export_package_revisions_package_fk
    FOREIGN KEY (application_id, package_id, campaign_id, deliverable_id)
    REFERENCES social_export_packages(application_id, id, campaign_id, deliverable_id)
    ON DELETE CASCADE,
  CONSTRAINT social_export_package_revisions_exact_digest_unique
    UNIQUE (application_id, package_id, revision, package_sha256),
  CONSTRAINT social_export_package_revisions_request_unique
    UNIQUE (application_id, request_id)
);

CREATE TABLE social_manual_publications (
  application_id uuid NOT NULL,
  id uuid NOT NULL,
  package_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  package_sha256 text NOT NULL CHECK (package_sha256 ~ '^[a-f0-9]{64}$'),
  remote_url text NOT NULL CHECK (remote_url LIKE 'https://%' AND length(remote_url) <= 2048),
  published_at timestamptz NOT NULL,
  remote_post_id text CHECK (remote_post_id IS NULL OR length(remote_post_id) BETWEEN 1 AND 200),
  evidence_id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  archived_by text NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT social_manual_publications_revision_fk
    FOREIGN KEY (application_id, package_id, revision, package_sha256)
    REFERENCES social_export_package_revisions(application_id, package_id, revision, package_sha256)
    ON DELETE RESTRICT,
  CONSTRAINT social_manual_publications_evidence_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT social_manual_publications_request_unique
    UNIQUE (application_id, request_id),
  CONSTRAINT social_manual_publications_revision_unique
    UNIQUE (application_id, package_id, revision)
);

CREATE INDEX social_export_packages_campaign_idx
  ON social_export_packages(application_id, campaign_id, created_at DESC, id DESC);
CREATE INDEX social_export_manual_publications_revision_idx
  ON social_manual_publications(application_id, package_id, revision);
