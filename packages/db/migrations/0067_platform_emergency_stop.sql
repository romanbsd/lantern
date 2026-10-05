-- The singleton is the authoritative global dispatch stop. A missing row
-- fails closed in both claim and preview; migration preserves the existing
-- default of allowing already approved actions to be claimed.
CREATE TABLE platform_emergency_stop (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  stopped boolean NOT NULL,
  version bigint NOT NULL CHECK (version >= 0),
  updated_at timestamptz NOT NULL,
  actor_kind text NOT NULL CHECK (actor_kind IN ('human', 'agent', 'service')),
  actor_id text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 200),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
  request_id uuid
);

INSERT INTO platform_emergency_stop (
  singleton, stopped, version, updated_at, actor_kind, actor_id, reason
) VALUES (
  true, false, 0, now(), 'service', 'migration',
  'Initial platform state; existing approved-action behavior retained'
);

CREATE TABLE platform_emergency_stop_commands (
  request_id uuid PRIMARY KEY,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  stopped boolean NOT NULL,
  version bigint NOT NULL CHECK (version > 0),
  updated_at timestamptz NOT NULL,
  actor_kind text NOT NULL CHECK (actor_kind IN ('human', 'agent', 'service')),
  actor_id text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 200),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000)
);

ALTER TABLE platform_emergency_stop
  ADD CONSTRAINT platform_emergency_stop_request_fk
  FOREIGN KEY (request_id) REFERENCES platform_emergency_stop_commands(request_id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE OR REPLACE FUNCTION platform_emergency_stop_no_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'platform emergency stop state cannot be deleted'
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

CREATE TRIGGER platform_emergency_stop_no_delete
  BEFORE DELETE ON platform_emergency_stop
  FOR EACH ROW EXECUTE FUNCTION platform_emergency_stop_no_delete();

CREATE OR REPLACE FUNCTION platform_emergency_stop_commands_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'platform emergency stop commands are append-only'
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

CREATE TRIGGER platform_emergency_stop_commands_immutable
  BEFORE UPDATE OR DELETE ON platform_emergency_stop_commands
  FOR EACH ROW EXECUTE FUNCTION platform_emergency_stop_commands_immutable();

CREATE OR REPLACE FUNCTION platform_emergency_stop_human_release()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.stopped AND NOT NEW.stopped AND NEW.actor_kind <> 'human' THEN
    RAISE EXCEPTION 'only a human may release the platform emergency stop'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'platform emergency stop version must advance by one'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER platform_emergency_stop_human_release
  BEFORE UPDATE ON platform_emergency_stop
  FOR EACH ROW EXECUTE FUNCTION platform_emergency_stop_human_release();
