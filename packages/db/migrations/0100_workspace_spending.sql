CREATE TABLE workspace_spending_controls (
  company_id uuid PRIMARY KEY REFERENCES companies(id) ON DELETE RESTRICT,
  monthly_limit_micros bigint NOT NULL CHECK (monthly_limit_micros >= 0),
  revision uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO workspace_spending_controls (company_id, monthly_limit_micros, revision)
SELECT company_id, 0, gen_random_uuid()
FROM account_workspaces;

CREATE TABLE workspace_spending_attributions (
  company_id uuid NOT NULL,
  application_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  period text NOT NULL CHECK (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, reservation_id),
  CONSTRAINT workspace_spending_attributions_company_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications (company_id, id) ON DELETE RESTRICT,
  CONSTRAINT workspace_spending_attributions_reservation_fk
    FOREIGN KEY (application_id, reservation_id)
    REFERENCES budget_reservations (application_id, id) ON DELETE RESTRICT
);

CREATE INDEX workspace_spending_attributions_company_period_idx
  ON workspace_spending_attributions (company_id, period);

INSERT INTO workspace_spending_attributions
  (company_id, application_id, reservation_id, period, created_at)
SELECT a.company_id, r.application_id, r.id,
       to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM'), r.created_at
FROM budget_reservations r
JOIN applications a ON a.id = r.application_id;

CREATE FUNCTION reject_workspace_spending_attribution_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Workspace spending attributions are immutable';
END;
$$;

CREATE TRIGGER workspace_spending_attributions_immutable
  BEFORE UPDATE OR DELETE ON workspace_spending_attributions
  FOR EACH ROW EXECUTE FUNCTION reject_workspace_spending_attribution_mutation();
CREATE TRIGGER workspace_spending_attributions_no_truncate
  BEFORE TRUNCATE ON workspace_spending_attributions
  FOR EACH STATEMENT EXECUTE FUNCTION reject_workspace_spending_attribution_mutation();

ALTER TABLE eve_run_bindings ADD COLUMN budget_admission jsonb;

-- Preserve immutable historical admissions, but every new admission must carry
-- the workspace guard and successful admissions must pass it.
ALTER TABLE billed_tool_admissions DROP CONSTRAINT billed_tool_admissions_check2;
ALTER TABLE billed_tool_admissions ADD CONSTRAINT billed_tool_admissions_workspace_guards
  CHECK (NOT admitted OR (reservation_id IS NOT NULL AND policy_revision_id IS NOT NULL AND
    (guards = '{"supportedTool":true,"applicationActive":true,"runActive":true,"connectionAuthorized":true,"reservationHeld":true}'::jsonb
     OR guards = '{"supportedTool":true,"applicationActive":true,"runActive":true,"connectionAuthorized":true,"reservationHeld":true,"workspaceSpendingAllowed":true}'::jsonb)));
CREATE FUNCTION require_workspace_billed_tool_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT (NEW.guards ? 'workspaceSpendingAllowed') OR
     jsonb_typeof(NEW.guards->'workspaceSpendingAllowed') <> 'boolean' THEN
    RAISE EXCEPTION 'New billed-tool admission requires workspace spending guard' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER billed_tool_admission_workspace_guard BEFORE INSERT ON billed_tool_admissions
  FOR EACH ROW EXECUTE FUNCTION require_workspace_billed_tool_guard();
