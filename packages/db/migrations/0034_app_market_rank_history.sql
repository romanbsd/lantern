CREATE TABLE app_market_rank_checkpoints (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  evidence_id uuid NOT NULL,
  run_id uuid NOT NULL,
  storefront text NOT NULL,
  keyword text NOT NULL,
  apple_app_id text NOT NULL,
  status text NOT NULL,
  rank integer,
  coverage_limit integer NOT NULL,
  observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT app_market_rank_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT app_market_rank_evidence_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT app_market_rank_run_fk
    FOREIGN KEY (application_id, run_id)
    REFERENCES agent_runs(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT app_market_rank_storefront_check CHECK (storefront ~ '^[A-Z]{2}$'),
  CONSTRAINT app_market_rank_keyword_check CHECK (length(keyword) BETWEEN 1 AND 100),
  CONSTRAINT app_market_rank_app_id_check CHECK (apple_app_id ~ '^\d{1,20}$'),
  CONSTRAINT app_market_rank_status_check CHECK (status IN ('observed', 'not_observed')),
  CONSTRAINT app_market_rank_coverage_check CHECK (coverage_limit BETWEEN 1 AND 200),
  CONSTRAINT app_market_rank_shape_check CHECK (
    (status = 'observed' AND rank BETWEEN 1 AND coverage_limit)
    OR (status = 'not_observed' AND rank IS NULL)
  ),
  CONSTRAINT app_market_rank_evidence_item_unique
    UNIQUE (application_id, evidence_id, keyword, apple_app_id)
);

CREATE INDEX app_market_rank_history_idx
  ON app_market_rank_checkpoints
  (application_id, storefront, keyword, apple_app_id, observed_at DESC, id DESC);

CREATE INDEX app_market_rank_freshness_idx
  ON app_market_rank_checkpoints (application_id, observed_at DESC);
