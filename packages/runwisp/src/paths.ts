import type { EveFleetRenderPaths } from "./renderConfig.js";

export type EveFleetReconcilePaths = EveFleetRenderPaths & {
  workersTomlPath: string;
  endpointsJsonPath: string;
  agentHostsJsonPath: string;
  runwispConfigPath: string;
  runwispBinary: string;
};

/** Production defaults shared by Lantern server and eve-fleet CLI. */
export const DEFAULT_EVE_FLEET_RECONCILE_PATHS: EveFleetReconcilePaths = {
  startWorkerScript: "/opt/lantern/current/scripts/start-eve-worker",
  fleetEnvFile: "/etc/lantern/eve-fleet.env",
  workerSecretsDir: "/etc/lantern/eve-workers",
  workersTomlPath: "/etc/runwisp/conf.d/eve-workers.toml",
  endpointsJsonPath: "/opt/lantern/current/var/eve-fleet/endpoints.json",
  agentHostsJsonPath: "/opt/lantern/current/var/eve-fleet/agent-hosts.json",
  runwispConfigPath: "/etc/runwisp/runwisp.toml",
  runwispBinary: "runwisp",
};

/**
 * Resolve fleet reconcile paths from environment overrides on top of defaults.
 */
export function defaultEveFleetReconcilePaths(
  env: NodeJS.ProcessEnv = process.env,
  override: Partial<EveFleetReconcilePaths> = {},
): EveFleetReconcilePaths {
  return {
    startWorkerScript:
      env.LANTERN_EVE_START_WORKER ??
      DEFAULT_EVE_FLEET_RECONCILE_PATHS.startWorkerScript,
    fleetEnvFile:
      env.LANTERN_EVE_FLEET_ENV_FILE ??
      DEFAULT_EVE_FLEET_RECONCILE_PATHS.fleetEnvFile,
    workerSecretsDir:
      env.LANTERN_EVE_WORKER_SECRETS_DIR ??
      DEFAULT_EVE_FLEET_RECONCILE_PATHS.workerSecretsDir,
    workersTomlPath:
      env.LANTERN_EVE_WORKERS_TOML ??
      DEFAULT_EVE_FLEET_RECONCILE_PATHS.workersTomlPath,
    endpointsJsonPath:
      env.LANTERN_EVE_ENDPOINTS_JSON ??
      DEFAULT_EVE_FLEET_RECONCILE_PATHS.endpointsJsonPath,
    agentHostsJsonPath:
      env.LANTERN_EVE_AGENT_HOSTS_JSON_FILE ??
      DEFAULT_EVE_FLEET_RECONCILE_PATHS.agentHostsJsonPath,
    runwispConfigPath:
      env.RUNWISP_CONFIG ?? DEFAULT_EVE_FLEET_RECONCILE_PATHS.runwispConfigPath,
    runwispBinary:
      env.LANTERN_RUNWISP_BINARY ??
      DEFAULT_EVE_FLEET_RECONCILE_PATHS.runwispBinary,
    ...override,
  };
}
