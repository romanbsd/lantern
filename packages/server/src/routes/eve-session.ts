import type { Request, Response } from "express";
import type { EveRunBinding } from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";

export type EveSessionLookup = {
  lookupBinding(sessionId: string): Promise<EveRunBinding | null>;
  logger?: LanternLogger;
};

export async function requireActiveEveSession(
  request: Request,
  response: Response,
  options: EveSessionLookup,
  requiredToolGrant: string,
): Promise<{ sessionId: string; binding: EveRunBinding } | null> {
  const sessionId = request.header("x-eve-session-id")?.trim() ?? "";
  if (!sessionId || sessionId.length > 500) {
    options.logger?.warn(
      {
        eventType: "eve.session.rejected",
        reasonCode: "missing_or_invalid_session_id",
        requiredToolGrant,
        method: request.method,
        path: request.path,
      },
      "Rejected Eve tool call without a valid session id",
    );
    response.status(401).json({ error: "unauthorized" });
    return null;
  }
  const binding = await options.lookupBinding(sessionId);
  if (
    binding?.status !== "active" ||
    !binding.toolGrants.includes(requiredToolGrant)
  ) {
    options.logger?.warn(
      {
        eventType: "eve.session.rejected",
        reasonCode:
          binding === null
            ? "unknown_session"
            : binding.status !== "active"
              ? "inactive_session"
              : "missing_tool_grant",
        requiredToolGrant,
        applicationId: binding?.applicationId,
        agentId: binding?.agentId,
        method: request.method,
        path: request.path,
      },
      "Rejected Eve tool call for an inactive or unauthorized session",
    );
    response.status(403).json({ error: "forbidden" });
    return null;
  }
  return { sessionId, binding };
}
