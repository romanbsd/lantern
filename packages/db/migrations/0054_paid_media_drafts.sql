-- M12-S02a: Lantern-local paid-media drafts and deterministic spend
-- simulation. Nothing here is a provider draft, a budget reservation, or an
-- ExternalAction; activation (M12-S03) must re-validate and reserve.
--
-- paid_media_drafts is the logical draft identity, pinned to one binding and
-- one campaign. paid_media_draft_revisions is the append-only revision chain
-- (revision N+1 supersedes N). Each revision owns exactly one immutable
-- eligible simulation snapshot, including the non-reserving budget quote it
-- was evaluated against. Withdrawal is an additive terminal event. Rejected
-- simulations are never persisted, so nothing rejected can become current.
-- No row is ever updated or deleted.

CREATE TABLE paid_media_drafts (
  application_id uuid NOT NULL,
  id uuid NOT NULL,
  company_id uuid NOT NULL,
  binding_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT paid_media_drafts_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT paid_media_drafts_binding_fk
    FOREIGN KEY (application_id, binding_id)
    REFERENCES paid_media_bindings(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT paid_media_drafts_campaign_fk
    FOREIGN KEY (application_id, campaign_id)
    REFERENCES campaigns(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT paid_media_drafts_references_unique
    UNIQUE (application_id, id, binding_id, campaign_id)
);

-- Lets revisions prove their copied authority matches the binding row.
CREATE UNIQUE INDEX paid_media_bindings_authority_unique
  ON paid_media_bindings (
    application_id, id, upstream_provider, account_identity, currency,
    reporting_timezone
  );

CREATE TABLE paid_media_draft_revisions (
  application_id uuid NOT NULL,
  id uuid NOT NULL,
  company_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  supersedes_revision_id uuid,
  binding_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  experiment_id uuid,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  -- Authority copied from the binding at evaluation time, never from input.
  upstream_provider text NOT NULL CHECK (upstream_provider IN ('google', 'apple', 'microsoft')),
  account_identity text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  reporting_timezone text NOT NULL CHECK (length(reporting_timezone) BETWEEN 1 AND 64),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  daily_budget_micros bigint NOT NULL CHECK (daily_budget_micros >= 0),
  lifetime_budget_micros bigint CHECK (lifetime_budget_micros > 0),
  max_authorized_spend_micros bigint NOT NULL CHECK (max_authorized_spend_micros >= 0),
  spend_semantics_revision text NOT NULL CHECK (length(spend_semantics_revision) BETWEEN 1 AND 80),
  -- Aggregate, schema-validated spec (no recipient identities or membership).
  spec jsonb NOT NULL CHECK (jsonb_typeof(spec) = 'object'),
  simulation_sha256 text NOT NULL CHECK (simulation_sha256 ~ '^[a-f0-9]{64}$'),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT paid_media_draft_revisions_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT paid_media_draft_revisions_draft_fk
    FOREIGN KEY (application_id, draft_id, binding_id, campaign_id)
    REFERENCES paid_media_drafts(application_id, id, binding_id, campaign_id) ON DELETE RESTRICT,
  CONSTRAINT paid_media_draft_revisions_authority_fk
    FOREIGN KEY (
      application_id, binding_id, upstream_provider, account_identity,
      currency, reporting_timezone
    )
    REFERENCES paid_media_bindings (
      application_id, id, upstream_provider, account_identity, currency,
      reporting_timezone
    ) ON DELETE RESTRICT,
  CONSTRAINT paid_media_draft_revisions_spec_currency_check
    CHECK (spec->>'currency' IS NOT DISTINCT FROM currency),
  CONSTRAINT paid_media_draft_revisions_experiment_fk
    FOREIGN KEY (application_id, campaign_id, experiment_id)
    REFERENCES campaign_experiments(application_id, campaign_id, experiment_id) ON DELETE RESTRICT,
  CONSTRAINT paid_media_draft_revisions_number_unique
    UNIQUE (application_id, draft_id, revision),
  CONSTRAINT paid_media_draft_revisions_request_unique
    UNIQUE (application_id, request_id),
  CONSTRAINT paid_media_draft_revisions_draft_member_unique
    UNIQUE (application_id, draft_id, id),
  CONSTRAINT paid_media_draft_revisions_simulation_unique
    UNIQUE (application_id, id, simulation_sha256),
  CONSTRAINT paid_media_draft_revisions_supersedes_fk
    FOREIGN KEY (application_id, draft_id, supersedes_revision_id)
    REFERENCES paid_media_draft_revisions(application_id, draft_id, id) ON DELETE RESTRICT,
  CONSTRAINT paid_media_draft_revisions_supersession_check CHECK (
    supersedes_revision_id IS DISTINCT FROM id
    AND ((revision = 1) = (supersedes_revision_id IS NULL))
  ),
  CONSTRAINT paid_media_draft_revisions_schedule_check CHECK (ends_at > starts_at),
  CONSTRAINT paid_media_draft_revisions_identity_check
    CHECK (account_identity ~ ('^adport://' || upstream_provider || '/accounts/[A-Za-z0-9_-]{1,64}$'))
);
-- One successor per revision: a superseded revision cannot fork.
CREATE UNIQUE INDEX paid_media_draft_revisions_successor_unique
  ON paid_media_draft_revisions (application_id, supersedes_revision_id)
  WHERE supersedes_revision_id IS NOT NULL;

CREATE TABLE paid_media_draft_revision_creatives (
  application_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  asset_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (application_id, revision_id, asset_id),
  CONSTRAINT paid_media_draft_revision_creatives_revision_fk
    FOREIGN KEY (application_id, revision_id)
    REFERENCES paid_media_draft_revisions(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT paid_media_draft_revision_creatives_asset_fk
    FOREIGN KEY (application_id, asset_id)
    REFERENCES assets(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT paid_media_draft_revision_creatives_position_unique
    UNIQUE (application_id, revision_id, position)
);

CREATE TABLE paid_media_draft_revision_metrics (
  application_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  series_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('primary', 'guardrail')),
  PRIMARY KEY (application_id, revision_id, series_id),
  CONSTRAINT paid_media_draft_revision_metrics_revision_fk
    FOREIGN KEY (application_id, revision_id)
    REFERENCES paid_media_draft_revisions(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT paid_media_draft_revision_metrics_series_fk
    FOREIGN KEY (application_id, series_id)
    REFERENCES metric_series(application_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX paid_media_draft_revision_metrics_primary_unique
  ON paid_media_draft_revision_metrics (application_id, revision_id)
  WHERE role = 'primary';

CREATE TABLE paid_media_draft_simulations (
  application_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  simulation_sha256 text NOT NULL CHECK (simulation_sha256 ~ '^[a-f0-9]{64}$'),
  simulator_revision text NOT NULL CHECK (length(simulator_revision) BETWEEN 1 AND 80),
  policy_revision text NOT NULL CHECK (length(policy_revision) BETWEEN 1 AND 80),
  decision text NOT NULL CHECK (decision = 'eligible'),
  delivering boolean NOT NULL,
  scheduled_days integer NOT NULL CHECK (scheduled_days BETWEEN 1 AND 366),
  effective_worst_case_spend_micros bigint NOT NULL CHECK (effective_worst_case_spend_micros >= 0),
  projected_binding_month_spend_micros bigint NOT NULL CHECK (projected_binding_month_spend_micros >= 0),
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  -- Non-reserving budget quote inputs; activation must reserve for real.
  budget_quote jsonb NOT NULL CHECK (jsonb_typeof(budget_quote) = 'object'),
  budget_observed_at timestamptz NOT NULL,
  budget_expires_at timestamptz NOT NULL,
  evaluated_at timestamptz NOT NULL,
  PRIMARY KEY (application_id, revision_id),
  CONSTRAINT paid_media_draft_simulations_revision_fk
    FOREIGN KEY (application_id, revision_id, simulation_sha256)
    REFERENCES paid_media_draft_revisions(application_id, id, simulation_sha256) ON DELETE RESTRICT,
  CONSTRAINT paid_media_draft_simulations_delivering_check
    CHECK (delivering = (effective_worst_case_spend_micros > 0)),
  CONSTRAINT paid_media_draft_simulations_quote_check
    CHECK (budget_expires_at > budget_observed_at AND budget_expires_at > evaluated_at)
);

CREATE TABLE paid_media_draft_events (
  application_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  draft_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind = 'withdrawn'),
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT paid_media_draft_events_revision_fk
    FOREIGN KEY (application_id, draft_id, revision_id)
    REFERENCES paid_media_draft_revisions(application_id, draft_id, id) ON DELETE RESTRICT,
  CONSTRAINT paid_media_draft_events_request_unique UNIQUE (application_id, request_id),
  -- Withdrawal is terminal.
  CONSTRAINT paid_media_draft_events_withdrawn_unique UNIQUE (application_id, draft_id, kind)
);
CREATE INDEX paid_media_draft_events_revision_idx
  ON paid_media_draft_events (application_id, revision_id);

CREATE FUNCTION reject_paid_media_draft_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER paid_media_drafts_immutable
BEFORE UPDATE OR DELETE ON paid_media_drafts
FOR EACH ROW EXECUTE FUNCTION reject_paid_media_draft_mutation();
CREATE TRIGGER paid_media_draft_revisions_immutable
BEFORE UPDATE OR DELETE ON paid_media_draft_revisions
FOR EACH ROW EXECUTE FUNCTION reject_paid_media_draft_mutation();
CREATE TRIGGER paid_media_draft_revision_creatives_immutable
BEFORE UPDATE OR DELETE ON paid_media_draft_revision_creatives
FOR EACH ROW EXECUTE FUNCTION reject_paid_media_draft_mutation();
CREATE TRIGGER paid_media_draft_revision_metrics_immutable
BEFORE UPDATE OR DELETE ON paid_media_draft_revision_metrics
FOR EACH ROW EXECUTE FUNCTION reject_paid_media_draft_mutation();
CREATE TRIGGER paid_media_draft_simulations_immutable
BEFORE UPDATE OR DELETE ON paid_media_draft_simulations
FOR EACH ROW EXECUTE FUNCTION reject_paid_media_draft_mutation();
CREATE TRIGGER paid_media_draft_events_immutable
BEFORE UPDATE OR DELETE ON paid_media_draft_events
FOR EACH ROW EXECUTE FUNCTION reject_paid_media_draft_mutation();

-- A withdrawn draft never gains revisions, and withdrawal only targets the
-- current (unsuperseded) revision. Callers also serialize per draft.
CREATE FUNCTION enforce_paid_media_draft_chain() RETURNS trigger AS $$
BEGIN
  IF TG_TABLE_NAME = 'paid_media_draft_revisions' THEN
    IF EXISTS (
      SELECT 1 FROM paid_media_draft_events
       WHERE application_id = NEW.application_id AND draft_id = NEW.draft_id
    ) THEN
      RAISE EXCEPTION 'paid-media draft % is withdrawn', NEW.draft_id;
    END IF;
  ELSIF EXISTS (
    SELECT 1 FROM paid_media_draft_revisions
     WHERE application_id = NEW.application_id
       AND supersedes_revision_id = NEW.revision_id
  ) THEN
    RAISE EXCEPTION 'paid-media draft revision % is superseded', NEW.revision_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER paid_media_draft_revisions_chain
BEFORE INSERT ON paid_media_draft_revisions
FOR EACH ROW EXECUTE FUNCTION enforce_paid_media_draft_chain();
CREATE TRIGGER paid_media_draft_events_chain
BEFORE INSERT ON paid_media_draft_events
FOR EACH ROW EXECUTE FUNCTION enforce_paid_media_draft_chain();
