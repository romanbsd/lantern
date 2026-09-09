CREATE TABLE release_artifacts (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  platform text NOT NULL CHECK (platform IN ('apple_app_store', 'google_play')),
  kind text NOT NULL CHECK (
    (platform = 'apple_app_store' AND kind = 'ipa') OR
    (platform = 'google_play' AND kind = 'aab')
  ),
  version_name text NOT NULL CHECK (length(version_name) BETWEEN 1 AND 100),
  build_number text NOT NULL CHECK (length(build_number) BETWEEN 1 AND 100),
  download_url text NOT NULL CHECK (download_url LIKE 'https://%'),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size > 0 AND byte_size <= 8589934592),
  ci_provenance jsonb NOT NULL,
  status text NOT NULL DEFAULT 'unverified'
    CHECK (status IN ('unverified', 'verified', 'rejected')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  artifact_evidence_id uuid,
  test_evidence_ids uuid[] NOT NULL DEFAULT '{}',
  observed_sha256 text,
  observed_byte_size bigint,
  verified_at timestamptz,
  verified_by text,
  request_id text NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT release_artifacts_campaign_fk
    FOREIGN KEY (application_id, campaign_id)
    REFERENCES campaigns(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT release_artifacts_artifact_evidence_fk
    FOREIGN KEY (application_id, artifact_evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT release_artifacts_request_unique UNIQUE (application_id, request_id),
  CONSTRAINT release_artifacts_version_build_unique
    UNIQUE (application_id, platform, version_name, build_number),
  CONSTRAINT release_artifacts_verification_shape CHECK (
    (status = 'unverified' AND artifact_evidence_id IS NULL AND
      cardinality(test_evidence_ids) = 0 AND observed_sha256 IS NULL AND
      observed_byte_size IS NULL AND verified_at IS NULL AND verified_by IS NULL)
    OR
    (status IN ('verified', 'rejected') AND artifact_evidence_id IS NOT NULL AND
      cardinality(test_evidence_ids) > 0 AND observed_sha256 IS NOT NULL AND
      observed_byte_size IS NOT NULL AND verified_at IS NOT NULL AND verified_by IS NOT NULL)
  )
);

CREATE TABLE release_artifact_mutations (
  application_id uuid NOT NULL,
  artifact_id uuid NOT NULL,
  request_id text NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  operation text NOT NULL CHECK (operation IN ('verify')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, request_id),
  CONSTRAINT release_artifact_mutations_artifact_fk
    FOREIGN KEY (application_id, artifact_id)
    REFERENCES release_artifacts(application_id, id) ON DELETE CASCADE
);

CREATE INDEX release_artifacts_campaign_idx
  ON release_artifacts(application_id, campaign_id, created_at DESC, id DESC);
CREATE INDEX release_artifacts_status_idx
  ON release_artifacts(application_id, status, created_at DESC, id DESC);
