CREATE TABLE raw_artifacts (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  provider text NOT NULL,
  stream text NOT NULL,
  source_id text NOT NULL,
  media_type text NOT NULL,
  encoding text NOT NULL,
  content text NOT NULL,
  content_sha256 text NOT NULL,
  byte_size integer NOT NULL,
  collected_at timestamptz NOT NULL,
  source_updated_at timestamptz,
  sensitivity data_sensitivity NOT NULL,
  provenance jsonb NOT NULL DEFAULT '[]'::jsonb,
  trace_id uuid NOT NULL,
  causation_id uuid,
  correlation_id uuid,
  created_by_kind text NOT NULL,
  created_by_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT raw_artifacts_application_fk FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT raw_artifacts_provider_check CHECK (
    provider ~ '^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$'
  ),
  CONSTRAINT raw_artifacts_stream_check CHECK (
    stream ~ '^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$'
  ),
  CONSTRAINT raw_artifacts_encoding_check CHECK (encoding IN ('utf8', 'base64')),
  CONSTRAINT raw_artifacts_sha256_check CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  CONSTRAINT raw_artifacts_byte_size_check CHECK (byte_size BETWEEN 0 AND 524288)
);
CREATE UNIQUE INDEX raw_artifacts_source_content_unique
  ON raw_artifacts (application_id, provider, stream, source_id, content_sha256);
CREATE INDEX raw_artifacts_application_collected_idx
  ON raw_artifacts (application_id, collected_at DESC, id);

CREATE TABLE metric_series (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  provider text NOT NULL,
  stream text NOT NULL,
  metric text NOT NULL,
  unit text NOT NULL,
  dimensions jsonb NOT NULL,
  definition_sha256 text NOT NULL,
  provenance jsonb NOT NULL DEFAULT '[]'::jsonb,
  trace_id uuid NOT NULL,
  causation_id uuid,
  correlation_id uuid,
  created_by_kind text NOT NULL,
  created_by_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT metric_series_application_fk FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT metric_series_provider_check CHECK (
    provider ~ '^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$'
  ),
  CONSTRAINT metric_series_stream_check CHECK (
    stream ~ '^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$'
  ),
  CONSTRAINT metric_series_metric_check CHECK (
    metric ~ '^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$'
  ),
  CONSTRAINT metric_series_dimensions_object_check CHECK (
    jsonb_typeof(dimensions) = 'object'
  ),
  CONSTRAINT metric_series_definition_sha256_check CHECK (
    definition_sha256 ~ '^[a-f0-9]{64}$'
  )
);
CREATE UNIQUE INDEX metric_series_definition_unique
  ON metric_series (application_id, definition_sha256);
CREATE INDEX metric_series_application_metric_idx
  ON metric_series (application_id, metric, id);

CREATE TABLE metric_observations (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  series_id uuid NOT NULL,
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  value numeric NOT NULL,
  identity_coverage double precision NOT NULL,
  attribution_confidence double precision NOT NULL,
  raw_artifact_id uuid NOT NULL,
  normalization_revision text NOT NULL,
  normalized_at timestamptz NOT NULL,
  fresh_until timestamptz NOT NULL,
  provenance jsonb NOT NULL DEFAULT '[]'::jsonb,
  trace_id uuid NOT NULL,
  causation_id uuid,
  correlation_id uuid,
  created_by_kind text NOT NULL,
  created_by_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT metric_observations_application_fk FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT metric_observations_series_fk FOREIGN KEY (application_id, series_id)
    REFERENCES metric_series(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT metric_observations_artifact_fk FOREIGN KEY (application_id, raw_artifact_id)
    REFERENCES raw_artifacts(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT metric_observations_window_check CHECK (window_end > window_start),
  CONSTRAINT metric_observations_identity_coverage_check CHECK (
    identity_coverage BETWEEN 0 AND 1
  ),
  CONSTRAINT metric_observations_attribution_confidence_check CHECK (
    attribution_confidence BETWEEN 0 AND 1
  ),
  CONSTRAINT metric_observations_freshness_check CHECK (fresh_until >= normalized_at)
);
CREATE UNIQUE INDEX metric_observations_normalization_unique
  ON metric_observations (
    application_id, series_id, window_start, window_end,
    raw_artifact_id, normalization_revision
  );
CREATE INDEX metric_observations_series_window_idx
  ON metric_observations (application_id, series_id, window_end DESC, id);

CREATE TABLE collection_cursors (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  provider text NOT NULL,
  stream text NOT NULL,
  cursor jsonb NOT NULL,
  cursor_sha256 text NOT NULL,
  watermark_at timestamptz,
  last_attempt_at timestamptz NOT NULL,
  last_success_at timestamptz,
  fresh_until timestamptz,
  status text NOT NULL,
  error_code text,
  error_message text,
  provenance jsonb NOT NULL DEFAULT '[]'::jsonb,
  trace_id uuid NOT NULL,
  causation_id uuid,
  correlation_id uuid,
  created_by_kind text NOT NULL,
  created_by_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  version integer NOT NULL,
  PRIMARY KEY (application_id, id),
  CONSTRAINT collection_cursors_application_fk FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT collection_cursors_provider_check CHECK (
    provider ~ '^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$'
  ),
  CONSTRAINT collection_cursors_stream_check CHECK (
    stream ~ '^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$'
  ),
  CONSTRAINT collection_cursors_sha256_check CHECK (cursor_sha256 ~ '^[a-f0-9]{64}$'),
  CONSTRAINT collection_cursors_status_check CHECK (
    status IN ('never', 'healthy', 'stale', 'failed')
  ),
  CONSTRAINT collection_cursors_version_check CHECK (version > 0),
  CONSTRAINT collection_cursors_success_check CHECK (
    (status IN ('healthy', 'stale') AND last_success_at IS NOT NULL AND fresh_until IS NOT NULL
      AND error_code IS NULL AND error_message IS NULL)
    OR status IN ('never', 'failed')
  )
);
CREATE UNIQUE INDEX collection_cursors_stream_unique
  ON collection_cursors (application_id, provider, stream);
CREATE INDEX collection_cursors_freshness_idx
  ON collection_cursors (application_id, fresh_until, provider, stream);

ALTER TABLE evidence_records
  ADD CONSTRAINT evidence_records_raw_artifact_fk FOREIGN KEY (
    application_id, artifact_id
  ) REFERENCES raw_artifacts(application_id, id) ON DELETE RESTRICT NOT VALID;
