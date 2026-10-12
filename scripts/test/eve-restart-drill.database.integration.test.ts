import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { databaseUrlForTests } from "../../test-support/database-url.js";
import { runRestartDrill } from "../eve-restart-drill.mjs";

const url = databaseUrlForTests();
describe.skipIf(!url)("persistent fixture migration ownership", () => {
  it.each(["pgboss", "staging"] as const)(
    "refuses %s migration and preserves its data",
    async (kind) => {
      if (!url) throw new Error("Guarded disposable database required");
      const admin = postgres(url, { max: 1, prepare: false });
      const name = `lantern_eve_guard_test_${randomBytes(6).toString("hex")}`;
      const isolated = new URL(url);
      isolated.pathname = `/${name}`;
      await admin.unsafe(`CREATE DATABASE "${name}"`);
      const sql = postgres(isolated.toString(), { max: 1, prepare: false });
      try {
        if (kind === "pgboss") {
          await sql`create schema pgboss`;
          await sql`create table pgboss.job (name text, data jsonb, singleton_key text, retry_limit integer, state text, marker text not null)`;
          await sql`insert into pgboss.job values ('lantern_task', '{}', 'original-request', 3, 'created', 'lantern-owned-queue')`;
        } else {
          await sql`create schema workflow`;
          await sql`create table workflow._pgboss_pending_jobs (name text, data jsonb, singleton_key text, retry_limit integer, marker text not null)`;
          await sql`insert into workflow._pgboss_pending_jobs values ('lantern_task', '{}', 'original-request', 3, 'unowned-legacy-queue')`;
        }
        const previous = process.env.DATABASE_URL;
        process.env.DATABASE_URL = isolated.toString();
        try {
          await expect(runRestartDrill("control", "postgres")).rejects.toThrow(
            "Refusing PostgreSQL world bootstrap",
          );
        } finally {
          if (previous === undefined) delete process.env.DATABASE_URL;
          else process.env.DATABASE_URL = previous;
        }
        const rows =
          kind === "pgboss"
            ? await sql`select marker from pgboss.job`
            : await sql`select marker from workflow._pgboss_pending_jobs`;
        expect(rows).toEqual([
          {
            marker:
              kind === "pgboss"
                ? "lantern-owned-queue"
                : "unowned-legacy-queue",
          },
        ]);
      } finally {
        await sql.end({ timeout: 5 });
        await admin.unsafe(`DROP DATABASE "${name}"`);
        await admin.end({ timeout: 5 });
      }
    },
  );
});
