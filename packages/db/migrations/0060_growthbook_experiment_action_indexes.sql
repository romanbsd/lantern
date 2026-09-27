CREATE INDEX growthbook_experiment_proposals_snapshot_idx
  ON growthbook_experiment_proposals (application_id, snapshot_id);

CREATE INDEX growthbook_experiment_action_results_proposal_idx
  ON growthbook_experiment_action_results (application_id, proposal_id, proposal_revision);
