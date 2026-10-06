-- One cost per projected batch. Links carry no independently summable cost.
-- Preserve independent evidence deletion refusal, but check at commit so an
-- application cascade can remove both evidence and its observation links.
ALTER TABLE observation_evidence DROP CONSTRAINT observation_evidence_evidence_fk;
ALTER TABLE observation_evidence ADD CONSTRAINT observation_evidence_evidence_fk
  FOREIGN KEY (application_id, evidence_id) REFERENCES evidence_records(application_id, id)
  ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE billed_tool_evidence_receipts (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  billed_tool_call_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  input_sha256 text NOT NULL CHECK (input_sha256 ~ '^[a-f0-9]{64}$'),
  receipt_sha256 text NOT NULL CHECK (receipt_sha256 ~ '^[a-f0-9]{64}$'),
  receipt jsonb NOT NULL,
  PRIMARY KEY (application_id, billed_tool_call_id),
  FOREIGN KEY (application_id, billed_tool_call_id)
    REFERENCES billed_tool_calls(application_id, id) ON DELETE CASCADE,
  FOREIGN KEY (application_id, reservation_id)
    REFERENCES budget_reservations(application_id, id) ON DELETE CASCADE
);
CREATE INDEX billed_tool_evidence_receipts_reservation_idx
  ON billed_tool_evidence_receipts(application_id, reservation_id);
CREATE TABLE billed_tool_evidence_links (
  application_id uuid NOT NULL,
  billed_tool_call_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  observation_id uuid NOT NULL,
  PRIMARY KEY (application_id, billed_tool_call_id, evidence_id),
  UNIQUE (application_id, billed_tool_call_id, observation_id),
  FOREIGN KEY (application_id, billed_tool_call_id)
    REFERENCES billed_tool_evidence_receipts(application_id, billed_tool_call_id) ON DELETE CASCADE,
  FOREIGN KEY (application_id, observation_id, evidence_id)
    REFERENCES observation_evidence(application_id, observation_id, evidence_id) ON DELETE CASCADE
);
CREATE INDEX billed_tool_evidence_links_observation_idx
  ON billed_tool_evidence_links(application_id, observation_id, evidence_id);

-- Parent cascades support owning application deletion only. The immutable
-- guards intentionally refuse independent call/reservation/observation cleanup.

CREATE FUNCTION protect_billed_tool_evidence_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM applications WHERE id = OLD.application_id)
    THEN RETURN OLD; END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Billed-tool evidence receipts are immutable' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM billed_tool_calls c
    JOIN budget_call_attributions a ON a.application_id = c.application_id AND a.billed_tool_call_id = c.id
    JOIN budget_reservations r ON r.application_id = a.application_id AND r.id = a.reservation_id
    WHERE c.application_id = NEW.application_id AND c.id = NEW.billed_tool_call_id
      AND r.id = NEW.reservation_id AND c.budget_reservation_id = r.id
      AND c.state = 'succeeded' AND c.outcome->>'kind' = 'success'
      AND c.tool_id = 'unifapi.public_data' AND a.capability = 'market.research.public_data'
      AND a.action_type = 'billed_tool_call' AND r.status = 'settled' AND r.settled_at IS NOT NULL
      AND r.agent_run_id = c.run_id AND r.tool_id = c.tool_id
      AND c.outcome->>'actualCostMicros' = r.actual_cost_micros::text
      AND NEW.receipt->>'applicationId' = NEW.application_id::text
      AND NEW.receipt->>'billedToolCallId' = NEW.billed_tool_call_id::text
      AND NEW.receipt->>'reservationId' = NEW.reservation_id::text
      AND NEW.receipt->>'runId' = c.run_id::text
      AND NEW.receipt->>'outcomeSha256' = c.outcome_sha256
      AND NEW.receipt->>'actualCostMicros' = r.actual_cost_micros::text
      AND NEW.receipt->>'toolId' = c.tool_id AND NEW.receipt->>'capability' = a.capability
      AND NEW.receipt->>'dispatchPermissionGranted' = 'false'
  ) THEN
    RAISE EXCEPTION 'Evidence receipt requires canonical successful settled call' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER billed_tool_evidence_receipt_immutable BEFORE INSERT OR UPDATE OR DELETE
  ON billed_tool_evidence_receipts FOR EACH ROW EXECUTE FUNCTION protect_billed_tool_evidence_receipt();
CREATE TRIGGER billed_tool_evidence_receipt_no_truncate BEFORE TRUNCATE
  ON billed_tool_evidence_receipts FOR EACH STATEMENT EXECUTE FUNCTION protect_billed_tool_evidence_receipt();

CREATE FUNCTION protect_billed_tool_evidence_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM applications WHERE id = OLD.application_id)
    THEN RETURN OLD; END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Billed-tool evidence links are immutable' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM billed_tool_evidence_receipts r, jsonb_array_elements(r.receipt->'links') link
    JOIN evidence_records e ON e.application_id = NEW.application_id AND e.id = NEW.evidence_id
    JOIN observations o ON o.application_id = NEW.application_id AND o.id = NEW.observation_id
    JOIN observation_evidence oe ON oe.application_id = o.application_id AND oe.observation_id = o.id AND oe.evidence_id = e.id
    WHERE r.application_id = NEW.application_id AND r.billed_tool_call_id = NEW.billed_tool_call_id
      AND link->>'evidenceId' = NEW.evidence_id::text AND link->>'observationId' = NEW.observation_id::text
      AND e.causation_id = NEW.billed_tool_call_id
      AND e.source = 'market_claim:unifapi:seo_serp' AND e.content_sha256 = link->>'evidenceSha256'
      AND o.specification->>'applicationId' = NEW.application_id::text
      AND o.specification->>'id' = NEW.observation_id::text
      AND o.specification->'evidenceIds' @> jsonb_build_array(NEW.evidence_id::text)
  ) THEN
    RAISE EXCEPTION 'Evidence link requires matching receipt and canonical evidence' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER billed_tool_evidence_link_immutable BEFORE INSERT OR UPDATE OR DELETE
  ON billed_tool_evidence_links FOR EACH ROW EXECUTE FUNCTION protect_billed_tool_evidence_link();
CREATE TRIGGER billed_tool_evidence_link_no_truncate BEFORE TRUNCATE
  ON billed_tool_evidence_links FOR EACH STATEMENT EXECUTE FUNCTION protect_billed_tool_evidence_link();
