import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { prepareEveWorkflow } from "../../../scripts/prepare-eve-workflow.mjs";

const url = databaseUrlForTests();
describe.skipIf(!url)("Workflow isolation adoption", () => {
  it.each(["unowned-state", "unknown-policy"])(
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
        if (kind === "unowned-state")
          await sql`insert into workflow.workflow_runs (id, deployment_id, status, name) values ('unowned-legacy-state','legacy','pending','workflow//legacy')`;
        else
          await sql`create policy foreign_policy on workflow.workflow_runs using (true)`;
        await expect(
          prepareEveWorkflow(target.toString(), { roleIsolation: true }),
        ).rejects.toThrow("bootstrap failed");
        expect(
          await sql`select to_regclass('workflow.lantern_role_isolation') as marker`,
        ).toEqual([{ marker: null }]);
        if (kind === "unowned-state")
          expect(await sql`select id from workflow.workflow_runs`).toEqual([
            { id: "unowned-legacy-state" },
          ]);
        else
          expect(
            await sql`select policyname from pg_policies where schemaname='workflow'`,
          ).toEqual([{ policyname: "foreign_policy" }]);
      } finally {
        await sql.end({ timeout: 5 });
        await admin.unsafe(`DROP DATABASE "${name}"`);
        await admin.end({ timeout: 5 });
      }
    },
    90_000,
  );
});
