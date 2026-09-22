-- M12-S01a: application-scoped, read-only paid-media reconciliation.
-- paid_media_bindings pins an application to one immutable provider account
-- via one integration connection, with the campaign IDs (never names) it
-- may trust, the declared currency/timezone/attribution, and a project spend
-- ceiling used only for read-only findings (never reservation or control).
--
-- paid_media_report_revisions is the additive correction ledger: one
-- immutable row per distinct (binding, day, closed/partial, content hash),
-- each linked to its raw_artifacts evidence. Replaying an identical report
-- is a no-op; a restated report adds a row; the current view is the
-- deterministic latest-valid projection in the store.
--
-- paid_media_reconciliation_findings are application-scoped diagnostics
-- deduplicated per (binding, kind, key); they authorize nothing.

CREATE TABLE paid_media_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL,
  upstream_provider text NOT NULL CHECK (upstream_provider IN ('google', 'apple', 'microsoft')),
  provider_account_id text NOT NULL CHECK (provider_account_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  account_identity text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  reporting_timezone text NOT NULL CHECK (length(reporting_timezone) BETWEEN 1 AND 64),
  attribution_model text NOT NULL CHECK (length(attribution_model) BETWEEN 1 AND 120),
  attribution_window text NOT NULL CHECK (length(attribution_window) BETWEEN 1 AND 120),
  allowed_campaign_ids jsonb NOT NULL CHECK (jsonb_typeof(allowed_campaign_ids) = 'array'),
  monthly_spend_ceiling_micros bigint NOT NULL CHECK (monthly_spend_ceiling_micros > 0),
  ceiling_warning_percent integer NOT NULL CHECK (ceiling_warning_percent BETWEEN 1 AND 100),
  enabled boolean NOT NULL DEFAULT true,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT paid_media_bindings_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT paid_media_bindings_connection_fk
    FOREIGN KEY (application_id, connection_id)
    REFERENCES integration_connections(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT paid_media_bindings_account_unique
    UNIQUE (application_id, upstream_provider, provider_account_id),
  CONSTRAINT paid_media_bindings_identity_check
    CHECK (account_identity = 'adport://' || upstream_provider || '/accounts/' || provider_account_id)
);
CREATE UNIQUE INDEX paid_media_bindings_application_id_unique
  ON paid_media_bindings (application_id, id);

CREATE TABLE paid_media_report_revisions (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL,
  company_id uuid NOT NULL,
  binding_id uuid NOT NULL,
  report_date date NOT NULL,
  report_state text NOT NULL CHECK (report_state IN ('closed', 'partial')),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  raw_artifact_id uuid NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  reporting_timezone text NOT NULL CHECK (length(reporting_timezone) BETWEEN 1 AND 64),
  row_count integer NOT NULL CHECK (row_count >= 0),
  no_data boolean NOT NULL,
  -- NULL when the provider reported no spend value; never coerced to zero.
  spend_micros numeric(30, 0) CHECK (spend_micros >= 0),
  unbound_campaign_ids jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(unbound_campaign_ids) = 'array'),
  attribution_model text NOT NULL CHECK (length(attribution_model) BETWEEN 1 AND 120),
  attribution_window text NOT NULL CHECK (length(attribution_window) BETWEEN 1 AND 120),
  attribution_caveat text NOT NULL,
  adapter_revision text NOT NULL,
  collected_at timestamptz NOT NULL,
  CONSTRAINT paid_media_report_revisions_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT paid_media_report_revisions_binding_fk
    FOREIGN KEY (application_id, binding_id)
    REFERENCES paid_media_bindings(application_id, id) ON DELETE CASCADE,
  CONSTRAINT paid_media_report_revisions_artifact_fk
    FOREIGN KEY (application_id, raw_artifact_id)
    REFERENCES raw_artifacts(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT paid_media_report_revisions_content_unique
    UNIQUE (application_id, binding_id, report_date, report_state, content_sha256),
  CONSTRAINT paid_media_report_revisions_no_data_check
    CHECK (NOT no_data OR (row_count = 0 AND spend_micros IS NULL))
);
CREATE INDEX paid_media_report_revisions_projection_idx
  ON paid_media_report_revisions (application_id, binding_id, report_date, collected_at DESC);

CREATE TABLE paid_media_reconciliation_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL,
  company_id uuid NOT NULL,
  binding_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN (
    'unbound_campaign', 'account_identity_mismatch', 'unexpected_currency',
    'stale_reporting', 'incomplete_reporting', 'spend_ceiling_approaching',
    'spend_ceiling_exceeded'
  )),
  severity text NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
  dedupe_key text NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 200),
  details jsonb NOT NULL,
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  occurrence_count integer NOT NULL DEFAULT 1 CHECK (occurrence_count >= 1),
  last_run_id uuid,
  CONSTRAINT paid_media_findings_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT paid_media_findings_binding_fk
    FOREIGN KEY (application_id, binding_id)
    REFERENCES paid_media_bindings(application_id, id) ON DELETE CASCADE,
  CONSTRAINT paid_media_findings_dedupe_unique
    UNIQUE (application_id, binding_id, kind, dedupe_key)
);
CREATE INDEX paid_media_findings_recent_idx
  ON paid_media_reconciliation_findings (application_id, last_seen_at DESC);
