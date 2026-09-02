CREATE TABLE audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  level text NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warn', 'error')),
  event_type text NOT NULL CHECK (event_type ~ '^[a-z][a-z0-9_.-]{2,119}$'),
  service text NOT NULL CHECK (length(service) BETWEEN 1 AND 120),
  message text NOT NULL CHECK (length(message) BETWEEN 1 AND 2000),
  company_id uuid REFERENCES companies(id) ON DELETE SET NULL,
  application_id uuid REFERENCES applications(id) ON DELETE SET NULL,
  run_id uuid REFERENCES agent_runs(id) ON DELETE SET NULL,
  actor_kind text CHECK (actor_kind IN ('human', 'agent', 'service', 'system')),
  actor_id text,
  request_id text,
  trace_id text,
  correlation_id text,
  source text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  search_document tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', coalesce(event_type, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(message, '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(source, '')), 'C') ||
    setweight(to_tsvector('simple', coalesce(metadata::text, '')), 'D')
  ) STORED,
  CONSTRAINT audit_events_actor_pair CHECK (
    (actor_kind IS NULL AND actor_id IS NULL)
    OR (actor_kind IS NOT NULL AND actor_id IS NOT NULL)
  )
);

CREATE INDEX audit_events_search_idx ON audit_events USING gin (search_document);
CREATE INDEX audit_events_occurred_idx ON audit_events (occurred_at DESC, id DESC);
CREATE INDEX audit_events_application_idx
  ON audit_events (application_id, occurred_at DESC, id DESC)
  WHERE application_id IS NOT NULL;
CREATE INDEX audit_events_run_idx
  ON audit_events (run_id, occurred_at DESC, id DESC)
  WHERE run_id IS NOT NULL;
CREATE INDEX audit_events_type_idx
  ON audit_events (event_type, occurred_at DESC, id DESC);

COMMENT ON TABLE audit_events IS
  'Searchable operator/security audit events. Runtime diagnostic logs remain in stdout/journald.';
