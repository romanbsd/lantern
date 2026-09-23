-- M13-S01a: versioned, application-scoped capability-autonomy policy.
--
-- capability_autonomy_commands is the idempotency ledger for every policy
-- mutation: one row per (application, caller request id) holding the
-- canonical request digest and the original result, so an identical retry
-- replays and a reused id with different content is refused.
--
-- capability_autonomy_policy_revisions holds one immutable policy body per
-- revision for an exact (application, capability, action type) tuple. Only
-- lifecycle columns (draft -> active -> retired, supersession, actor and
-- reason) change after insert; the trigger below refuses anything else. A
-- partial unique index allows at most one active revision per tuple.
--
-- capability_autonomy_kill_controls records the current per-capability kill
-- switch. There is deliberately no unscoped global row: the platform
-- emergency stop is an evaluator input owned by the broader control plane.
-- Nothing here reserves funds, creates approvals, or dispatches actions.

CREATE TABLE capability_autonomy_commands (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  command text NOT NULL CHECK (
    command IN ('create_draft', 'activate', 'retire', 'set_kill')
  ),
  actor_kind text NOT NULL CHECK (actor_kind IN ('human', 'agent', 'service')),
  actor_id text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 200),
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (application_id, request_id)
);

CREATE TABLE capability_autonomy_policy_revisions (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  capability text NOT NULL
    CHECK (capability ~ '^[a-z][a-z0-9]*([._-][a-z0-9]+)*$' AND length(capability) <= 200),
  action_type text NOT NULL
    CHECK (action_type ~ '^[a-z][a-z0-9]*([._-][a-z0-9]+)*$' AND length(action_type) <= 200),
  version integer NOT NULL CHECK (version >= 1),
  status text NOT NULL CHECK (status IN ('draft', 'active', 'retired')),
  autonomy_level text NOT NULL CHECK (
    autonomy_level IN ('observe', 'propose', 'draft', 'low_risk_execute', 'bounded_spend')
  ),
  max_risk_class integer NOT NULL CHECK (max_risk_class BETWEEN 0 AND 4),
  reversible_only boolean NOT NULL,
  max_spend_per_action_micros bigint NOT NULL CHECK (max_spend_per_action_micros >= 0),
  effective_from timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  -- Full validated body; the columns above mirror it for constraints/queries.
  policy jsonb NOT NULL,
  policy_sha256 text NOT NULL CHECK (policy_sha256 ~ '^[a-f0-9]{64}$'),
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  supersedes_revision_id uuid,
  created_by_kind text NOT NULL CHECK (created_by_kind IN ('human', 'agent', 'service')),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  creation_reason text NOT NULL CHECK (length(creation_reason) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL,
  activated_by_kind text CHECK (activated_by_kind IN ('human', 'agent', 'service')),
  activated_by text CHECK (length(activated_by) BETWEEN 1 AND 200),
  activation_reason text CHECK (length(activation_reason) BETWEEN 1 AND 1000),
  activated_at timestamptz,
  retired_by_kind text CHECK (retired_by_kind IN ('human', 'agent', 'service')),
  retired_by text CHECK (length(retired_by) BETWEEN 1 AND 200),
  retirement_reason text CHECK (length(retirement_reason) BETWEEN 1 AND 1000),
  retired_at timestamptz,

  PRIMARY KEY (application_id, id),
  CONSTRAINT capability_autonomy_revisions_version_unique
    UNIQUE (application_id, capability, action_type, version),
  CONSTRAINT capability_autonomy_revisions_request_unique
    UNIQUE (application_id, request_id),
  -- Deferred so the revision can precede its command row in one transaction;
  -- NO ACTION (unlike RESTRICT) is deferred too, so application deletion
  -- cascades regardless of order.
  CONSTRAINT capability_autonomy_revisions_request_fk
    FOREIGN KEY (application_id, request_id)
    REFERENCES capability_autonomy_commands(application_id, request_id)
    ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT capability_autonomy_revisions_supersedes_fk
    FOREIGN KEY (application_id, supersedes_revision_id)
    REFERENCES capability_autonomy_policy_revisions(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT capability_autonomy_revisions_no_self_supersession
    CHECK (supersedes_revision_id IS NULL OR supersedes_revision_id <> id),
  CONSTRAINT capability_autonomy_revisions_effective_range
    CHECK (expires_at > effective_from),
  CONSTRAINT capability_autonomy_revisions_activation_shape CHECK (
    (activated_at IS NULL) = (activated_by IS NULL)
    AND (activated_at IS NULL) = (activated_by_kind IS NULL)
    AND (activated_at IS NULL) = (activation_reason IS NULL)
    AND (status <> 'active' OR activated_at IS NOT NULL)
    AND (status <> 'draft' OR activated_at IS NULL)
  ),
  CONSTRAINT capability_autonomy_revisions_retirement_shape CHECK (
    (retired_at IS NULL) = (retired_by IS NULL)
    AND (retired_at IS NULL) = (retired_by_kind IS NULL)
    AND (retired_at IS NULL) = (retirement_reason IS NULL)
    AND ((status = 'retired') = (retired_at IS NOT NULL))
  ),
  -- Mirrors the contract so a writer bypassing the service cannot store an
  -- irreversible executing level or spend outside bounded_spend.
  CONSTRAINT capability_autonomy_revisions_level_authority CHECK (
    -- Listing non-executing levels makes any new level reversible-only.
    (autonomy_level IN ('observe', 'propose', 'draft') OR reversible_only)
    AND ((autonomy_level = 'bounded_spend') = (max_spend_per_action_micros > 0))
  ),
  CONSTRAINT capability_autonomy_revisions_document_identity CHECK (
    policy->>'capability' IS NOT DISTINCT FROM capability
    AND policy->>'actionType' IS NOT DISTINCT FROM action_type
    AND policy->>'autonomyLevel' IS NOT DISTINCT FROM autonomy_level
    AND (policy->>'maxRiskClass')::integer IS NOT DISTINCT FROM max_risk_class
    AND (policy->>'reversibleOnly')::boolean IS NOT DISTINCT FROM reversible_only
    AND (policy->>'maxSpendPerActionMicros')::bigint IS NOT DISTINCT FROM max_spend_per_action_micros
    AND (policy->>'effectiveFrom')::timestamptz IS NOT DISTINCT FROM effective_from
    AND (policy->>'expiresAt')::timestamptz IS NOT DISTINCT FROM expires_at
  )
);

CREATE UNIQUE INDEX capability_autonomy_revisions_one_active
  ON capability_autonomy_policy_revisions(application_id, capability, action_type)
  WHERE status = 'active';

-- History reads use the version_unique index backwards.

CREATE OR REPLACE FUNCTION capability_autonomy_revisions_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.application_id IS DISTINCT FROM OLD.application_id
    OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.capability IS DISTINCT FROM OLD.capability
    OR NEW.action_type IS DISTINCT FROM OLD.action_type
    OR NEW.version IS DISTINCT FROM OLD.version
    OR NEW.policy IS DISTINCT FROM OLD.policy
    OR NEW.policy_sha256 IS DISTINCT FROM OLD.policy_sha256
    OR NEW.request_id IS DISTINCT FROM OLD.request_id
    OR NEW.request_sha256 IS DISTINCT FROM OLD.request_sha256
    OR NEW.created_by_kind IS DISTINCT FROM OLD.created_by_kind
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR NEW.creation_reason IS DISTINCT FROM OLD.creation_reason
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR (OLD.status = 'retired')
    OR (OLD.status = 'active' AND NEW.status <> 'retired')
    -- Activation metadata is written only on the transition into active.
    OR (NEW.status <> 'active'
        AND (NEW.activated_at, NEW.activated_by, NEW.activated_by_kind,
             NEW.activation_reason)
            IS DISTINCT FROM (OLD.activated_at, OLD.activated_by,
                              OLD.activated_by_kind, OLD.activation_reason))
    -- Supersession is recorded only by the draft -> active transition.
    OR (NOT (OLD.status = 'draft' AND NEW.status = 'active')
        AND NEW.supersedes_revision_id IS DISTINCT FROM OLD.supersedes_revision_id)
  THEN
    RAISE EXCEPTION 'capability autonomy policy revisions are immutable'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER capability_autonomy_revisions_immutable
  BEFORE UPDATE ON capability_autonomy_policy_revisions
  FOR EACH ROW EXECUTE FUNCTION capability_autonomy_revisions_immutable();

-- Revisions are history and a kill row is the only record of a kill; only
-- the application's own deletion may drop them. Deleting a kill row directly
-- would silently re-enable the capability without a human or an audit.
-- This relies on PostgreSQL deleting the parent applications row before its
-- ON DELETE CASCADE reaches revisions, so the parent is invisible here; the
-- store integration test "refuses direct revision deletes but cascades
-- application deletion" pins that ordering.
CREATE OR REPLACE FUNCTION capability_autonomy_no_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM applications WHERE id = OLD.application_id) THEN
    RAISE EXCEPTION '%', TG_ARGV[0]
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER capability_autonomy_revisions_no_delete
  BEFORE DELETE ON capability_autonomy_policy_revisions
  FOR EACH ROW EXECUTE FUNCTION capability_autonomy_no_delete(
    'capability autonomy policy revisions are immutable'
  );

CREATE TABLE capability_autonomy_kill_controls (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  capability text NOT NULL
    CHECK (capability ~ '^[a-z][a-z0-9]*([._-][a-z0-9]+)*$' AND length(capability) <= 200),
  killed boolean NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
  actor_kind text NOT NULL CHECK (actor_kind IN ('human', 'agent', 'service')),
  actor_id text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 200),
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (application_id, capability),
  CONSTRAINT capability_autonomy_kill_controls_request_fk
    FOREIGN KEY (application_id, request_id)
    REFERENCES capability_autonomy_commands(application_id, request_id)
    ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED
);

