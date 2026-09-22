-- M15-S01a: application-scoped, read-only repository and CI evidence.
-- repository_bindings pins an application to one immutable GitHub
-- repository id (never owner/name alone, which changes on rename/transfer)
-- via a specific integration connection (credential/installation), plus the
-- base branches and CI workflows this application is authorized to observe.
--
-- repository_ci_items is a current-state projection generalized across
-- issues, pull requests, reviews, and check runs (see item_type), mirroring
-- social_listening_mentions' additive-correction upsert: history is
-- immutable in evidence_records forever; only this projection row moves,
-- ordered by the source's own updated timestamp so a replayed/out-of-order
-- page can never regress a newer known state. A check run's identity for
-- this purpose is (repository, head sha, workflow, check name) — not the
-- provider's check_run id, which every rerun mints fresh — so a rerun
-- naturally lands as an update of the same row while every individual
-- run/rerun still lands in evidence_records, immutable and unerased.
-- Commits have no mutable state of their own and are recorded as plain
-- evidence (deduplicated by evidence_records' own (application_id, id)
-- idempotency), with no current-state row.

CREATE TABLE repository_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  provider text NOT NULL,
  connection_id uuid NOT NULL,
  repository_id text NOT NULL CHECK (length(repository_id) > 0),
  owner text NOT NULL CHECK (length(owner) > 0),
  name text NOT NULL CHECK (length(name) > 0),
  allowed_base_branches jsonb NOT NULL,
  allowed_workflows jsonb NOT NULL DEFAULT '[]'::jsonb,
  issue_project text,
  capabilities jsonb NOT NULL DEFAULT '[]'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT repository_bindings_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT repository_bindings_connection_fk
    FOREIGN KEY (application_id, connection_id)
    REFERENCES integration_connections(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT repository_bindings_repository_unique
    UNIQUE (application_id, provider, repository_id)
);
CREATE UNIQUE INDEX repository_bindings_application_id_unique
  ON repository_bindings (application_id, id);

CREATE TABLE repository_ci_items (
  application_id uuid NOT NULL,
  company_id uuid NOT NULL,
  repository_binding_id uuid NOT NULL,
  item_type text NOT NULL CHECK (item_type IN ('issue', 'pull_request', 'review', 'check_run')),
  external_key text NOT NULL CHECK (length(external_key) > 0),
  current_evidence_id uuid NOT NULL,
  state text NOT NULL,
  source_updated_at timestamptz NOT NULL,
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  PRIMARY KEY (application_id, repository_binding_id, item_type, external_key),
  CONSTRAINT repository_ci_items_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT repository_ci_items_binding_fk
    FOREIGN KEY (application_id, repository_binding_id)
    REFERENCES repository_bindings(application_id, id) ON DELETE CASCADE,
  CONSTRAINT repository_ci_items_evidence_fk
    FOREIGN KEY (application_id, current_evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT
);
CREATE INDEX repository_ci_items_current_idx
  ON repository_ci_items (application_id, repository_binding_id, item_type, source_updated_at DESC);
