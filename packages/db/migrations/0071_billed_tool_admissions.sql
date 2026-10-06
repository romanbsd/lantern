CREATE TABLE billed_tool_admissions (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  billed_tool_call_id uuid NOT NULL,
  reservation_id uuid,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  capability text NOT NULL,
  policy_revision_id uuid,
  proposal jsonb NOT NULL,
  evaluation jsonb NOT NULL,
  guards jsonb NOT NULL,
  admitted boolean NOT NULL,
  evaluated_at timestamptz NOT NULL,
  PRIMARY KEY (application_id, id),
  FOREIGN KEY (application_id, billed_tool_call_id) REFERENCES billed_tool_calls(application_id, id) ON DELETE CASCADE,
  FOREIGN KEY (application_id, reservation_id) REFERENCES budget_reservations(application_id, id) ON DELETE CASCADE,
  FOREIGN KEY (application_id, policy_revision_id) REFERENCES capability_autonomy_policy_revisions(application_id, id),
  CHECK (evaluation->>'disposition' IS NOT NULL AND admitted = (evaluation->>'disposition' = 'authorize_without_approval')),
  CHECK ((evaluation->>'policyRevisionId')::uuid IS NOT DISTINCT FROM policy_revision_id),
  CHECK (NOT admitted OR (reservation_id IS NOT NULL AND policy_revision_id IS NOT NULL AND guards = '{"supportedTool":true,"applicationActive":true,"runActive":true,"connectionAuthorized":true,"reservationHeld":true}'::jsonb))
);
CREATE INDEX billed_tool_admissions_call_idx ON billed_tool_admissions(application_id, billed_tool_call_id, evaluated_at);

CREATE FUNCTION validate_billed_tool_admission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM applications WHERE id = OLD.application_id) THEN RETURN OLD; END IF;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Billed-tool admissions are immutable' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM billed_tool_calls c
    WHERE c.application_id = NEW.application_id AND c.id = NEW.billed_tool_call_id
      AND c.state = 'authorized' AND c.request_sha256 = NEW.request_sha256
      AND c.budget_reservation_id IS NOT DISTINCT FROM NEW.reservation_id) THEN
    RAISE EXCEPTION 'Admission does not match an authorized canonical call' USING ERRCODE = '23514';
  END IF;
  IF NEW.policy_revision_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM capability_autonomy_policy_revisions p
    WHERE p.application_id = NEW.application_id AND p.id = NEW.policy_revision_id
      AND p.capability = NEW.capability AND p.action_type = 'billed_tool_call'
      AND p.policy_sha256 = NEW.evaluation->>'policySha256'
  ) THEN
    RAISE EXCEPTION 'Admission policy identity is invalid' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER billed_tool_admission_immutable BEFORE INSERT OR UPDATE OR DELETE ON billed_tool_admissions
  FOR EACH ROW EXECUTE FUNCTION validate_billed_tool_admission();
CREATE TRIGGER billed_tool_admission_no_truncate BEFORE TRUNCATE ON billed_tool_admissions
  FOR EACH STATEMENT EXECUTE FUNCTION validate_billed_tool_admission();

CREATE FUNCTION require_billed_tool_admission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state = 'executing' AND OLD.state IS DISTINCT FROM NEW.state AND NOT EXISTS (
    SELECT 1 FROM billed_tool_admissions a
    WHERE a.application_id = NEW.application_id AND a.billed_tool_call_id = NEW.id
      AND a.reservation_id = NEW.budget_reservation_id AND a.request_sha256 = NEW.request_sha256
      AND a.admitted AND a.xmin = pg_current_xact_id()::xid
  ) THEN
    RAISE EXCEPTION 'Executing requires a fresh atomic billed-tool admission' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER billed_tool_execution_admission BEFORE UPDATE OF state ON billed_tool_calls
  FOR EACH ROW EXECUTE FUNCTION require_billed_tool_admission();
