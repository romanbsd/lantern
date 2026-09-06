import { resolveSecret } from "@lantern/config";
import { createDatabaseClient, PostgresEveFleetStore } from "@lantern/db";
import {
  DEFAULT_EVE_FLEET_RECONCILE_PATHS,
  defaultEveFleetReconcilePaths,
  RunWispUnixClient,
  type EveFleetReconcilePaths,
} from "@lantern/runwisp";

export type EveFleetCliPaths = EveFleetReconcilePaths;

/** Production path defaults shared with @lantern/runwisp. */
export const DEFAULT_PATHS: EveFleetCliPaths =
  DEFAULT_EVE_FLEET_RECONCILE_PATHS;

export type EveFleetContext = {
  store: PostgresEveFleetStore;
  client: RunWispUnixClient;
  paths: EveFleetCliPaths;
  close: () => Promise<void>;
};

/**
 * Build the shared runtime context from environment.
 * Callers must call `close()` when done to release DB connections.
 */
export function buildContext(
  env: NodeJS.ProcessEnv = process.env,
  pathsOverride?: Partial<EveFleetCliPaths>,
): EveFleetContext {
  const databaseUrl = resolveSecret(env, {
    name: "LANTERN_DATABASE_URL",
    minLength: 10,
  });

  const socketPath = env.LANTERN_RUNWISP_SOCKET ?? "/run/lantern/runwisp.sock";

  const db = createDatabaseClient(databaseUrl.reveal());
  const store = new PostgresEveFleetStore(db.sql);
  const client = new RunWispUnixClient({ socketPath });
  const paths = defaultEveFleetReconcilePaths(env, pathsOverride);

  return {
    store,
    client,
    paths,
    close: db.close,
  };
}
