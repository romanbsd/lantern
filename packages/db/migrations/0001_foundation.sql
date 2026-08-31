CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TYPE project_status AS ENUM ('draft', 'active', 'paused', 'retired');
CREATE TYPE budget_scope AS ENUM ('project', 'agent', 'experiment', 'tool', 'portfolio');
CREATE TYPE reservation_status AS ENUM ('reserved', 'settled', 'released');
CREATE TYPE experiment_status AS ENUM ('draft', 'approved', 'running', 'insufficient_data', 'won', 'lost', 'inconclusive', 'scaled', 'retired');
CREATE TYPE approval_status AS ENUM ('pending', 'approved', 'rejected');
CREATE TYPE risk_level AS ENUM ('low', 'medium', 'high', 'prohibited');
CREATE TYPE asset_status AS ENUM ('draft', 'quality_rejected', 'pending_approval', 'approved', 'published', 'retired');

CREATE TABLE projects (
  id uuid PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  status project_status NOT NULL,
  default_monthly_budget_micros bigint NOT NULL CHECK (default_monthly_budget_micros >= 0),
  timezone text NOT NULL DEFAULT 'UTC',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE project_controls (
  project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  external_actions_enabled boolean NOT NULL DEFAULT false,
  model_actions_enabled boolean NOT NULL DEFAULT false,
  publishing_enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL DEFAULT 'system'
);

CREATE TABLE budget_limits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid REFERENCES projects(id) ON DELETE CASCADE,
  scope budget_scope NOT NULL,
  scope_id text NOT NULL,
  monthly_limit_micros bigint NOT NULL CHECK (monthly_limit_micros >= 0),
  warning_percent integer NOT NULL DEFAULT 80 CHECK (warning_percent BETWEEN 1 AND 99),
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT budget_limits_scope_unique UNIQUE NULLS NOT DISTINCT (project_id, scope, scope_id),
  CONSTRAINT budget_limits_project_scope CHECK (
    (scope = 'portfolio' AND project_id IS NULL)
    OR (scope <> 'portfolio' AND project_id IS NOT NULL)
  )
);

CREATE TABLE budget_reservations (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  agent_run_id uuid NOT NULL,
  experiment_id uuid,
  agent_id text NOT NULL,
  tool_id text NOT NULL,
  billing_month text NOT NULL CHECK (billing_month ~ '^[0-9]{4}-[0-9]{2}$'),
  estimated_cost_micros bigint NOT NULL CHECK (estimated_cost_micros > 0),
  actual_cost_micros bigint CHECK (actual_cost_micros IS NULL OR actual_cost_micros >= 0),
  status reservation_status NOT NULL DEFAULT 'reserved',
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  PRIMARY KEY (project_id, id),
  CONSTRAINT budget_reservations_idempotency_unique UNIQUE (project_id, idempotency_key)
);
CREATE INDEX budget_reservations_month_idx ON budget_reservations (billing_month, project_id);

CREATE TABLE experiments (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  hypothesis_id uuid NOT NULL,
  title text NOT NULL,
  status experiment_status NOT NULL DEFAULT 'draft',
  specification jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, id),
  CONSTRAINT experiments_project_hypothesis_unique UNIQUE (project_id, hypothesis_id)
);

CREATE TABLE experiment_events (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id uuid NOT NULL,
  experiment_id uuid NOT NULL,
  from_status experiment_status,
  to_status experiment_status NOT NULL,
  actor_type text NOT NULL,
  actor_id text NOT NULL,
  request_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT experiment_events_experiment_fk FOREIGN KEY (project_id, experiment_id)
    REFERENCES experiments(project_id, id) ON DELETE CASCADE
);
CREATE INDEX experiment_events_project_experiment_idx
  ON experiment_events (project_id, experiment_id, sequence);

CREATE TABLE assets (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  experiment_id uuid NOT NULL,
  status asset_status NOT NULL,
  channel text NOT NULL,
  format text NOT NULL,
  title text NOT NULL,
  content text NOT NULL,
  call_to_action text NOT NULL,
  risk risk_level NOT NULL,
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, id),
  CONSTRAINT assets_experiment_fk FOREIGN KEY (project_id, experiment_id)
    REFERENCES experiments(project_id, id) ON DELETE CASCADE
);

CREATE TABLE approvals (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  asset_id uuid NOT NULL,
  status approval_status NOT NULL DEFAULT 'pending',
  requested_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by text,
  reason text,
  PRIMARY KEY (project_id, id),
  CONSTRAINT approvals_asset_fk FOREIGN KEY (project_id, asset_id)
    REFERENCES assets(project_id, id) ON DELETE CASCADE
);
CREATE INDEX approvals_pending_idx ON approvals (project_id, status, requested_at);

CREATE TABLE publications (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  approval_id uuid NOT NULL,
  asset_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  provider text NOT NULL,
  provider_publication_id text NOT NULL,
  canonical_url text NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, id),
  CONSTRAINT publications_approval_fk FOREIGN KEY (project_id, approval_id)
    REFERENCES approvals(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT publications_asset_fk FOREIGN KEY (project_id, asset_id)
    REFERENCES assets(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT publications_idempotency_unique UNIQUE (project_id, idempotency_key),
  CONSTRAINT publications_provider_unique UNIQUE (project_id, provider, provider_publication_id)
);

CREATE TABLE external_actions (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  action_type text NOT NULL,
  idempotency_key text NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  status text NOT NULL,
  response jsonb,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  PRIMARY KEY (project_id, id),
  CONSTRAINT external_actions_idempotency_unique UNIQUE (project_id, action_type, idempotency_key)
);

CREATE TABLE "user" (
  id text PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL UNIQUE,
  email_verified boolean NOT NULL DEFAULT false,
  image text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE "session" (
  id text PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  token text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  ip_address text,
  user_agent text,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE
);

CREATE TABLE account (
  id text PRIMARY KEY,
  account_id text NOT NULL,
  provider_id text NOT NULL,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  access_token text,
  refresh_token text,
  id_token text,
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  scope text,
  password text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT account_provider_unique UNIQUE (provider_id, account_id)
);

CREATE TABLE verification (
  id text PRIMARY KEY,
  identifier text NOT NULL,
  value text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz,
  updated_at timestamptz
);

INSERT INTO projects (id, slug, name, status, default_monthly_budget_micros)
VALUES
  ('11111111-1111-4111-8111-111111111111', 'spore', 'Spore', 'active', 100000000),
  ('22222222-2222-4222-8222-222222222222', 'mycologist', 'Mycologist', 'draft', 100000000);

INSERT INTO budget_limits (project_id, scope, scope_id, monthly_limit_micros)
SELECT id, 'project', id::text, default_monthly_budget_micros FROM projects;

INSERT INTO project_controls (project_id)
SELECT id FROM projects;
