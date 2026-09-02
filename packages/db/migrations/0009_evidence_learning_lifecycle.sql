CREATE TABLE observations (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  observed_at timestamptz NOT NULL,
  specification jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id)
);

CREATE TABLE observation_evidence (
  application_id uuid NOT NULL,
  observation_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  PRIMARY KEY (application_id, observation_id, evidence_id),
  CONSTRAINT observation_evidence_observation_fk
    FOREIGN KEY (application_id, observation_id)
    REFERENCES observations(application_id, id) ON DELETE CASCADE,
  CONSTRAINT observation_evidence_evidence_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT
);

CREATE TABLE opportunities (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  observed_at timestamptz NOT NULL,
  specification jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id)
);

CREATE TABLE opportunity_observations (
  application_id uuid NOT NULL,
  opportunity_id uuid NOT NULL,
  observation_id uuid NOT NULL,
  PRIMARY KEY (application_id, opportunity_id, observation_id),
  CONSTRAINT opportunity_observations_opportunity_fk
    FOREIGN KEY (application_id, opportunity_id)
    REFERENCES opportunities(application_id, id) ON DELETE CASCADE,
  CONSTRAINT opportunity_observations_observation_fk
    FOREIGN KEY (application_id, observation_id)
    REFERENCES observations(application_id, id) ON DELETE RESTRICT
);

CREATE TABLE hypotheses (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  specification jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id)
);

CREATE TABLE hypothesis_opportunities (
  application_id uuid NOT NULL,
  hypothesis_id uuid NOT NULL,
  opportunity_id uuid NOT NULL,
  PRIMARY KEY (application_id, hypothesis_id, opportunity_id),
  CONSTRAINT hypothesis_opportunities_hypothesis_fk
    FOREIGN KEY (application_id, hypothesis_id)
    REFERENCES hypotheses(application_id, id) ON DELETE CASCADE,
  CONSTRAINT hypothesis_opportunities_opportunity_fk
    FOREIGN KEY (application_id, opportunity_id)
    REFERENCES opportunities(application_id, id) ON DELETE RESTRICT
);

ALTER TABLE experiments
  ADD CONSTRAINT experiments_hypothesis_fk
  FOREIGN KEY (application_id, hypothesis_id)
  REFERENCES hypotheses(application_id, id) ON DELETE RESTRICT;

CREATE TABLE experiment_outcome_evidence (
  application_id uuid NOT NULL,
  experiment_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  PRIMARY KEY (application_id, experiment_id, evidence_id),
  CONSTRAINT experiment_outcome_evidence_experiment_fk
    FOREIGN KEY (application_id, experiment_id)
    REFERENCES experiments(application_id, id) ON DELETE CASCADE,
  CONSTRAINT experiment_outcome_evidence_evidence_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX experiment_events_application_request_unique
  ON experiment_events (application_id, request_id);

CREATE INDEX observations_application_observed_idx
  ON observations (application_id, observed_at DESC);
CREATE INDEX opportunities_application_observed_idx
  ON opportunities (application_id, observed_at DESC);
CREATE INDEX hypotheses_application_created_idx
  ON hypotheses (application_id, created_at DESC);
