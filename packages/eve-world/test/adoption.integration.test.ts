import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { prepareEveWorkflow } from "../../../scripts/prepare-eve-workflow.mjs";

const url = databaseUrlForTests();
describe.skipIf(!url)("Workflow isolation adoption", () => {
  it.each([
    "unowned-state",
    "unowned-retention",
    "unknown-policy",
    "unknown-role-check",
    "unexpected-role-type",
  ])(
    "refuses %s atomically",
    async (kind) => {
      if (!url) throw new Error("Guarded database required");
      const name = `lantern_world_test_${randomBytes(6).toString("hex")}`;
      const admin = postgres(url, { max: 1, prepare: false });
      await admin.unsafe(`CREATE DATABASE "${name}"`);
      const target = new URL(url);
      target.pathname = `/${name}`;
      const sql = postgres(target.toString(), { max: 1, prepare: false });
      try {
        await prepareEveWorkflow(target.toString());
        const installed =
          kind === "unowned-retention" ||
          kind === "unknown-role-check" ||
          kind === "unexpected-role-type";
        if (installed)
          await prepareEveWorkflow(target.toString(), { roleIsolation: true });
        const before =
          await sql`select to_regclass('workflow.lantern_role_isolation') as marker`;
        const manifest = installed
          ? await sql`select manifest from workflow.lantern_role_isolation`
          : [];
        if (kind === "unowned-state")
          await sql`insert into workflow.workflow_runs (id, deployment_id, status, name) values ('unowned-legacy-state','legacy','pending','workflow//legacy')`;
        else if (kind === "unowned-retention") {
          // Simulate a version-1 manifest and a newly upgraded, populated table.
          await sql`alter table workflow.workflow_swept_runs drop column lantern_role_key cascade`;
          await sql`insert into workflow.workflow_swept_runs (run_id) values ('unowned-retention')`;
        } else if (kind === "unknown-policy")
          await sql`create policy foreign_policy on workflow.workflow_runs using (true)`;
        else if (kind === "unknown-role-check")
          await sql`alter table workflow.workflow_runs add constraint foreign_role_check check (lantern_role_key <> 'director')`;
        else {
          await sql`drop policy lantern_role_scope on workflow.workflow_runs`;
          await sql`alter table workflow.workflow_runs alter column lantern_role_key type varchar`;
        }
        await expect(
          prepareEveWorkflow(target.toString(), { roleIsolation: true }),
        ).rejects.toMatchObject({ code: "WORKFLOW_ISOLATION_REFUSED" });
        expect(
          await sql`select to_regclass('workflow.lantern_role_isolation') as marker`,
        ).toEqual(before);
        if (installed)
          expect(
            await sql`select manifest from workflow.lantern_role_isolation`,
          ).toEqual(manifest);
        if (kind === "unowned-state")
          expect(await sql`select id from workflow.workflow_runs`).toEqual([
            { id: "unowned-legacy-state" },
          ]);
        else if (kind === "unowned-retention") {
          expect(
            await sql`select run_id from workflow.workflow_swept_runs`,
          ).toEqual([{ run_id: "unowned-retention" }]);
          expect(
            await sql`select attname from pg_attribute
            where attrelid='workflow.workflow_swept_runs'::regclass
              and attname='lantern_role_key' and not attisdropped`,
          ).toEqual([]);
        } else if (kind === "unknown-policy")
          expect(
            await sql`select policyname from pg_policies where schemaname='workflow'`,
          ).toEqual([{ policyname: "foreign_policy" }]);
        else if (kind === "unknown-role-check")
          expect(
            await sql`select conname from pg_constraint where conrelid='workflow.workflow_runs'::regclass and conname='foreign_role_check'`,
          ).toEqual([{ conname: "foreign_role_check" }]);
        else
          expect(
            await sql`select format_type(atttypid, atttypmod) as type from pg_attribute where attrelid='workflow.workflow_runs'::regclass and attname='lantern_role_key'`,
          ).toEqual([{ type: "character varying" }]);
      } finally {
        await sql.end({ timeout: 5 });
        await admin.unsafe(`DROP DATABASE "${name}"`);
        await admin.end({ timeout: 5 });
      }
    },
    90_000,
  );
});
