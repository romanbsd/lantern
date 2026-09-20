CREATE TABLE learning_promotions (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  experiment_id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  status text NOT NULL CHECK (status IN ('pending', 'promoted', 'rejected')),
  memory_id uuid,
  specification jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (application_id, id),
  CONSTRAINT learning_promotions_experiment_fk
    FOREIGN KEY (application_id, experiment_id)
    REFERENCES experiments(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT learning_promotions_request_unique
    UNIQUE (application_id, request_id)
);

CREATE UNIQUE INDEX learning_promotions_active_experiment_unique
  ON learning_promotions (application_id, experiment_id)
  WHERE status IN ('pending', 'promoted');

CREATE INDEX learning_promotions_application_created_idx
  ON learning_promotions (application_id, created_at DESC, id DESC);
