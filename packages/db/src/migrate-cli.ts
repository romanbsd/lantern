import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import postgres from "postgres";
import { applyMigrations } from "./migrations.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const defaultDirectory = fileURLToPath(
  new URL("../migrations", import.meta.url),
);
const migrationDirectory = resolve(
  process.env.LANTERN_MIGRATIONS_DIR ?? defaultDirectory,
);
const sql = postgres(databaseUrl, { max: 1, prepare: false });
try {
  const applied = await applyMigrations(sql, migrationDirectory);
  process.stdout.write(
    `${applied.length === 0 ? "No migrations pending" : `Applied: ${applied.join(", ")}`}\n`,
  );
} finally {
  await sql.end({ timeout: 5 });
}
