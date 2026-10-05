-- Canonical cost identity is separate from mutable settlement state.
-- Historical reservations remain explicitly unattributed: never guess scope.
CREATE TABLE budget_call_attributions (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  reservation_id uuid NOT NULL,
  billed_tool_call_id uuid NOT NULL,
  capability text NOT NULL,
  action_type text NOT NULL CHECK (action_type = 'billed_tool_call'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, reservation_id),
  CONSTRAINT budget_call_attributions_call_unique UNIQUE (application_id, billed_tool_call_id),
  FOREIGN KEY (application_id, reservation_id)
    REFERENCES budget_reservations(application_id, id) ON DELETE CASCADE,
  FOREIGN KEY (application_id, billed_tool_call_id)
    REFERENCES billed_tool_calls(application_id, id) ON DELETE CASCADE,
  CHECK (length(capability) BETWEEN 1 AND 200
    AND capability ~ '^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$')
);
CREATE INDEX budget_call_attributions_tuple_idx
  ON budget_call_attributions(application_id, capability, action_type);

CREATE FUNCTION validate_budget_call_attribution() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- Permit only the canonical application's parent cascade, not row deletion.
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM applications WHERE id = OLD.application_id) THEN
      RETURN OLD;
    END IF;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Budget call attribution is immutable' USING ERRCODE = '23514';
  END IF;
  -- Lock the call to serialize attribution with attachment and dispatch.
  PERFORM 1 FROM billed_tool_calls
    WHERE application_id = NEW.application_id AND id = NEW.billed_tool_call_id
    FOR UPDATE;
  IF NOT EXISTS (
    SELECT 1 FROM billed_tool_calls c
    JOIN budget_reservations r ON r.application_id = c.application_id
    WHERE c.application_id = NEW.application_id AND c.id = NEW.billed_tool_call_id
      AND r.id = NEW.reservation_id
      AND c.run_id = r.agent_run_id AND c.tool_id = r.tool_id
      AND c.estimated_cost_micros = r.estimated_cost_micros
      AND c.state = 'preparing' AND r.status = 'reserved'
      AND c.budget_reservation_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Budget attribution does not match its prepared call and reservation'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER budget_call_attribution_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON budget_call_attributions
  FOR EACH ROW EXECUTE FUNCTION validate_budget_call_attribution();
CREATE TRIGGER budget_call_attribution_no_truncate
  BEFORE TRUNCATE ON budget_call_attributions
  FOR EACH STATEMENT EXECUTE FUNCTION validate_budget_call_attribution();

CREATE FUNCTION protect_attributed_budget_identity() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM budget_call_attributions
    WHERE application_id = OLD.application_id AND reservation_id = OLD.id)
    AND ROW(NEW.application_id, NEW.id, NEW.agent_run_id, NEW.tool_id,
            NEW.estimated_cost_micros, NEW.idempotency_key, NEW.request_sha256,
            NEW.agent_id, NEW.experiment_id, NEW.billing_month, NEW.occurred_at, NEW.created_at)
      IS DISTINCT FROM
        ROW(OLD.application_id, OLD.id, OLD.agent_run_id, OLD.tool_id,
            OLD.estimated_cost_micros, OLD.idempotency_key, OLD.request_sha256,
            OLD.agent_id, OLD.experiment_id, OLD.billing_month, OLD.occurred_at, OLD.created_at)
  THEN
    RAISE EXCEPTION 'Attributed reservation identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF ROW(NEW.status, NEW.actual_cost_micros, NEW.settled_at)
      IS DISTINCT FROM ROW(OLD.status, OLD.actual_cost_micros, OLD.settled_at)
    AND EXISTS (SELECT 1 FROM budget_call_attributions
      WHERE application_id = OLD.application_id AND reservation_id = OLD.id)
    AND NOT EXISTS (
      SELECT 1 FROM budget_call_attributions a JOIN billed_tool_calls c
        ON c.application_id = a.application_id AND c.id = a.billed_tool_call_id
      WHERE a.application_id = OLD.application_id AND a.reservation_id = OLD.id
        AND c.state = 'settling'
        AND ROW(NEW.status, NEW.actual_cost_micros) IS DISTINCT FROM ROW(OLD.status, OLD.actual_cost_micros)
        AND ((NEW.status = 'released' AND NEW.actual_cost_micros IS NULL
              AND c.outcome->>'kind' = 'release')
          OR (NEW.status = 'settled' AND c.outcome->>'kind' IN ('success', 'failure')
              AND (c.outcome->>'actualCostMicros')::bigint = NEW.actual_cost_micros))
    )
  THEN
    RAISE EXCEPTION 'Attributed costs require the durable matching provider outcome'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER budget_call_reservation_identity
  BEFORE UPDATE ON budget_reservations
  FOR EACH ROW EXECUTE FUNCTION protect_attributed_budget_identity();

CREATE FUNCTION protect_attributed_call_identity() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM budget_call_attributions
    WHERE application_id = OLD.application_id AND billed_tool_call_id = OLD.id)
    AND ROW(NEW.application_id, NEW.id, NEW.run_id, NEW.tool_id,
            NEW.estimated_cost_micros, NEW.session_id, NEW.call_id, NEW.request_sha256,
            NEW.connection_id, NEW.created_at)
      IS DISTINCT FROM
        ROW(OLD.application_id, OLD.id, OLD.run_id, OLD.tool_id,
            OLD.estimated_cost_micros, OLD.session_id, OLD.call_id, OLD.request_sha256,
            OLD.connection_id, OLD.created_at)
  THEN
    RAISE EXCEPTION 'Attributed call identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.budget_reservation_id IS DISTINCT FROM OLD.budget_reservation_id
    AND EXISTS (SELECT 1 FROM budget_call_attributions a
      WHERE a.application_id = NEW.application_id
        AND (a.billed_tool_call_id = NEW.id OR a.reservation_id = NEW.budget_reservation_id)
        AND (a.billed_tool_call_id <> NEW.id
          OR a.reservation_id IS DISTINCT FROM NEW.budget_reservation_id))
  THEN
    RAISE EXCEPTION 'Call cannot attach another attributed reservation' USING ERRCODE = '23514';
  END IF;
  IF NEW.state = 'executing' AND OLD.state <> 'executing'
    AND EXISTS (SELECT 1 FROM budget_call_attributions
      WHERE application_id = OLD.application_id AND billed_tool_call_id = OLD.id)
  THEN
    PERFORM 1 FROM budget_reservations
      WHERE application_id = NEW.application_id AND id = NEW.budget_reservation_id
      AND status = 'reserved' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Attributed dispatch requires an outstanding reservation'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER budget_call_identity
  BEFORE UPDATE ON billed_tool_calls
  FOR EACH ROW EXECUTE FUNCTION protect_attributed_call_identity();
