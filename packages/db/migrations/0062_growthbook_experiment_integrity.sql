ALTER TABLE growthbook_experiment_create_step_events
  DROP CONSTRAINT growthbook_experiment_create_step_events_payload_check;
ALTER TABLE growthbook_experiment_create_step_events
  ADD CONSTRAINT growthbook_experiment_create_step_events_payload_check CHECK (
    (event_type = 'intent' AND provider_response_digest IS NULL)
    OR (event_type IN ('response', 'confirmed')
        AND provider_experiment_id IS NOT NULL
        AND provider_response_digest IS NOT NULL)
  );

CREATE FUNCTION growthbook_experiment_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND NOT EXISTS (SELECT 1 FROM applications WHERE id = OLD.application_id)
  THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

CREATE TRIGGER growthbook_snapshots_append_only
  BEFORE UPDATE OR DELETE ON growthbook_experiment_snapshots
  FOR EACH ROW EXECUTE FUNCTION growthbook_experiment_append_only();
CREATE TRIGGER growthbook_proposals_append_only
  BEFORE UPDATE OR DELETE ON growthbook_experiment_proposals
  FOR EACH ROW EXECUTE FUNCTION growthbook_experiment_append_only();
CREATE TRIGGER growthbook_proposal_events_append_only
  BEFORE UPDATE OR DELETE ON growthbook_experiment_proposal_events
  FOR EACH ROW EXECUTE FUNCTION growthbook_experiment_append_only();
CREATE TRIGGER growthbook_action_results_append_only
  BEFORE UPDATE OR DELETE ON growthbook_experiment_action_results
  FOR EACH ROW EXECUTE FUNCTION growthbook_experiment_append_only();
CREATE TRIGGER growthbook_create_steps_append_only
  BEFORE UPDATE OR DELETE ON growthbook_experiment_create_step_events
  FOR EACH ROW EXECUTE FUNCTION growthbook_experiment_append_only();

CREATE FUNCTION growthbook_binding_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND (
       NOT EXISTS (SELECT 1 FROM applications WHERE id = OLD.application_id)
       OR NOT EXISTS (
         SELECT 1 FROM experiments
          WHERE application_id = OLD.application_id
            AND id = OLD.lantern_experiment_id
       )
     )
  THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'growthbook experiment binding is immutable'
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

CREATE TRIGGER growthbook_binding_immutable
  BEFORE UPDATE OR DELETE ON growthbook_experiment_bindings
  FOR EACH ROW EXECUTE FUNCTION growthbook_binding_immutable();

ALTER TABLE growthbook_experiment_proposals
  ADD CONSTRAINT growthbook_proposals_preview_evidence_fk
  FOREIGN KEY (application_id, preview_evidence_id)
  REFERENCES evidence_records(application_id, id) ON DELETE CASCADE;
ALTER TABLE growthbook_experiment_proposals
  ADD CONSTRAINT growthbook_proposals_action_fk
  FOREIGN KEY (application_id, external_action_id)
  REFERENCES external_actions(application_id, id) ON DELETE CASCADE
  DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE growthbook_experiment_proposals
  ADD CONSTRAINT growthbook_proposals_approval_fk
  FOREIGN KEY (application_id, approval_id)
  REFERENCES external_action_approvals(application_id, id) ON DELETE CASCADE
  DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE growthbook_experiment_proposals
  ADD CONSTRAINT growthbook_proposals_decision_fk
  FOREIGN KEY (application_id, decision_id)
  REFERENCES experiment_decisions(application_id, id) ON DELETE CASCADE;
ALTER TABLE growthbook_experiment_action_results
  ADD CONSTRAINT growthbook_results_action_fk
  FOREIGN KEY (application_id, external_action_id)
  REFERENCES external_actions(application_id, id) ON DELETE CASCADE;
ALTER TABLE growthbook_experiment_action_results
  ADD CONSTRAINT growthbook_results_evidence_fk
  FOREIGN KEY (application_id, resulting_evidence_id)
  REFERENCES evidence_records(application_id, id) ON DELETE CASCADE;
