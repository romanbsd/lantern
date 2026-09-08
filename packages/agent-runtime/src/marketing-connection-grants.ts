import {
  unifapiProvider,
  unifapiPublicDataCapability,
  unifapiPublicDataScope,
  unifapiPublicDataTool,
} from "@lantern/contracts";
import type { IntegrationConnectionStore } from "@lantern/db";
import type {
  EveAgentRegistration,
  EveConnectionGrantResolver,
} from "./eve-host.js";

export function createMarketingConnectionGrantResolver(
  connections: Pick<IntegrationConnectionStore, "list">,
): EveConnectionGrantResolver {
  return async (run, agent: EveAgentRegistration) => {
    if (!agent.toolGrants.includes(unifapiPublicDataTool)) return [];
    const visible = await connections.list(run.applicationId);
    return visible
      .filter(
        (connection) =>
          connection.scope === "application" &&
          connection.applicationId === run.applicationId &&
          connection.enabled &&
          connection.provider === unifapiProvider &&
          connection.capabilities.includes(unifapiPublicDataCapability) &&
          connection.grantedScopes.includes(unifapiPublicDataScope) &&
          connection.secretRef !== null,
      )
      .map((connection) => connection.id)
      .sort();
  };
}