CREATE TRIGGER capability_autonomy_kill_controls_no_delete
  BEFORE DELETE ON capability_autonomy_kill_controls
  FOR EACH ROW EXECUTE FUNCTION capability_autonomy_no_delete(
    'capability kill controls cannot be deleted; re-enable through the service'
  );

-- Mirrors the store rule so no writer can lift a kill without a human.
CREATE OR REPLACE FUNCTION capability_autonomy_kill_reenable_human() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.killed AND NOT NEW.killed AND NEW.actor_kind <> 'human' THEN
    RAISE EXCEPTION 'only a human may re-enable a killed capability'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER capability_autonomy_kill_reenable_human
  BEFORE UPDATE ON capability_autonomy_kill_controls
  FOR EACH ROW EXECUTE FUNCTION capability_autonomy_kill_reenable_human();

-- The command ledger is append-only: rewriting a digest or result would let
-- a retry replay something the original request never produced.
CREATE OR REPLACE FUNCTION capability_autonomy_commands_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'capability autonomy commands are append-only'
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

CREATE TRIGGER capability_autonomy_commands_append_only
  BEFORE UPDATE ON capability_autonomy_commands
  FOR EACH ROW EXECUTE FUNCTION capability_autonomy_commands_append_only();

CREATE TRIGGER capability_autonomy_commands_no_delete
  BEFORE DELETE ON capability_autonomy_commands
  FOR EACH ROW EXECUTE FUNCTION capability_autonomy_no_delete(
    'capability autonomy commands are append-only'
  );
