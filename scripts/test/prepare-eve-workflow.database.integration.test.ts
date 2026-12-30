import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Pool } from "pg";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { databaseUrlForTests } from "../../test-support/database-url.js";
import {
  assertPatchedWorkflowPackage,
  prepareEveWorkflow,
} from "../prepare-eve-workflow.mjs";

const url = databaseUrlForTests();
const require = createRequire(
  new URL("../../apps/eve-marketing-team/package.json", import.meta.url),
);
const workflowPackageDirectory = dirname(
  dirname(require.resolve("@workflow/world-postgres")),
);
const loaded: unknown = await import(
  require.resolve("@workflow/world-postgres")
);
const { createWorld } = loaded as {
  createWorld: (configuration: {
    pool: InstanceType<typeof Pool>;
    jobPrefix: string;
    queueConcurrency: number;
    applicationManagedShutdown: boolean;
  }) => { start: () => Promise<void>; close: () => Promise<void> };
};

describe.skipIf(!url)("installed Workflow queue ownership", () => {
  it.each([false, true])(
    "preserves Lantern jobs through bootstrap and startup (legacy staging: %s)",
    async (staging) => {
      if (!url) throw new Error("Guarded disposable database required");
      const admin = postgres(url, { max: 1, prepare: false });
      const name = `lantern_workflow_test_${randomBytes(6).toString("hex")}`;
      const target = new URL(url);
      target.pathname = `/${name}`;
      await admin.unsafe(`CREATE DATABASE "${name}"`);
      const sql = postgres(target.toString(), { max: 1, prepare: false });
      const pool = new Pool({ connectionString: target.toString(), max: 3 });
      const world = createWorld({
        pool,
        jobPrefix: "lantern_ownership_test_",
        queueConcurrency: 1,
        applicationManagedShutdown: true,
      });
      try {
        await sql`create schema pgboss`;
        await sql`create table pgboss.job (name text, data jsonb, singleton_key text, retry_limit integer, state text)`;
        await sql`insert into pgboss.job values ('lantern_foreign_task', '{"marker":"original"}', 'original-request', 3, 'created')`;
        // Concurrent operator preparations must serialize, not race on schema DDL.
        await Promise.all([
          prepareEveWorkflow(target.toString()),
          prepareEveWorkflow(target.toString()),
        ]);
        if (staging) {
          await sql`create table workflow._pgboss_pending_jobs (name text, data jsonb, singleton_key text, retry_limit integer)`;
          await sql`insert into workflow._pgboss_pending_jobs values ('foreign_staging_task', '{"marker":"legacy"}', 'legacy-request', 3)`;
        }
        // The same command operators use, twice: journal replay is safe too.
        await prepareEveWorkflow(target.toString());
        await world.start();
        await world.close();
        expect((await pool.query("select 1 as alive")).rows).toEqual([
          { alive: 1 },
        ]);
        expect(await sql`select * from pgboss.job`).toEqual([
          {
            name: "lantern_foreign_task",
            data: { marker: "original" },
            singleton_key: "original-request",
            retry_limit: 3,
            state: "created",
          },
        ]);
        if (staging)
          expect(
            await sql`select * from workflow._pgboss_pending_jobs`,
          ).toEqual([
            {
              name: "foreign_staging_task",
              data: { marker: "legacy" },
              singleton_key: "legacy-request",
              retry_limit: 3,
            },
          ]);
        expect(
          await sql`select task_identifier from graphile_worker.jobs`,
        ).toEqual([]);
        expect(
          await sql`select count(*)::int as count from workflow_drizzle.workflow_migrations`,
        ).toEqual([{ count: 39 }]);
      } finally {
        await world.close();
        await pool.end();
        await sql.end({ timeout: 5 });
        await admin.unsafe(`DROP DATABASE "${name}"`);
        await admin.end({ timeout: 5 });
      }
    },
    90_000,
  );
  it("preserves a pre-existing staging table when patched migration 0008 runs", async () => {
    if (!url) throw new Error("Guarded disposable database required");
    const admin = postgres(url, { max: 1, prepare: false });
    const name = `lantern_workflow_migration_${randomBytes(6).toString("hex")}`;
    const target = new URL(url);
    target.pathname = `/${name}`;
    await admin.unsafe(`CREATE DATABASE "${name}"`);
    const sql = postgres(target.toString(), { max: 1, prepare: false });
    try {
      await sql`create schema workflow`;
      await sql`create schema pgboss`;
      await sql`create table workflow._pgboss_pending_jobs (name text not null)`;
      await sql`insert into workflow._pgboss_pending_jobs values ('legacy-request')`;
      await sql`create table pgboss.job (name text not null)`;
      await sql`insert into pgboss.job values ('lantern-request')`;
      await assertPatchedWorkflowPackage(workflowPackageDirectory);
      const migration = await readFile(
        join(
          workflowPackageDirectory,
          "src/drizzle/migrations/0008_migrate_pgboss_to_graphile.sql",
        ),
        "utf8",
      );
      await sql.unsafe(migration);
      expect(await sql`select name from workflow._pgboss_pending_jobs`).toEqual(
        [{ name: "legacy-request" }],
      );
      expect(await sql`select name from pgboss.job`).toEqual([
        { name: "lantern-request" },
      ]);
    } finally {
      await sql.end({ timeout: 5 });
      await admin.unsafe(`DROP DATABASE "${name}"`);
      await admin.end({ timeout: 5 });
    }
  });
});
