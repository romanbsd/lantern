ALTER TABLE agent_runs
  ADD COLUMN role_revision text;

ALTER TABLE agent_runs
  ADD CONSTRAINT agent_runs_role_revision_nonempty
  CHECK (role_revision IS NULL OR length(role_revision) > 0);

DROP INDEX agent_runs_parent_idx;
CREATE INDEX agent_runs_application_parent_idx
  ON agent_runs (application_id, parent_run_id)
  WHERE parent_run_id IS NOT NULL;
