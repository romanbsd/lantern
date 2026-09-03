CREATE TYPE integration_connection_scope AS ENUM ('application', 'portfolio');
CREATE TYPE integration_health_status AS ENUM (
  'unchecked', 'checking', 'healthy', 'expired', 'under_scoped',
  'rate_limited', 'misconfigured', 'unavailable'
);

CREATE TABLE integration_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  application_id uuid REFERENCES applications(id) ON DELETE CASCADE,
  scope integration_connection_scope NOT NULL,
  provider text NOT NULL,
  display_name text NOT NULL,
  capabilities jsonb NOT NULL,
  secret_ref text,
  granted_scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
  account_identity text NOT NULL,
  manifest_revision text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  health_status integration_health_status NOT NULL DEFAULT 'unchecked',
  health_code text,
  health_message text,
  retry_at timestamptz,
  last_checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by text NOT NULL,
  trace_id uuid NOT NULL DEFAULT gen_random_uuid(),
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT integration_connections_scope_application_check CHECK (
    (scope = 'application' AND application_id IS NOT NULL) OR
    (scope = 'portfolio' AND application_id IS NULL)
  ),
  CONSTRAINT integration_connections_provider_check CHECK (
    provider ~ '^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$'
  ),
  CONSTRAINT integration_connections_secret_ref_check CHECK (
    secret_ref IS NULL OR secret_ref ~ '^[A-Z][A-Z0-9_]{2,127}$'
  ),
  CONSTRAINT integration_connections_capabilities_array_check CHECK (
    jsonb_typeof(capabilities) = 'array' AND jsonb_array_length(capabilities) > 0
  ),
  CONSTRAINT integration_connections_granted_scopes_array_check CHECK (
    jsonb_typeof(granted_scopes) = 'array'
  ),
  CONSTRAINT integration_connections_version_positive CHECK (version > 0)
);

CREATE UNIQUE INDEX integration_connections_scope_provider_unique
  ON integration_connections(company_id, application_id, provider) NULLS NOT DISTINCT;
CREATE INDEX integration_connections_application_lookup
  ON integration_connections(company_id, application_id, enabled, provider);
