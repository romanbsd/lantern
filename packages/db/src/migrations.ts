import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Sql } from "postgres";

export async function applyMigrations(
  sql: Sql,
  migrationDirectory: string,
): Promise<readonly string[]> {
  await sql`
    CREATE TABLE IF NOT EXISTS lantern_schema_migrations (
      filename text PRIMARY KEY,
      sha256 text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  const filenames = (await readdir(migrationDirectory))
    .filter((filename) => /^\d+_[a-z0-9_-]+\.sql$/.test(filename))
    .sort();
  const applied: string[] = [];

  for (const filename of filenames) {
    const source = await readFile(
      resolve(migrationDirectory, filename),
      "utf8",
    );
    const sha256 = createHash("sha256").update(source).digest("hex");
    await sql.begin(async (transaction) => {
      await transaction`SELECT pg_advisory_xact_lock(hashtextextended('lantern:migrations', 0))`;
      const existing = await transaction<Array<{ sha256: string }>>`
        SELECT sha256 FROM lantern_schema_migrations WHERE filename = ${filename}
      `;
      if (existing[0]) {
        if (existing[0].sha256 !== sha256) {
          throw new Error(`Applied migration was modified: ${filename}`);
        }
        return;
      }
      await transaction.unsafe(source);
      await transaction`
        INSERT INTO lantern_schema_migrations (filename, sha256) VALUES (${filename}, ${sha256})
      `;
      applied.push(filename);
    });
  }
  return applied;
}
