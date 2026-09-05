CREATE TABLE opportunity_ranking_policies (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  weights jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  created_by text NOT NULL,
  request_id uuid,
  PRIMARY KEY (application_id, version),
  UNIQUE (application_id, request_id)
);

CREATE TABLE opportunity_ranking_evaluations (
  application_id uuid NOT NULL,
  id uuid NOT NULL,
  opportunity_id uuid NOT NULL,
  policy_version integer NOT NULL,
  dimensions jsonb NOT NULL,
  weights jsonb NOT NULL,
  score double precision NOT NULL CHECK (score >= 0 AND score <= 1),
  observation_ids uuid[] NOT NULL CHECK (cardinality(observation_ids) > 0),
  evidence_ids uuid[] NOT NULL CHECK (cardinality(evidence_ids) > 0),
  assessment jsonb NOT NULL,
  evaluated_at timestamptz NOT NULL,
  evaluated_by text NOT NULL,
  request_id uuid NOT NULL,
  PRIMARY KEY (application_id, id),
  UNIQUE (application_id, request_id),
  CONSTRAINT opportunity_ranking_evaluation_opportunity_fk
    FOREIGN KEY (application_id, opportunity_id)
    REFERENCES opportunities(application_id, id) ON DELETE CASCADE,
  CONSTRAINT opportunity_ranking_evaluation_policy_fk
    FOREIGN KEY (application_id, policy_version)
    REFERENCES opportunity_ranking_policies(application_id, version)
    ON DELETE RESTRICT
);

CREATE TABLE opportunity_dispositions (
  application_id uuid NOT NULL,
  id uuid NOT NULL,
  opportunity_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('accepted', 'rejected', 'deferred')),
  reason text NOT NULL CHECK (length(btrim(reason)) > 0),
  actor_id text NOT NULL,
  request_id uuid NOT NULL,
  decided_at timestamptz NOT NULL,
  PRIMARY KEY (application_id, id),
  UNIQUE (application_id, request_id),
  CONSTRAINT opportunity_disposition_opportunity_fk
    FOREIGN KEY (application_id, opportunity_id)
    REFERENCES opportunities(application_id, id) ON DELETE CASCADE
);

CREATE INDEX opportunity_ranking_evaluations_latest_idx
  ON opportunity_ranking_evaluations
    (application_id, opportunity_id, evaluated_at DESC, id DESC);
CREATE INDEX opportunity_dispositions_latest_idx
  ON opportunity_dispositions
    (application_id, opportunity_id, decided_at DESC, id DESC);
