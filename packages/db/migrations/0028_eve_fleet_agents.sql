-- Platform-scoped Eve worker fleet desired state.
-- Host infrastructure (not per-app product data); no application scope column.
-- Payload is a view + command relay; this table is the source of truth.

CREATE TABLE eve_fleet_agents (
  key text PRIMARY KEY
    CHECK (key ~ '^[a-z][a-z0-9-]*$'),
  name text NOT NULL
    CHECK (length(name) > 0 AND length(name) <= 200),
  description text
    CHECK (description IS NULL OR length(description) <= 4000),
  enabled boolean NOT NULL DEFAULT true,
  worker_path text NOT NULL
    CHECK (length(worker_path) > 0 AND length(worker_path) <= 1000),
  port integer NOT NULL
    CHECK (port >= 1 AND port <= 65535),
  runtime_profile text
    CHECK (runtime_profile IS NULL OR (length(runtime_profile) > 0 AND length(runtime_profile) <= 200)),
  xmpp_enabled boolean NOT NULL DEFAULT false,
  xmpp_jid text
    CHECK (xmpp_jid IS NULL OR (length(xmpp_jid) > 0 AND length(xmpp_jid) <= 500)),
  desired_revision bigint NOT NULL DEFAULT 1
    CHECK (desired_revision > 0),
  applied_revision bigint
    CHECK (applied_revision IS NULL OR applied_revision > 0),
  last_reconcile_at timestamptz,
  last_reconcile_status text
    CHECK (
      last_reconcile_status IS NULL
      OR last_reconcile_status IN ('pending', 'applied', 'failed')
    ),
  last_reconcile_error text
    CHECK (last_reconcile_error IS NULL OR length(last_reconcile_error) <= 4000),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT eve_fleet_agents_port_unique UNIQUE (port)
);

CREATE INDEX eve_fleet_agents_enabled_idx
  ON eve_fleet_agents (enabled)
  WHERE archived_at IS NULL;

INSERT INTO eve_fleet_agents (
  key, name, description, enabled, worker_path, port, desired_revision
) VALUES
  (
    'director',
    'Marketing Director',
    'Eve marketing role worker',
    true,
    '/opt/lantern/current/apps/eve-marketing-team/agents/director',
    20200,
    1
  ),
  (
    'researcher',
    'Market Researcher',
    'Eve marketing role worker',
    true,
    '/opt/lantern/current/apps/eve-marketing-team/agents/researcher',
    20201,
    1
  ),
  (
    'growth-analyst',
    'Growth Analyst',
    'Eve marketing role worker',
    true,
    '/opt/lantern/current/apps/eve-marketing-team/agents/growth-analyst',
    20202,
    1
  ),
  (
    'aso-release-manager',
    'ASO and Release Manager',
    'Eve marketing role worker',
    true,
    '/opt/lantern/current/apps/eve-marketing-team/agents/aso-release-manager',
    20203,
    1
  ),
  (
    'content-strategist',
    'Content Strategist',
    'Eve marketing role worker',
    true,
    '/opt/lantern/current/apps/eve-marketing-team/agents/content-strategist',
    20204,
    1
  ),
  (
    'creative-producer',
    'Writer and Creative Producer',
    'Eve marketing role worker',
    true,
    '/opt/lantern/current/apps/eve-marketing-team/agents/creative-producer',
    20205,
    1
  ),
  (
    'quality-compliance-editor',
    'Quality and Compliance Editor',
    'Eve marketing role worker',
    true,
    '/opt/lantern/current/apps/eve-marketing-team/agents/quality-compliance-editor',
    20206,
    1
  ),
  (
    'lifecycle-manager',
    'Lifecycle Manager',
    'Eve marketing role worker',
    true,
    '/opt/lantern/current/apps/eve-marketing-team/agents/lifecycle-manager',
    20207,
    1
  );
