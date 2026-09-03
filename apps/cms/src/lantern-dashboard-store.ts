import {
  createDatabaseClient,
  PostgresDashboardStore,
  type DatabaseClient,
} from "@lantern/db";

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

  const databaseUrl = process.env.LANTERN_DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      "LANTERN_DATABASE_URL is required for the Payload operator dashboard",
    );
  }
  const database = createDatabaseClient(databaseUrl);
  const store = new PostgresDashboardStore(
    database.sql,
    process.env.LANTERN_MNEMON_SCHEMA ?? "mnemon",
  );
  dashboardGlobal.lanternDashboardResources = { database, store };
  return store;
}
