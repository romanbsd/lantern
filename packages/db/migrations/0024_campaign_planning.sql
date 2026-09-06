CREATE TYPE campaign_status AS ENUM (
  'draft', 'active', 'paused', 'completed', 'cancelled'
);

CREATE TYPE campaign_channel AS ENUM (
  'web', 'store', 'lifecycle', 'social'
);

ALTER TABLE asset_revisions
  ADD CONSTRAINT asset_revisions_application_id_asset_unique
  UNIQUE (application_id, id, asset_id);

CREATE TABLE campaigns (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) > 0),
  status campaign_status NOT NULL DEFAULT 'draft',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  brief jsonb NOT NULL,
  starts_at timestamptz,
  ends_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT campaigns_schedule CHECK (
    starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at
  )
);

CREATE TABLE campaign_opportunities (
  application_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  opportunity_id uuid NOT NULL,
  PRIMARY KEY (application_id, campaign_id, opportunity_id),
  CONSTRAINT campaign_opportunities_campaign_fk
    FOREIGN KEY (application_id, campaign_id)
    REFERENCES campaigns(application_id, id) ON DELETE CASCADE,
  CONSTRAINT campaign_opportunities_opportunity_fk
    FOREIGN KEY (application_id, opportunity_id)
    REFERENCES opportunities(application_id, id) ON DELETE RESTRICT
);

CREATE TABLE campaign_hypotheses (
  application_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  hypothesis_id uuid NOT NULL,
  PRIMARY KEY (application_id, campaign_id, hypothesis_id),
  CONSTRAINT campaign_hypotheses_campaign_fk
    FOREIGN KEY (application_id, campaign_id)
    REFERENCES campaigns(application_id, id) ON DELETE CASCADE,
  CONSTRAINT campaign_hypotheses_hypothesis_fk
    FOREIGN KEY (application_id, hypothesis_id)
    REFERENCES hypotheses(application_id, id) ON DELETE RESTRICT
);

CREATE TABLE campaign_experiments (
  application_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  experiment_id uuid NOT NULL,
  PRIMARY KEY (application_id, campaign_id, experiment_id),
  CONSTRAINT campaign_experiments_campaign_fk
    FOREIGN KEY (application_id, campaign_id)
    REFERENCES campaigns(application_id, id) ON DELETE CASCADE,
  CONSTRAINT campaign_experiments_experiment_fk
    FOREIGN KEY (application_id, experiment_id)
    REFERENCES experiments(application_id, id) ON DELETE RESTRICT
);

CREATE TABLE campaign_deliverables (
  application_id uuid NOT NULL,
  id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) > 0),
  channel campaign_channel NOT NULL,
  format text NOT NULL CHECK (length(format) > 0),
  brief text NOT NULL CHECK (length(brief) > 0),
  risk risk_level NOT NULL,
  distribution jsonb NOT NULL,
  target_metric jsonb NOT NULL,
  due_at timestamptz,
  asset_id uuid,
  asset_revision_id uuid,
  run_id uuid,
  external_action_id uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT campaign_deliverables_name_unique
    UNIQUE (application_id, campaign_id, channel, name),
  CONSTRAINT campaign_deliverables_campaign_fk
    FOREIGN KEY (application_id, campaign_id)
    REFERENCES campaigns(application_id, id) ON DELETE CASCADE,
  CONSTRAINT campaign_deliverables_asset_fk
    FOREIGN KEY (application_id, asset_id)
    REFERENCES assets(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT campaign_deliverables_revision_fk
    FOREIGN KEY (application_id, asset_revision_id, asset_id)
    REFERENCES asset_revisions(application_id, id, asset_id) ON DELETE RESTRICT,
  CONSTRAINT campaign_deliverables_run_fk
    FOREIGN KEY (application_id, run_id)
    REFERENCES agent_runs(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT campaign_deliverables_action_fk
    FOREIGN KEY (application_id, external_action_id)
    REFERENCES external_actions(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT campaign_deliverables_revision_requires_asset CHECK (
    asset_revision_id IS NULL OR asset_id IS NOT NULL
  )
);

CREATE INDEX campaign_deliverables_application_due_idx
  ON campaign_deliverables (application_id, due_at, campaign_id);

CREATE TABLE campaign_mutations (
  application_id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  campaign_id uuid NOT NULL,
  deliverable_id uuid,
  kind text NOT NULL CHECK (kind IN ('create', 'status', 'link')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, request_id),
  CONSTRAINT campaign_mutations_campaign_fk
    FOREIGN KEY (application_id, campaign_id)
    REFERENCES campaigns(application_id, id) ON DELETE CASCADE,
  CONSTRAINT campaign_mutations_deliverable_fk
    FOREIGN KEY (application_id, deliverable_id)
    REFERENCES campaign_deliverables(application_id, id) ON DELETE CASCADE
);

CREATE INDEX campaigns_application_status_idx
  ON campaigns (application_id, status, updated_at DESC);
