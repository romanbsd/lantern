CREATE TABLE store_listing_snapshots (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  platform text NOT NULL CHECK (platform IN ('apple_app_store', 'google_play')),
  external_app_id text NOT NULL CHECK (length(external_app_id) BETWEEN 1 AND 500),
  version integer NOT NULL CHECK (version > 0),
  source_revision text NOT NULL CHECK (length(source_revision) BETWEEN 1 AND 500),
  revision_sha256 text NOT NULL CHECK (revision_sha256 ~ '^[a-f0-9]{64}$'),
  content jsonb NOT NULL,
  source_updated_at timestamptz,
  collected_at timestamptz NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  request_id text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT store_listing_snapshots_version_unique
    UNIQUE (application_id, platform, external_app_id, version),
  CONSTRAINT store_listing_snapshots_revision_unique
    UNIQUE (application_id, platform, external_app_id, revision_sha256),
  CONSTRAINT store_listing_snapshots_request_unique
    UNIQUE (application_id, request_id)
);

CREATE TABLE store_listing_snapshot_evidence (
  application_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  PRIMARY KEY (application_id, snapshot_id, evidence_id),
  CONSTRAINT store_listing_snapshot_evidence_snapshot_fk
    FOREIGN KEY (application_id, snapshot_id)
    REFERENCES store_listing_snapshots(application_id, id) ON DELETE CASCADE,
  CONSTRAINT store_listing_snapshot_evidence_record_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT
);

CREATE TABLE store_listing_proposals (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  platform text NOT NULL CHECK (platform IN ('apple_app_store', 'google_play')),
  external_app_id text NOT NULL CHECK (length(external_app_id) BETWEEN 1 AND 500),
  base_snapshot_id uuid NOT NULL,
  base_revision_sha256 text NOT NULL CHECK (base_revision_sha256 ~ '^[a-f0-9]{64}$'),
  target_content jsonb NOT NULL,
  target_content_sha256 text NOT NULL CHECK (target_content_sha256 ~ '^[a-f0-9]{64}$'),
  diff jsonb NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  request_id text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT store_listing_proposals_base_snapshot_fk
    FOREIGN KEY (application_id, base_snapshot_id)
    REFERENCES store_listing_snapshots(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT store_listing_proposals_request_unique
    UNIQUE (application_id, request_id)
);

CREATE TABLE store_listing_proposal_evidence (
  application_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  PRIMARY KEY (application_id, proposal_id, evidence_id),
  CONSTRAINT store_listing_proposal_evidence_proposal_fk
    FOREIGN KEY (application_id, proposal_id)
    REFERENCES store_listing_proposals(application_id, id) ON DELETE CASCADE,
  CONSTRAINT store_listing_proposal_evidence_record_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT
);

CREATE TABLE store_listing_proposal_opportunities (
  application_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  opportunity_id uuid NOT NULL,
  PRIMARY KEY (application_id, proposal_id, opportunity_id),
  CONSTRAINT store_listing_proposal_opportunities_proposal_fk
    FOREIGN KEY (application_id, proposal_id)
    REFERENCES store_listing_proposals(application_id, id) ON DELETE CASCADE,
  CONSTRAINT store_listing_proposal_opportunities_opportunity_fk
    FOREIGN KEY (application_id, opportunity_id)
    REFERENCES opportunities(application_id, id) ON DELETE RESTRICT
);

CREATE INDEX store_listing_snapshots_latest_idx
  ON store_listing_snapshots
  (application_id, platform, external_app_id, version DESC);
CREATE INDEX store_listing_proposals_created_idx
  ON store_listing_proposals (application_id, created_at DESC, id DESC);

CREATE FUNCTION reject_store_listing_workspace_update() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER store_listing_snapshots_immutable
BEFORE UPDATE ON store_listing_snapshots
FOR EACH ROW EXECUTE FUNCTION reject_store_listing_workspace_update();

CREATE TRIGGER store_listing_proposals_immutable
BEFORE UPDATE ON store_listing_proposals
FOR EACH ROW EXECUTE FUNCTION reject_store_listing_workspace_update();
