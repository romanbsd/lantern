CREATE TABLE memory_recall_events (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  run_id uuid,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  query_sha256 text NOT NULL CHECK (query_sha256 ~ '^[a-f0-9]{64}$'),
  intent text,
  backend text NOT NULL CHECK (
    backend IN ('postgres', 'mnemon', 'postgres_fallback')
  ),
  candidate_count integer NOT NULL CHECK (candidate_count >= 0),
  returned_count integer NOT NULL CHECK (returned_count >= 0),
  stale_candidate_count integer NOT NULL CHECK (stale_candidate_count >= 0),
  superseded_candidate_count integer NOT NULL CHECK (
    superseded_candidate_count >= 0
  ),
  policy_filtered_candidate_count integer NOT NULL CHECK (
    policy_filtered_candidate_count >= 0
  ),
  returned_memory_ids uuid[] NOT NULL DEFAULT '{}',
  observed_at timestamptz NOT NULL,
  PRIMARY KEY (application_id, id),
  CONSTRAINT memory_recall_events_request_unique
    UNIQUE (application_id, request_id),
  CONSTRAINT memory_recall_events_run_fk
    FOREIGN KEY (application_id, run_id)
    REFERENCES agent_runs(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT memory_recall_events_returned_lte_candidates
    CHECK (returned_count <= candidate_count),
  CONSTRAINT memory_recall_events_rejected_lte_candidates
    CHECK (
      stale_candidate_count
      + superseded_candidate_count
      + policy_filtered_candidate_count
      <= candidate_count - returned_count
    )
);

CREATE INDEX memory_recall_events_application_observed_idx
  ON memory_recall_events (application_id, observed_at DESC, id DESC);

CREATE TABLE memory_recall_assessments (
  application_id uuid NOT NULL,
  id uuid NOT NULL,
  recall_event_id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  irrelevant_memory_ids uuid[] NOT NULL DEFAULT '{}',
  contradictions jsonb NOT NULL DEFAULT '[]'::jsonb,
  evaluator_id text NOT NULL CHECK (length(trim(evaluator_id)) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL,
  specification jsonb NOT NULL,
  PRIMARY KEY (application_id, id),
  CONSTRAINT memory_recall_assessments_event_fk
    FOREIGN KEY (application_id, recall_event_id)
    REFERENCES memory_recall_events(application_id, id) ON DELETE CASCADE,
  CONSTRAINT memory_recall_assessments_event_unique
    UNIQUE (application_id, recall_event_id),
  CONSTRAINT memory_recall_assessments_request_unique
    UNIQUE (application_id, request_id)
);

CREATE INDEX memory_recall_assessments_application_created_idx
  ON memory_recall_assessments (application_id, created_at DESC, id DESC);
