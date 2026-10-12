import { MARKETING_EVE_FLEET_ROLES } from "@lantern/contracts";

const WORKFLOW_ROLE_TABLES = [
  "workflow_runs",
  "workflow_events",
  "workflow_event_slots",
  "workflow_steps",
  "workflow_hooks",
  "workflow_waits",
  "workflow_invocations",
  "workflow_snapshots",
  "workflow_stream_chunks",
] as const;

// Trusted static identifiers only; never interpolate user configuration here.
const tables = WORKFLOW_ROLE_TABLES.map((name) => `'${name}'`).join(",");
const roles = MARKETING_EVE_FLEET_ROLES.map((name) => `'${name}'`).join(",");
export const WORKFLOW_POLICY_MANIFEST_QUERY = `
SELECT jsonb_agg(jsonb_build_object('table', c.relname, 'enabled', c.relrowsecurity,
  'forced', c.relforcerowsecurity, 'policy', p.polname, 'command', p.polcmd,
  'permissive', p.polpermissive, 'roles', p.polroles,
  'using', pg_get_expr(p.polqual, p.polrelid),
  'check', pg_get_expr(p.polwithcheck, p.polrelid)) ORDER BY c.relname, p.polname) AS manifest
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_policy p ON p.polrelid = c.oid
WHERE n.nspname = 'workflow' AND c.relname IN (${tables})`;

export const WORKFLOW_ROLE_ISOLATION_SQL = `
DO $install$
DECLARE t text; populated boolean; recorded_version integer;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'workflow'
    AND tablename IN (${tables}) AND policyname <> 'lantern_role_scope') THEN
    RAISE EXCEPTION 'Refusing unknown Workflow row policies';
  END IF;
  IF to_regclass('workflow.lantern_role_isolation') IS NULL THEN
    FOREACH t IN ARRAY ARRAY[${tables}] LOOP
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM workflow.%I LIMIT 1)', t) INTO populated;
      IF populated THEN RAISE EXCEPTION 'Refusing unowned existing Workflow state'; END IF;
    END LOOP;
    ALTER TABLE workflow.workflow_runs ADD COLUMN lantern_role_key text NOT NULL
      DEFAULT current_setting('lantern.workflow_role', true)
      CHECK (lantern_role_key IN (${roles}));
    ALTER TABLE workflow.workflow_stream_chunks ADD COLUMN lantern_role_key text NOT NULL
      DEFAULT current_setting('lantern.workflow_role', true)
      CHECK (lantern_role_key IN (${roles}));
    CREATE TABLE workflow.lantern_role_isolation (
      id integer PRIMARY KEY CHECK (id = 1), version integer NOT NULL, manifest jsonb NOT NULL);
  ELSE
    SELECT version INTO recorded_version FROM workflow.lantern_role_isolation WHERE id = 1;
    IF recorded_version IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'Unknown Workflow isolation version'; END IF;
  END IF;
  FOREACH t IN ARRAY ARRAY[${tables}] LOOP
    EXECUTE format('ALTER TABLE workflow.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE workflow.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS lantern_role_scope ON workflow.%I', t);
    IF t = 'workflow_runs' THEN
      EXECUTE format('CREATE POLICY lantern_role_scope ON workflow.%I USING
        (lantern_role_key = current_setting(''lantern.workflow_role'', true))', t);
    ELSIF t = 'workflow_stream_chunks' THEN
      EXECUTE format('CREATE POLICY lantern_role_scope ON workflow.%I USING
        (lantern_role_key = current_setting(''lantern.workflow_role'', true) AND
          (run_id IS NULL OR EXISTS (SELECT 1 FROM workflow.workflow_runs r WHERE r.id = run_id)))', t);
    ELSE
      EXECUTE format('CREATE POLICY lantern_role_scope ON workflow.%I USING
        (EXISTS (SELECT 1 FROM workflow.workflow_runs r WHERE r.id = run_id))', t);
    END IF;
  END LOOP;
  INSERT INTO workflow.lantern_role_isolation (id, version, manifest)
    SELECT 1, 1, manifest FROM (${WORKFLOW_POLICY_MANIFEST_QUERY}) state
    ON CONFLICT (id) DO UPDATE SET manifest = EXCLUDED.manifest;
END $install$;
`;
