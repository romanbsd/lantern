import {
  createDatabaseClient,
  PostgresDashboardStore,
  type DatabaseClient,
} from "@lantern/db";
import { resolveSecret } from "@lantern/config";

type DashboardResources = {
  database: DatabaseClient;
  store: PostgresDashboardStore;
};

const dashboardGlobal = globalThis as typeof globalThis & {
  lanternDashboardResources?: DashboardResources;
};

export function getLanternDashboardStore(): PostgresDashboardStore {
  if (dashboardGlobal.lanternDashboardResources)
    return dashboardGlobal.lanternDashboardResources.store;

  const databaseUrl = resolveSecret(process.env, {
    name: "LANTERN_DATABASE_URL",
  }).reveal();
  const database = createDatabaseClient(databaseUrl);
  const store = new PostgresDashboardStore(
    database.sql,
    process.env.LANTERN_MNEMON_SCHEMA ?? "mnemon",
  );
  dashboardGlobal.lanternDashboardResources = { database, store };
  return store;
}
