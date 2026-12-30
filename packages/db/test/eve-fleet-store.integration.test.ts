import { EveFleetAgentKeySchema } from "@lantern/contracts";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgresEveFleetStore } from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("Eve fleet store PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_eve_fleet_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  let sql: ReturnType<typeof postgres>;
  let store: PostgresEveFleetStore;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const source = readdirSync(new URL("../migrations/", import.meta.url))
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) =>
        readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"),
      )
      .join("\n");
    await sql.unsafe("SELECT pg_advisory_lock(724651988)");
    try {
      await sql.unsafe(source);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651988)");
    }
    store = new PostgresEveFleetStore(sql);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("advances applied_revision per agent on divergent desired revisions", async () => {
    await sql`
      UPDATE eve_fleet_agents SET desired_revision = 5, applied_revision = 4
       WHERE key = 'director'`;
    await sql`
      UPDATE eve_fleet_agents SET desired_revision = 2, applied_revision = 1
       WHERE key = 'researcher'`;

    await store.recordReconcileResult({
      status: "applied",
      error: null,
      applied: true,
      agents: [
        { key: EveFleetAgentKeySchema.parse("director"), desiredRevision: 5 },
        { key: EveFleetAgentKeySchema.parse("researcher"), desiredRevision: 2 },
      ],
    });

    await expect(store.get("director")).resolves.toMatchObject({
      desiredRevision: 5,
      appliedRevision: 5,
      lastReconcileStatus: "applied",
      createdAt: expect.stringMatching(/Z$/),
      updatedAt: expect.stringMatching(/Z$/),
    });
    await expect(store.get("researcher")).resolves.toMatchObject({
      desiredRevision: 2,
      appliedRevision: 2,
      lastReconcileStatus: "applied",
    });
  });

  it("never marks a newer desired state applied (stale guard)", async () => {
    await sql`
      UPDATE eve_fleet_agents SET desired_revision = 7, applied_revision = 6
       WHERE key = 'director'`;

    // The reconcile snapshot was taken against desired revision 5; the desired
    // state moved to 7 afterward, so applied_revision must not advance.
    await store.recordReconcileResult({
      status: "applied",
      error: null,
      applied: true,
      agents: [
        { key: EveFleetAgentKeySchema.parse("director"), desiredRevision: 5 },
      ],
    });

    await expect(store.get("director")).resolves.toMatchObject({
      desiredRevision: 7,
      appliedRevision: 6,
    });
  });
}
