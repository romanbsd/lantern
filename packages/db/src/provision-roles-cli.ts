import postgres from "postgres";
import { materializeSecretEnvironment } from "@lantern/config";
import { provisionDatabaseRoles } from "./database-roles.js";

const environment = materializeSecretEnvironment(process.env, [
  { name: "DATABASE_URL" },
  { name: "LANTERN_API_DB_PASSWORD", minLength: 16 },
  { name: "LANTERN_WORKER_DB_PASSWORD", minLength: 16 },
  { name: "LANTERN_DASHBOARD_DB_PASSWORD", minLength: 16 },
]);
const databaseUrl = environment.DATABASE_URL;
const apiPassword = environment.LANTERN_API_DB_PASSWORD;
const workerPassword = environment.LANTERN_WORKER_DB_PASSWORD;
const dashboardPassword = environment.LANTERN_DASHBOARD_DB_PASSWORD;
if (!databaseUrl || !apiPassword || !workerPassword || !dashboardPassword) {
  throw new Error("Database role secret resolution failed");
}
const sql = postgres(databaseUrl, { max: 1, prepare: false });
try {
  await provisionDatabaseRoles(
    sql,
    {
      lantern_api: apiPassword,
      lantern_worker: workerPassword,
      lantern_dashboard: dashboardPassword,
    },
    process.env.LANTERN_MNEMON_SCHEMA ?? "mnemon_lantern",
  );
  process.stdout.write("Lantern database roles provisioned\n");
} finally {
  await sql.end({ timeout: 5 });
}
