import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import postgres from "postgres";
import { Pool } from "pg";
import { resolveSecret } from "@lantern/config";
import { createMnemon } from "@romanbsd/mnemon-core";
import { applyMigrations } from "./migrations.js";

const databaseUrl = resolveSecret(process.env, {
  name: "DATABASE_URL",
}).reveal();
const defaultDirectory = fileURLToPath(
  new URL("../migrations", import.meta.url),
);
const migrationDirectory = resolve(
  process.env.LANTERN_MIGRATIONS_DIR ?? defaultDirectory,
);
const sql = postgres(databaseUrl, { max: 1, prepare: false });
try {
  const applied = await applyMigrations(sql, migrationDirectory);
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const mnemon = createMnemon({
      pool,
      schema: process.env.LANTERN_MNEMON_SCHEMA ?? "mnemon_lantern",
      // Only the migration identity may bypass RLS.
      allowRlsBypass: true,
    });
    await mnemon.initialize();
    await mnemon.close();
  } finally {
    await pool.end();
  }
  process.stdout.write(
    `${applied.length === 0 ? "No migrations pending" : `Applied: ${applied.join(", ")}`}\n`,
  );
} finally {
  await sql.end({ timeout: 5 });
}
