import type { Request, Response } from "express";
import type { EveRunBinding } from "@lantern/contracts";

export type EveSessionLookup = {
  lookupBinding(sessionId: string): Promise<EveRunBinding | null>;
};

export async function requireActiveEveSession(
  request: Request,
  response: Response,
  options: EveSessionLookup,
  requiredToolGrant: string,
): Promise<{ sessionId: string; binding: EveRunBinding } | null> {
  const sessionId = request.header("x-eve-session-id")?.trim() ?? "";
  if (!sessionId || sessionId.length > 500) {
    response.status(401).json({ error: "unauthorized" });
    return null;
  }
  const binding = await options.lookupBinding(sessionId);
  if (
    binding?.status !== "active" ||
    !binding.toolGrants.includes(requiredToolGrant)
  ) {
    response.status(403).json({ error: "forbidden" });
    return null;
  }
  return { sessionId, binding };
}
