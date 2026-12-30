import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import postgres from "postgres";
import { describe, expect, it, vi } from "vitest";
import { createServer } from "node:net";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { prepareEveWorkflow } from "../../../scripts/prepare-eve-workflow.mjs";
import { createWorld } from "../src/index.js";

const url = databaseUrlForTests();
describe.skipIf(!url)(
  "real role-isolated Workflow storage and recovery",
  () => {
    it.each([undefined, "lanternfixture"])(
      "refuses foreign state and recovers its own run with namespace %s",
      async (namespace) => {
        if (!url) throw new Error("Guarded database required");
        vi.stubEnv("WORKFLOW_QUEUE_NAMESPACE", namespace);
        const suffix = randomBytes(6).toString("hex");
        const name = `lantern_world_test_${suffix}`;
        const user = `lantern_world_test_${suffix}`;
        const password = randomBytes(20).toString("hex");
        const admin = postgres(url, { max: 1, prepare: false });
        await admin.unsafe(`CREATE DATABASE "${name}"`);
        const target = new URL(url);
        target.pathname = `/${name}`;
        const sql = postgres(target.toString(), { max: 1, prepare: false });
        const pools: Pool[] = [];
        const worlds: Awaited<ReturnType<typeof createWorld>>[] = [];
        const portReservation = createServer();
        await new Promise<void>((resolve) =>
          portReservation.listen(0, "127.0.0.1", resolve),
        );
        const address = portReservation.address();
        if (!address || typeof address === "string")
          throw new Error("IPv4 fixture required");
        await new Promise<void>((resolve) =>
          portReservation.close(() => resolve()),
        );
        vi.stubEnv(
          "WORKFLOW_LOCAL_BASE_URL",
          `http://127.0.0.1:${String(address.port)}`,
        );
        try {
          await prepareEveWorkflow(target.toString(), { roleIsolation: true });
          await prepareEveWorkflow(target.toString(), { roleIsolation: true });
          await admin.unsafe(
            `CREATE ROLE "${user}" LOGIN PASSWORD '${password}'`,
          );
          await sql.unsafe(
            `GRANT USAGE ON SCHEMA workflow, graphile_worker TO "${user}"`,
          );
          await sql.unsafe(
            `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA workflow, graphile_worker TO "${user}"`,
          );
          await sql.unsafe(
            `REVOKE INSERT, UPDATE, DELETE ON workflow.lantern_role_isolation FROM "${user}"`,
          );
          await sql.unsafe(
            `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA workflow, graphile_worker TO "${user}"`,
          );
          // Graphile deliberately enables default-deny RLS on private tables. Its
          // worker is their owner; Workflow FORCE RLS remains independently enforced.
          for (const { tablename } of await sql<
            { tablename: string }[]
          >`select tablename from pg_tables where schemaname='graphile_worker'`)
            await sql.unsafe(
              `ALTER TABLE graphile_worker."${tablename}" OWNER TO "${user}"`,
            );
          target.username = user;
          target.password = password;
          const makeWorld = async (roleKey: string) => {
            const pool = new Pool({
              connectionString: target.toString(),
              options: `-c lantern.workflow_role=${roleKey}`,
              max: 3,
            });
            pools.push(pool);
            const world = await createWorld({ roleKey, pool });
            worlds.push(world);
            return { pool, world };
          };
          const director = await makeWorld("director");
          const researcher = await makeWorld("researcher");
          const createRun = async (
            world: Awaited<ReturnType<typeof createWorld>>,
          ) => {
            const result = await world.events.create(null, {
              eventType: "run_created",
              specVersion: 8,
              eventData: {
                deploymentId: "test",
                workflowName: "workflow//fixture",
                input: [],
                executionContext: {},
              },
            });
            return result.run.runId;
          };
          const a = await createRun(director.world);
          const b = await createRun(researcher.world);
          await director.world.streams.write(
            a,
            "private-stream",
            Buffer.from("owned fixture"),
          );
          await director.world.streams.close(a, "private-stream");
          expect(await director.world.streams.list(a)).toEqual([
            "private-stream",
          ]);
          expect(await researcher.world.streams.list(a)).toEqual([]);
          await expect(
            researcher.world.streams.write(
              a,
              "private-stream",
              Buffer.from("foreign fixture"),
            ),
          ).rejects.toMatchObject({ code: "42501" });
          expect(
            (await director.world.runs.list()).data.map((run) => run.runId),
          ).toEqual([a]);
          expect(
            (await researcher.world.runs.list()).data.map((run) => run.runId),
          ).toEqual([b]);
          await expect(director.world.runs.get(b)).rejects.toThrow();
          expect(await director.world.runs.getMany!([a, b])).toEqual([
            expect.objectContaining({ runId: a }),
            null,
          ]);
          await expect(
            director.pool.query(
              `INSERT INTO workflow.workflow_events (run_id,id,type,payload) VALUES ($1,'foreign-event','noop','{}')`,
              [b],
            ),
          ).rejects.toMatchObject({ code: "42501" });
          await expect(
            director.pool.query(
              `UPDATE workflow.workflow_runs SET lantern_role_key='researcher' WHERE id=$1`,
              [a],
            ),
          ).rejects.toMatchObject({ code: "42501" });
          await director.pool.query(
            `INSERT INTO workflow.workflow_rate_limits (scope, key) VALUES ('lantern_eve_director_', 'owned')`,
          );
          expect(
            (
              await researcher.pool.query(
                "SELECT key FROM workflow.workflow_rate_limits",
              )
            ).rows,
          ).toEqual([]);
          await expect(
            researcher.pool.query(
              `INSERT INTO workflow.workflow_lock_keys (scope, key, state) VALUES ('lantern_eve_director_', 'foreign', '{}')`,
            ),
          ).rejects.toMatchObject({ code: "42501" });
          await expect(
            director.pool.query(
              `INSERT INTO workflow.workflow_run_delivery_leases (run_id, owner_job_id) VALUES ($1, 1)`,
              [b],
            ),
          ).rejects.toMatchObject({ code: "42501" });
          const queued = vi.spyOn(director.world, "queue");
          await Promise.all([director.world.start(), director.world.start()]);
          expect(queued.mock.calls.map(([topic]) => topic)).toEqual([
            namespace
              ? "__lanternfixture_wkf_workflow_workflow//fixture"
              : "__wkf_workflow_workflow//fixture",
          ]);
          queued.mockRestore();
          expect(
            (await sql`select payload from graphile_worker._private_jobs`).map(
              (row) =>
                JSON.parse(
                  Buffer.from(
                    (row.payload as { data: string }).data,
                    "base64",
                  ).toString(),
                ) as unknown,
            ),
          ).toEqual([{ runId: a }]);
          await director.world.close?.();
          expect((await director.pool.query("select 1 as alive")).rows).toEqual(
            [{ alive: 1 }],
          );
          // New instance, same durable role ownership and original run identity.
          const restarted = await makeWorld("director");
          await restarted.world.start();
          const jobs =
            await sql`select payload from graphile_worker._private_jobs`;
          expect(jobs.length).toBeGreaterThan(0);
          expect(
            jobs.map(
              (row) =>
                JSON.parse(
                  Buffer.from(
                    (row.payload as { data: string }).data,
                    "base64",
                  ).toString(),
                ) as unknown,
            ),
          ).toEqual(expect.arrayContaining([{ runId: a }]));
          expect(
            jobs.every((row) =>
              Buffer.from((row.payload as { data: string }).data, "base64")
                .toString()
                .includes(a),
            ),
          ).toBe(true);
          expect(
            await sql`select id, lantern_role_key from workflow.workflow_runs order by id`,
          ).toEqual([
            { id: a, lantern_role_key: "director" },
            { id: b, lantern_role_key: "researcher" },
          ]);
          // Real owned pools and upstream queue resources must outlive recovery,
          // even when close races a blocked database scan or startup later fails.
          const assertOwnedDrain = async (roleKey: string, fails = false) => {
            const owned = await createWorld({
              roleKey,
              databaseUrl: target.toString(),
            });
            worlds.push(owned);
            let enter!: () => void;
            let release!: () => void;
            const entered = new Promise<void>((resolve) => {
              enter = resolve;
            });
            const gate = new Promise<void>((resolve) => {
              release = resolve;
            });
            const list = owned.runs.list.bind(owned.runs);
            const scan = vi
              .spyOn(owned.runs, "list")
              .mockImplementationOnce(async (options) => {
                enter();
                await gate;
                return list(options);
              });
            const outcome = owned.start().then(
              () => "recovered",
              () => "refused",
            );
            try {
              await entered;
              const shutdown = owned.close!();
              expect(owned.close!()).toBe(shutdown);
              let closed = false;
              const completed = shutdown.then(() => {
                closed = true;
              });
              await new Promise<void>((resolve) => setImmediate(resolve));
              expect(closed).toBe(false);
              release();
              expect(await outcome).toBe(fails ? "refused" : "recovered");
              await completed;
              const scans = scan.mock.calls.length;
              await expect(owned.start()).rejects.toThrow("closing or closed");
              expect(scan.mock.calls.length).toBe(scans);
              scan.mockRestore();
              await expect(owned.runs.list()).rejects.toMatchObject({
                cause: {
                  message: "Cannot use a pool after calling end on the pool",
                },
              });
            } finally {
              release();
              scan.mockRestore();
            }
          };
          await assertOwnedDrain("director");
          // Load the actual adapter via Eve's installed SDK world-module loader.
          const require = createRequire(
            new URL(
              "../../../apps/eve-marketing-team/package.json",
              import.meta.url,
            ),
          );
          const runtime = pathToFileURL(
            join(
              dirname(require.resolve("eve/package.json")),
              "dist/src/hosts/workflow/world.js",
            ),
          ).href;
          const loaded = await promisify(execFile)(
            process.execPath,
            [
              "--input-type=module",
              "-e",
              `const {getWorld} = await import(${JSON.stringify(runtime)}); const world = await getWorld();
           process.stdout.write(JSON.stringify((await world.runs.list()).data.map(r=>r.runId)) + '\\n'); await world.close();`,
            ],
            {
              env: {
                PATH: process.env.PATH,
                DATABASE_URL: target.toString(),
                LANTERN_EVE_ROLE: "director",
                WORKFLOW_TARGET_WORLD: "@lantern/eve-world",
              },
              cwd: fileURLToPath(
                new URL("../../../apps/eve-marketing-team", import.meta.url),
              ),
              timeout: 20_000,
            },
          );
          expect(loaded.stdout.trim().split("\n").at(-1)).toBe(
            JSON.stringify([a]),
          );
          // Existing world instances must propagate queue faults, not silently pass.
          await sql.unsafe(
            `REVOKE INSERT ON graphile_worker._private_tasks FROM "${user}"`,
          );
          await expect(researcher.world.start()).rejects.toThrow(
            "Role recovery refused",
          );
          await assertOwnedDrain("researcher", true);
          await sql.unsafe(
            `GRANT INSERT ON graphile_worker._private_tasks TO "${user}"`,
          );
          await expect(
            createWorld({
              roleKey: "director",
              databaseUrl: new URL(url).toString(),
            }),
          ).rejects.toThrow("initialization refused");
          await admin.unsafe(`ALTER ROLE "${user}" BYPASSRLS`);
          await expect(
            createWorld({ roleKey: "director", pool: director.pool }),
          ).rejects.toThrow("initialization refused");
          await admin.unsafe(`ALTER ROLE "${user}" NOBYPASSRLS`);
          await sql`alter table workflow.workflow_runs drop constraint workflow_runs_lantern_role_key_check`;
          await expect(
            createWorld({ roleKey: "director", pool: director.pool }),
          ).rejects.toThrow("initialization refused");
          // Re-preparation restores the canonical constraint on owned state.
          const maintenance = new URL(target);
          maintenance.username = new URL(url).username;
          maintenance.password = new URL(url).password;
          await prepareEveWorkflow(maintenance.toString(), {
            roleIsolation: true,
          });
          const repaired = await createWorld({
            roleKey: "director",
            pool: director.pool,
          });
          await repaired.close?.();
          await sql`alter table workflow.workflow_runs alter column lantern_role_key set default 'researcher'`;
          await sql`alter table workflow.workflow_runs alter column lantern_role_key drop not null`;
          await expect(
            createWorld({ roleKey: "director", pool: director.pool }),
          ).rejects.toThrow("initialization refused");
          await prepareEveWorkflow(maintenance.toString(), {
            roleIsolation: true,
          });
          expect(
            await sql`select a.attnotnull as required, pg_get_expr(d.adbin, d.adrelid) as expression
          from pg_attribute a join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
          where a.attrelid = 'workflow.workflow_runs'::regclass and a.attname = 'lantern_role_key'`,
          ).toEqual([
            {
              required: true,
              expression:
                "current_setting('lantern.workflow_role'::text, true)",
            },
          ]);
          const restored = await createWorld({
            roleKey: "director",
            pool: director.pool,
          });
          await restored.close?.();
          await sql`alter policy lantern_role_scope on workflow.workflow_runs using (true)`;
          await expect(
            createWorld({ roleKey: "director", pool: director.pool }),
          ).rejects.toThrow("initialization refused");
        } finally {
          for (const world of worlds) await world.close?.();
          for (const pool of pools) await pool.end();
          await sql.end({ timeout: 5 });
          await admin.unsafe(`DROP DATABASE "${name}"`);
          await admin.unsafe(`DROP ROLE IF EXISTS "${user}"`);
          await admin.end({ timeout: 5 });
          vi.unstubAllEnvs();
        }
      },
      90_000,
    );
  },
);
