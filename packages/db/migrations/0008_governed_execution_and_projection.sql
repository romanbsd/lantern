ALTER TABLE external_actions
  ADD COLUMN execution_attempt_count integer NOT NULL DEFAULT 0
    CHECK (execution_attempt_count >= 0),
  ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN execution_lease_id uuid,
  ADD COLUMN execution_lease_expires_at timestamptz;
ALTER TABLE external_actions
  ADD CONSTRAINT external_actions_execution_lease CHECK (
    (status = 'executing' AND execution_lease_id IS NOT NULL
      AND execution_lease_expires_at IS NOT NULL)
    OR (status <> 'executing' AND execution_lease_id IS NULL
      AND execution_lease_expires_at IS NULL)
  );
CREATE INDEX external_actions_ready_idx
  ON external_actions (next_attempt_at, created_at, id)
  WHERE status = 'approved';
CREATE INDEX external_actions_expired_lease_idx
  ON external_actions (execution_lease_expires_at, id)
  WHERE status = 'executing';

ALTER TABLE company_events
  ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN locked_by text,
  ADD COLUMN locked_until timestamptz,
  ADD COLUMN dead_lettered_at timestamptz;
ALTER TABLE company_events
  ADD CONSTRAINT company_events_lock_pair CHECK (
    (locked_by IS NULL AND locked_until IS NULL)
    OR (locked_by IS NOT NULL AND locked_until IS NOT NULL)
  );
DROP INDEX company_events_pending_idx;
CREATE INDEX company_events_pending_idx
  ON company_events (next_attempt_at, occurred_at, id)
  WHERE published_at IS NULL AND dead_lettered_at IS NULL;

ALTER TABLE memory_outbox
  ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN locked_by text,
  ADD COLUMN locked_until timestamptz,
  ADD COLUMN dead_lettered_at timestamptz;
ALTER TABLE memory_outbox
  ADD CONSTRAINT memory_outbox_lock_pair CHECK (
    (locked_by IS NULL AND locked_until IS NULL)
    OR (locked_by IS NOT NULL AND locked_until IS NOT NULL)
  );
DROP INDEX memory_outbox_pending_idx;
CREATE INDEX memory_outbox_pending_idx
  ON memory_outbox (next_attempt_at, created_at, id)
  WHERE processed_at IS NULL AND dead_lettered_at IS NULL;
