-- M15-S01b: operator-managed GitHub repository bindings.
-- Bindings gain optimistic-concurrency versioning, attribution, and the full
-- immutable repository identity (installation + repository id) they were
-- created against. Every accepted operator mutation lands in an
-- application-scoped request ledger keyed by request id, holding the
-- canonical request digest and the resulting binding snapshot, so an
-- ambiguous retry replays the original result instead of mutating again and
-- a reused request id with different content fails closed.

ALTER TABLE repository_bindings
  ADD COLUMN repository_identity text,
  ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD COLUMN created_by text NOT NULL DEFAULT 'migration:0055'
    CHECK (length(created_by) BETWEEN 1 AND 200),
  ADD COLUMN updated_by text NOT NULL DEFAULT 'migration:0055'
    CHECK (length(updated_by) BETWEEN 1 AND 200),
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT clock_timestamp();

-- S01a bindings were pinned to their connection's repository identity by the
-- collector at run time; carry it onto the row. A binding whose connection
-- never named its repository cannot be collected and fails this migration
-- rather than silently acquiring an identity.
UPDATE repository_bindings binding
   SET repository_identity = connection.account_identity,
       updated_at = binding.created_at
  FROM integration_connections connection
 WHERE connection.application_id = binding.application_id
   AND connection.id = binding.connection_id;

ALTER TABLE repository_bindings
  ALTER COLUMN repository_identity SET NOT NULL,
  ALTER COLUMN created_by DROP DEFAULT,
  ALTER COLUMN updated_by DROP DEFAULT,
  ADD CONSTRAINT repository_bindings_identity_check CHECK (
    repository_identity ~ '^github://installations/[0-9]+/repositories/[0-9]+$'
    AND split_part(repository_identity, '/repositories/', 2) = repository_id
  );

CREATE TABLE repository_binding_mutations (
  application_id uuid NOT NULL,
  company_id uuid NOT NULL,
  request_id uuid NOT NULL,
  binding_id uuid NOT NULL,
  operation text NOT NULL
    CHECK (operation IN ('create', 'update', 'set_enabled')),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  binding_version integer NOT NULL CHECK (binding_version > 0),
  result jsonb NOT NULL,
  actor_id text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, request_id),
  CONSTRAINT repository_binding_mutations_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT repository_binding_mutations_binding_fk
    FOREIGN KEY (application_id, binding_id)
    REFERENCES repository_bindings(application_id, id) ON DELETE CASCADE,
  CONSTRAINT repository_binding_mutations_version_unique
    UNIQUE (application_id, binding_id, binding_version)
);

-- The ledger is append-only: rewriting a digest or result would let a retry
-- replay something the original request never produced, and deleting a row
-- would drop mutation history. Only the application's own deletion may
-- remove rows (the parent row is already gone when its cascade arrives), so
-- deleting a binding directly is refused too while its history exists.
CREATE FUNCTION repository_binding_mutations_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND NOT EXISTS (SELECT 1 FROM applications WHERE id = OLD.application_id)
  THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'repository binding mutations are append-only'
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

CREATE TRIGGER repository_binding_mutations_append_only
  BEFORE UPDATE OR DELETE ON repository_binding_mutations
  FOR EACH ROW EXECUTE FUNCTION repository_binding_mutations_append_only();

-- A binding's authority is fixed at creation: policy, enabled state, and
-- version change; the connection and repository it names never do.
CREATE FUNCTION repository_bindings_identity_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.application_id IS DISTINCT FROM OLD.application_id
     OR NEW.company_id IS DISTINCT FROM OLD.company_id
     OR NEW.provider IS DISTINCT FROM OLD.provider
     OR NEW.connection_id IS DISTINCT FROM OLD.connection_id
     OR NEW.repository_id IS DISTINCT FROM OLD.repository_id
     OR NEW.repository_identity IS DISTINCT FROM OLD.repository_identity
  THEN
    RAISE EXCEPTION 'repository binding identity is immutable'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER repository_bindings_identity_immutable
  BEFORE UPDATE ON repository_bindings
  FOR EACH ROW EXECUTE FUNCTION repository_bindings_identity_immutable();
