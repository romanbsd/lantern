-- Durable human recovery receipt, committed with the outcome and ledger release.
CREATE TABLE billed_tool_recoveries (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  billed_tool_call_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  receipt jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, request_id),
  UNIQUE (application_id, billed_tool_call_id),
  FOREIGN KEY (application_id, billed_tool_call_id)
    REFERENCES billed_tool_calls(application_id, id) ON DELETE CASCADE,
  FOREIGN KEY (application_id, reservation_id)
    REFERENCES budget_reservations(application_id, id) ON DELETE CASCADE
);

CREATE FUNCTION protect_billed_tool_recovery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (
    SELECT 1 FROM applications WHERE id = OLD.application_id
  ) THEN RETURN OLD; END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Billed-tool recovery receipts are immutable' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM billed_tool_calls c
    JOIN budget_call_attributions a ON a.application_id = c.application_id AND a.billed_tool_call_id = c.id
    JOIN budget_reservations r ON r.application_id = a.application_id AND r.id = a.reservation_id
    WHERE c.application_id = NEW.application_id AND c.id = NEW.billed_tool_call_id
      AND r.id = NEW.reservation_id AND c.budget_reservation_id = r.id
      AND c.state = 'released' AND r.status = 'released' AND r.actual_cost_micros IS NULL
      AND c.outcome->>'kind' = 'release'
      AND c.outcome->>'reasonCode' = 'operator_unexecuted_recovery'
      AND NEW.receipt->>'applicationId' = NEW.application_id::text
      AND NEW.receipt->>'billedToolCallId' = NEW.billed_tool_call_id::text
      AND NEW.receipt->>'reservationId' = NEW.reservation_id::text
      AND NEW.receipt->>'requestId' = NEW.request_id::text
      AND NEW.receipt->>'callState' = 'released'
      AND NEW.receipt->>'reservationStatus' = 'released'
      AND NEW.receipt->>'dispatchPermissionGranted' = 'false'
      AND length(NEW.receipt->>'actorId') BETWEEN 1 AND 200
      AND length(NEW.receipt->>'reason') BETWEEN 1 AND 1000
      AND NEW.receipt->>'releasedEstimateMicros' = c.estimated_cost_micros::text
      AND NEW.receipt->>'snapshotSha256' ~ '^[a-f0-9]{64}$'
  ) THEN
    RAISE EXCEPTION 'Recovery receipt requires its canonical released call and reservation' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER billed_tool_recovery_immutable BEFORE INSERT OR UPDATE OR DELETE
  ON billed_tool_recoveries FOR EACH ROW EXECUTE FUNCTION protect_billed_tool_recovery();
CREATE TRIGGER billed_tool_recovery_no_truncate BEFORE TRUNCATE
  ON billed_tool_recoveries FOR EACH STATEMENT EXECUTE FUNCTION protect_billed_tool_recovery();
