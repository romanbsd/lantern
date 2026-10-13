import {
  eveFleetEndpoint,
  eveFleetHealthUrl,
  eveFleetServiceName,
  type EveFleetAgent,
} from "@lantern/contracts";
import { stringify as stringifyToml } from "smol-toml";

export type EveFleetRenderPaths = {
  /** Absolute path written into generated TOML `run` commands. */
  startWorkerScript: string;
  /** Shared env file referenced by every service (no secret values inline). */
  fleetEnvFile: string;
  /** Directory containing per-worker secrets files named `<key>.env`. */
  workerSecretsDir: string;
};

export type EveFleetRenderedConfig = {
  workersToml: string;
  endpointsJson: string;
  agentHostsJson: string;
};

export function validateEveFleetAgents(
  agents: readonly EveFleetAgent[],
): string[] {
  const errors: string[] = [];
  const ports = new Map<number, string>();
  const keys = new Set<string>();
  for (const agent of agents) {
    if (keys.has(agent.key)) {
      errors.push(`Duplicate agent key: ${agent.key}`);
    }
    keys.add(agent.key);
    const owner = ports.get(agent.port);
    if (owner) {
      errors.push(
        `Duplicate port ${String(agent.port)}: ${owner} and ${agent.key}`,
      );
    } else {
      ports.set(agent.port, agent.key);
    }
    if (!agent.workerPath.startsWith("/")) {
      errors.push(`workerPath for ${agent.key} must be absolute`);
    }
  }
  return errors;
}

/**
 * Deterministic RunWisp + endpoint map generation from desired fleet state.
 * Secret values are never interpolated — only file path references.
 * Validates the full fleet (including disabled) before rendering enabled services.
 */
export function renderEveFleetConfig(
  agents: readonly EveFleetAgent[],
  paths: EveFleetRenderPaths,
): EveFleetRenderedConfig {
  const validationErrors = validateEveFleetAgents(agents);
  if (validationErrors.length > 0) {
    throw new Error(validationErrors.join("; "));
  }

  const enabled = [...agents]
    .filter((agent) => agent.enabled && agent.archivedAt === null)
    .sort((left, right) => left.key.localeCompare(right.key));

  const services: Record<string, Record<string, unknown>> = {};
  const endpoints: Record<string, { url: string; health: string }> = {};
  const agentHosts: Record<string, string> = {};

  for (const agent of enabled) {
    const serviceName = eveFleetServiceName(agent.key);
    services[serviceName] = {
      description: `Eve worker: ${agent.key}`,
      group: "Eve",
      working_dir: agent.workerPath,
      // Replace RunWisp's command shell too; launcher exec alone leaves an
      // intermediary that can finish before the worker drains on SIGTERM.
      run: `exec '${paths.startWorkerScript.replaceAll("'", "'\\''")}' ${agent.key} ${String(agent.port)}`,
      env_file: paths.fleetEnvFile,
      secrets_file: `${paths.workerSecretsDir}/${agent.key}.env`,
      autostart: true,
      healthy_after: "15s",
      graceful_stop: "15s",
      restart_delay: "2s",
      restart_backoff: "exponential",
      restart_attempts: 5,
      keep_runs: 100,
      keep_for: "14d",
    };
    endpoints[agent.key] = {
      url: eveFleetEndpoint(agent.port),
      health: eveFleetHealthUrl(agent.port),
    };
    agentHosts[agent.key] = eveFleetEndpoint(agent.port);
  }

  const workersToml = `${stringifyToml({ services }).trimEnd()}\n`;
  const endpointsJson = `${JSON.stringify(endpoints, null, 2)}\n`;
  const agentHostsJson = `${JSON.stringify(agentHosts, null, 2)}\n`;
  return { workersToml, endpointsJson, agentHostsJson };
}
