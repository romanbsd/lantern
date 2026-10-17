import { randomBytes } from "node:crypto";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { applyMigrations } from "../src/migrations.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("Mastodon settlement migration upgrade", () => {
    it("requires enabled disposable PostgreSQL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_settlement_upgrade_${randomBytes(6).toString("hex")}`;
  const directory = fileURLToPath(new URL("../migrations/", import.meta.url));
  let sql: ReturnType<typeof postgres> | undefined;
  let stagedMigrations: string | undefined;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA "${schema}"`);
    await sql.unsafe(`SET search_path TO "${schema}", public`);
    stagedMigrations = await mkdtemp(
      join(tmpdir(), "lantern-settlement-upgrade-"),
    );
    for (const name of await readdir(directory)) {
      if (/^\d+_[a-z0-9_-]+\.sql$/.test(name) && name < "0086_")
        await copyFile(join(directory, name), join(stagedMigrations, name));
    }
    await applyMigrations(sql, stagedMigrations);
    // Replays 85 historical migrations in separate transactions on Docker;
    // this is fixture setup, not a production performance assertion.
  }, 30_000);

  afterAll(async () => {
    try {
      if (sql) {
        try {
          await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        } finally {
          await sql.end({ timeout: 5 });
        }
      }
    } finally {
      if (stagedMigrations)
        await rm(stagedMigrations, { recursive: true, force: true });
    }
  }, 30_000);

  it("upgrades applied 0085 without rewriting checksums and removes the competing guard", async () => {
    if (!sql) throw new Error("PostgreSQL fixture was not initialized");
    const historical = await sql`
      SELECT filename, sha256 FROM lantern_schema_migrations ORDER BY filename
    `;
    expect(historical.at(-1)?.filename).toBe(
      "0085_mastodon_invocation_settlement.sql",
    );
    expect(
      await sql`SELECT to_regprocedure('validate_mastodon_invocation_settlement()')::text AS name`,
    ).toEqual([{ name: "validate_mastodon_invocation_settlement()" }]);

    const pending = (await readdir(directory))
      .filter((name) => /^\d+_[a-z0-9_-]+\.sql$/.test(name) && name >= "0086_")
      .sort();
    expect(await applyMigrations(sql, directory)).toEqual(pending);
    expect(await applyMigrations(sql, directory)).toEqual([]);
    expect(
      await sql`SELECT filename, sha256 FROM lantern_schema_migrations
      WHERE filename < '0086_' ORDER BY filename`,
    ).toEqual(historical);
    expect(
      await sql`SELECT to_regprocedure('validate_mastodon_invocation_settlement()')::text AS name`,
    ).toEqual([{ name: null }]);
    expect(
      await sql`SELECT tgname FROM pg_trigger
      WHERE tgrelid='mastodon_dispatch_checkpoints'::regclass AND NOT tgisinternal
      ORDER BY tgname`,
    ).toEqual([
      { tgname: "mastodon_dispatch_immutable" },
      { tgname: "mastodon_dispatch_no_truncate" },
    ]);
  });
}
