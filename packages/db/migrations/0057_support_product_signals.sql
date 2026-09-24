CREATE TABLE support_product_signals (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  signal_kind text NOT NULL CHECK (signal_kind IN (
    'bug', 'feature_request', 'pain', 'language', 'satisfaction', 'release_regression'
  )),
  statement text NOT NULL CHECK (length(statement) BETWEEN 1 AND 500),
  confidence double precision NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  extractor_kind text NOT NULL CHECK (extractor_kind IN ('human', 'agent', 'deterministic')),
  extractor_id text NOT NULL CHECK (length(extractor_id) BETWEEN 1 AND 200),
  extractor_revision text NOT NULL CHECK (length(extractor_revision) BETWEEN 1 AND 64),
  locale text,
  app_version text,
  occurred_start timestamptz NOT NULL,
  occurred_end timestamptz NOT NULL,
  release_id uuid,
  status text NOT NULL CHECK (status IN ('proposed', 'validated', 'rejected', 'superseded')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  canonical_sha256 text NOT NULL CHECK (canonical_sha256 ~ '^[a-f0-9]{64}$'),
  supersedes_signal_id uuid,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT support_product_signals_request_unique UNIQUE (application_id, request_id),
  CONSTRAINT support_product_signals_range CHECK (occurred_end >= occurred_start),
  CONSTRAINT support_product_signals_release_kind CHECK (
    release_id IS NULL OR signal_kind = 'release_regression'
  ),
  CONSTRAINT support_product_signals_supersedes_fk
    FOREIGN KEY (application_id, supersedes_signal_id)
    REFERENCES support_product_signals(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT support_product_signals_release_fk
    FOREIGN KEY (application_id, release_id)
    REFERENCES release_trains(application_id, id) ON DELETE RESTRICT
);

CREATE TABLE support_product_signal_evidence (
  application_id uuid NOT NULL,
  signal_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  PRIMARY KEY (application_id, signal_id, evidence_id),
  CONSTRAINT support_product_signal_evidence_signal_fk
    FOREIGN KEY (application_id, signal_id)
    REFERENCES support_product_signals(application_id, id) ON DELETE CASCADE,
  CONSTRAINT support_product_signal_evidence_evidence_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT
);

CREATE TABLE support_product_signal_events (
  application_id uuid NOT NULL,
  signal_id uuid NOT NULL,
  sequence integer NOT NULL CHECK (sequence > 0),
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  kind text NOT NULL CHECK (kind IN ('proposed', 'validated', 'rejected', 'superseded')),
  status text NOT NULL CHECK (status IN ('proposed', 'validated', 'rejected', 'superseded')),
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, signal_id, sequence),
  CONSTRAINT support_product_signal_events_signal_fk
    FOREIGN KEY (application_id, signal_id)
    REFERENCES support_product_signals(application_id, id) ON DELETE CASCADE,
  CONSTRAINT support_product_signal_events_request_unique UNIQUE (application_id, signal_id, request_id)
);

CREATE TABLE support_product_signal_clusters (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  signal_kind text NOT NULL CHECK (signal_kind IN (
    'bug', 'feature_request', 'pain', 'language', 'satisfaction', 'release_regression'
  )),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  summary text NOT NULL CHECK (length(summary) BETWEEN 1 AND 1000),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  status text NOT NULL CHECK (status IN ('proposed', 'validated', 'rejected', 'superseded')),
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  distinct_source_count integer NOT NULL CHECK (distinct_source_count > 0),
  locale text,
  app_version text,
  canonical_sha256 text NOT NULL CHECK (canonical_sha256 ~ '^[a-f0-9]{64}$'),
  extractor_kind text NOT NULL CHECK (extractor_kind IN ('human', 'agent', 'deterministic')),
  extractor_id text NOT NULL CHECK (length(extractor_id) BETWEEN 1 AND 200),
  extractor_revision text NOT NULL CHECK (length(extractor_revision) BETWEEN 1 AND 64),
  release_id uuid,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  validated_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT support_product_signal_clusters_request_unique UNIQUE (application_id, request_id),
  CONSTRAINT support_product_signal_clusters_window CHECK (last_seen_at >= first_seen_at),
  CONSTRAINT support_product_signal_clusters_release_fk
    FOREIGN KEY (application_id, release_id)
    REFERENCES release_trains(application_id, id) ON DELETE RESTRICT
);

CREATE TABLE support_product_signal_cluster_events (
  application_id uuid NOT NULL,
  cluster_id uuid NOT NULL,
  sequence integer NOT NULL CHECK (sequence > 0),
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  kind text NOT NULL CHECK (kind IN ('proposed', 'validated', 'rejected', 'superseded', 'materialized')),
  status text NOT NULL CHECK (status IN ('proposed', 'validated', 'rejected', 'superseded')),
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, cluster_id, sequence),
  CONSTRAINT support_product_cluster_events_cluster_fk
    FOREIGN KEY (application_id, cluster_id)
    REFERENCES support_product_signal_clusters(application_id, id) ON DELETE CASCADE,
  CONSTRAINT support_product_cluster_events_request_unique
    UNIQUE (application_id, cluster_id, request_id)
);

CREATE TABLE support_product_signal_cluster_members (
  application_id uuid NOT NULL,
  cluster_id uuid NOT NULL,
  signal_id uuid NOT NULL,
  membership_state text NOT NULL CHECK (membership_state IN (
    'proposed', 'validated', 'rejected', 'superseded'
  )),
  PRIMARY KEY (application_id, cluster_id, signal_id),
  CONSTRAINT support_product_cluster_members_cluster_fk
    FOREIGN KEY (application_id, cluster_id)
    REFERENCES support_product_signal_clusters(application_id, id) ON DELETE CASCADE,
  CONSTRAINT support_product_cluster_members_signal_fk
    FOREIGN KEY (application_id, signal_id)
    REFERENCES support_product_signals(application_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX support_product_signal_active_member_idx
  ON support_product_signal_cluster_members (application_id, signal_id)
  WHERE membership_state IN ('proposed', 'validated');

CREATE TABLE support_product_signal_cluster_evidence (
  application_id uuid NOT NULL,
  cluster_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  PRIMARY KEY (application_id, cluster_id, evidence_id),
  CONSTRAINT support_product_cluster_evidence_cluster_fk
    FOREIGN KEY (application_id, cluster_id)
    REFERENCES support_product_signal_clusters(application_id, id) ON DELETE CASCADE,
  CONSTRAINT support_product_cluster_evidence_evidence_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT
);

CREATE TABLE support_product_materializations (
  application_id uuid NOT NULL,
  id uuid NOT NULL,
  cluster_id uuid NOT NULL,
  cluster_version integer NOT NULL CHECK (cluster_version > 0),
  cluster_sha256 text NOT NULL CHECK (cluster_sha256 ~ '^[a-f0-9]{64}$'),
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  feedback_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  category text NOT NULL CHECK (category IN (
    'feature_request', 'bug_report', 'usability', 'content', 'other'
  )),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT support_product_materializations_cluster_version_unique
    UNIQUE (application_id, cluster_id, cluster_version),
  CONSTRAINT support_product_materializations_request_unique
    UNIQUE (application_id, request_id),
  CONSTRAINT support_product_materializations_cluster_fk
    FOREIGN KEY (application_id, cluster_id)
    REFERENCES support_product_signal_clusters(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT support_product_materializations_feedback_fk
    FOREIGN KEY (application_id, feedback_id)
    REFERENCES product_feedback_submissions(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT support_product_materializations_evidence_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT
);
