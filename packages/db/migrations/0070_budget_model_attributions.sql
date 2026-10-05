-- Classify only new, writer-owned Eve model reservations. Never backfill guesses.
CREATE TABLE budget_model_attributions (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  reservation_id uuid NOT NULL,
  executor text NOT NULL CHECK (executor = 'eve'),
  model text NOT NULL CHECK (length(model) BETWEEN 1 AND 196),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, reservation_id),
  FOREIGN KEY (application_id, reservation_id)
    REFERENCES budget_reservations(application_id, id) ON DELETE CASCADE
);

CREATE FUNCTION validate_budget_model_attribution() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM applications WHERE id = OLD.application_id) THEN
      RETURN OLD;
    END IF;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Model cost attribution is immutable' USING ERRCODE = '23514';
  END IF;
  PERFORM 1 FROM budget_reservations
    WHERE application_id = NEW.application_id AND id = NEW.reservation_id FOR UPDATE;
  IF NOT EXISTS (
    SELECT 1 FROM budget_reservations r
    JOIN agent_runs run ON run.application_id = r.application_id AND run.id = r.agent_run_id
    WHERE r.application_id = NEW.application_id AND r.id = NEW.reservation_id
      AND r.xmin = pg_current_xact_id()::xid
      AND r.created_at = transaction_timestamp()
      AND r.status = 'reserved' AND r.agent_id = 'eve-agent-host'
      AND r.tool_id = 'eve:' || NEW.model
  ) OR EXISTS (
    SELECT 1 FROM budget_call_attributions
    WHERE application_id = NEW.application_id AND reservation_id = NEW.reservation_id
  ) THEN
    RAISE EXCEPTION 'Model cost attribution requires a new matching scoped model reservation'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER budget_model_attribution_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON budget_model_attributions
  FOR EACH ROW EXECUTE FUNCTION validate_budget_model_attribution();
CREATE TRIGGER budget_model_attribution_no_truncate
  BEFORE TRUNCATE ON budget_model_attributions
  FOR EACH STATEMENT EXECUTE FUNCTION validate_budget_model_attribution();

CREATE FUNCTION protect_model_budget_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM budget_model_attributions
    WHERE application_id = OLD.application_id AND reservation_id = OLD.id)
    AND (to_jsonb(NEW) - ARRAY['status', 'actual_cost_micros', 'settled_at'])
      IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'actual_cost_micros', 'settled_at']) THEN
    RAISE EXCEPTION 'Model reservation identity is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER model_budget_identity_immutable BEFORE UPDATE ON budget_reservations
  FOR EACH ROW EXECUTE FUNCTION protect_model_budget_identity();

CREATE FUNCTION refuse_model_budget_as_billed_tool() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE reservation uuid;
BEGIN
  IF TG_TABLE_NAME = 'budget_call_attributions' THEN
    reservation := NEW.reservation_id;
  ELSE
    reservation := NEW.budget_reservation_id;
  END IF;
  IF reservation IS NULL THEN RETURN NEW; END IF;
  PERFORM 1 FROM budget_reservations
    WHERE application_id = NEW.application_id AND id = reservation FOR UPDATE;
  IF EXISTS (SELECT 1 FROM budget_model_attributions
    WHERE application_id = NEW.application_id AND reservation_id = reservation) THEN
    RAISE EXCEPTION 'Model reservation cannot finance a billed-tool call' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER budget_call_model_exclusion BEFORE INSERT ON budget_call_attributions
  FOR EACH ROW EXECUTE FUNCTION refuse_model_budget_as_billed_tool();
CREATE TRIGGER billed_call_model_exclusion BEFORE INSERT OR UPDATE OF budget_reservation_id ON billed_tool_calls
  FOR EACH ROW EXECUTE FUNCTION refuse_model_budget_as_billed_tool();
