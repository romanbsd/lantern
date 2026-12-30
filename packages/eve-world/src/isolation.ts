import { MARKETING_EVE_FLEET_ROLES } from "@lantern/contracts";

// Hook refusals and retention tombstones may have no matching live run.
const DETACHED_TABLES = [
  "workflow_start_hook_admissions",
  "workflow_swept_runs",
] as const;
const EXISTING_ROLE_TABLES = [
  "workflow_runs",
  "workflow_stream_chunks",
] as const;
const ROLE_KEYED_TABLES = [
  ...EXISTING_ROLE_TABLES,
  ...DETACHED_TABLES,
] as const;
const SCOPED_TABLES = ["workflow_lock_keys", "workflow_rate_limits"] as const;

const WORKFLOW_ROLE_TABLES = [
  ...ROLE_KEYED_TABLES,
  ...SCOPED_TABLES,
  "workflow_lock_calls",
  "workflow_run_delivery_leases",
  "workflow_events",
  "workflow_event_slots",
  "workflow_steps",
  "workflow_hooks",
  "workflow_waits",
  "workflow_invocations",
  "workflow_snapshots",
] as const;

// Trusted static identifiers only; never interpolate user configuration here.
const baseTables = EXISTING_ROLE_TABLES.map((name) => `'${name}'`).join(",");
const detached = DETACHED_TABLES.map((name) => `'${name}'`).join(",");
const scoped = SCOPED_TABLES.map((name) => `'${name}'`).join(",");
const tables = WORKFLOW_ROLE_TABLES.map((name) => `'${name}'`).join(",");
const roles = MARKETING_EVE_FLEET_ROLES.map((name) => `'${name}'`).join(",");
const keyedTables = ROLE_KEYED_TABLES.map((name) => `'${name}'`).join(",");
export const WORKFLOW_POLICY_MANIFEST_QUERY = `
SELECT jsonb_agg(jsonb_build_object('table', c.relname, 'enabled', c.relrowsecurity,
  'forced', c.relforcerowsecurity, 'policy', p.polname, 'command', p.polcmd,
  'permissive', p.polpermissive, 'roles', p.polroles,
  'using', pg_get_expr(p.polqual, p.polrelid),
    'check', pg_get_expr(p.polwithcheck, p.polrelid),
    'acceptedRoles', ARRAY[${roles}],
    'roleColumn', (SELECT jsonb_build_object('notNull', a.attnotnull,
      'type', format_type(a.atttypid, a.atttypmod),
      'default', pg_get_expr(d.adbin, d.adrelid))
      FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = c.oid AND a.attname = 'lantern_role_key' AND NOT a.attisdropped),
    'roleChecks', (SELECT jsonb_agg(jsonb_build_object('name', k.conname,
      'definition', pg_get_constraintdef(k.oid), 'validated', k.convalidated) ORDER BY k.conname)
      FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid
        AND a.attname = 'lantern_role_key' AND a.attnum = ANY(k.conkey)
      WHERE k.conrelid = c.oid AND k.contype = 'c'))
    ORDER BY c.relname, p.polname) AS manifest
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
    FOREACH t IN ARRAY ARRAY[${baseTables}] LOOP
      EXECUTE format($column$ALTER TABLE workflow.%I ADD COLUMN lantern_role_key text NOT NULL
        DEFAULT current_setting('lantern.workflow_role', true)$column$, t);
    END LOOP;
    CREATE TABLE workflow.lantern_role_isolation (
      id integer PRIMARY KEY CHECK (id = 1), version integer NOT NULL, manifest jsonb NOT NULL);
  ELSE
    SELECT version INTO recorded_version FROM workflow.lantern_role_isolation WHERE id = 1;
    IF recorded_version IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'Unknown Workflow isolation version'; END IF;
  END IF;
  -- Workflow 5.0 installations predate these tables. Refuse unattested data
  -- rather than assigning it to the current operator during an upgrade.
  FOREACH t IN ARRAY ARRAY[${detached}] LOOP
    IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid = format('workflow.%I', t)::regclass
      AND attname = 'lantern_role_key' AND NOT attisdropped) THEN
      EXECUTE format('SELECT EXISTS (SELECT FROM workflow.%I LIMIT 1)', t) INTO populated;
      IF populated THEN RAISE EXCEPTION 'Refusing unowned existing Workflow state'; END IF;
      EXECUTE format('ALTER TABLE workflow.%I ADD COLUMN lantern_role_key text', t);
    END IF;
  END LOOP;
  FOREACH t IN ARRAY ARRAY[${keyedTables}] LOOP
    -- Repair owned defaults/nullability/checks, never attest an unknown column
    -- shape or a foreign role constraint as canonical isolation.
    IF NOT EXISTS (SELECT 1 FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'workflow'
      AND c.relname = t AND a.attname = 'lantern_role_key' AND NOT a.attisdropped
      AND a.atttypid = 'text'::regtype AND a.attgenerated = '' AND a.attidentity = '') THEN
      RAISE EXCEPTION 'Unexpected Workflow role column';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid
      AND a.attname = 'lantern_role_key' AND a.attnum = ANY(k.conkey)
      WHERE n.nspname = 'workflow' AND c.relname = t AND k.contype = 'c'
      AND k.conname <> t || '_lantern_role_key_check') THEN
      RAISE EXCEPTION 'Unknown Workflow role constraint';
    END IF;
    EXECUTE format($column$ALTER TABLE workflow.%I ALTER COLUMN lantern_role_key
      SET DEFAULT current_setting('lantern.workflow_role', true), ALTER COLUMN lantern_role_key SET NOT NULL$column$, t);
    EXECUTE format('ALTER TABLE workflow.%I DROP CONSTRAINT IF EXISTS %I', t, t || '_lantern_role_key_check');
    EXECUTE format($check$ALTER TABLE workflow.%I ADD CONSTRAINT %I CHECK (lantern_role_key IN (${roles}))$check$, t, t || '_lantern_role_key_check');
  END LOOP;
  FOREACH t IN ARRAY ARRAY[${tables}] LOOP
    EXECUTE format('ALTER TABLE workflow.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE workflow.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS lantern_role_scope ON workflow.%I', t);
    IF t IN (${scoped}) THEN
      EXECUTE format('CREATE POLICY lantern_role_scope ON workflow.%I USING
        (scope = ''lantern_eve_'' || current_setting(''lantern.workflow_role'', true) || ''_'')', t);
    ELSIF t = 'workflow_runs' OR t IN (${detached}) THEN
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
