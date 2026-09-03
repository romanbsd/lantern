CREATE TABLE operational_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fingerprint text NOT NULL UNIQUE
    CHECK (length(fingerprint) BETWEEN 1 AND 240),
  kind text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_.-]{2,119}$'),
  severity text NOT NULL CHECK (severity IN ('warning', 'error', 'critical')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  message text NOT NULL CHECK (length(message) BETWEEN 1 AND 2000),
  company_id uuid REFERENCES companies(id) ON DELETE SET NULL,
  application_id uuid REFERENCES applications(id) ON DELETE SET NULL,
  run_id uuid REFERENCES agent_runs(id) ON DELETE SET NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurrence_count integer NOT NULL DEFAULT 1 CHECK (occurrence_count > 0),
  first_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at timestamptz,
  search_document tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', coalesce(kind, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(message, '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(details::text, '')), 'C')
  ) STORED,
  CONSTRAINT operational_alerts_resolution_consistent CHECK (
    (status = 'open' AND resolved_at IS NULL)
    OR (status = 'resolved' AND resolved_at IS NOT NULL)
  )
);

CREATE INDEX operational_alerts_open_idx
  ON operational_alerts (severity, last_seen_at DESC)
  WHERE status = 'open';
CREATE INDEX operational_alerts_application_idx
  ON operational_alerts (application_id, status, last_seen_at DESC)
  WHERE application_id IS NOT NULL;
CREATE INDEX operational_alerts_search_idx
  ON operational_alerts USING gin (search_document);

COMMENT ON TABLE operational_alerts IS
  'Deduplicated current failure state for operator action; audit_events remains the immutable event history.';
