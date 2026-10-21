import { Router } from "express";
import type { LanternAuth } from "../auth.js";
import { resolveSession } from "../auth.js";
import type { AccountAccessService } from "../account-access-service.js";
import { requireTrustedOrigin } from "../http.js";

export function createAccountWorkspaceRouter(input: {
  auth: LanternAuth;
  service: AccountAccessService;
  trustedOrigins: readonly string[];
}): Router {
  const router = Router();
  router.get("/", async (request, response) => {
    const session = await resolveSession(input.auth, request);
    if (!session) return response.status(401).json({ error: "unauthorized" });
    return response.json({
      workspace: await input.service.getWorkspace(session.user.id),
    });
  });
  router.post(
    "/",
    requireTrustedOrigin(input.trustedOrigins, []),
    async (request, response) => {
      const session = await resolveSession(input.auth, request);
      if (!session) return response.status(401).json({ error: "unauthorized" });
      if (!isEmptyObject(request.body))
        return response.status(400).json({ error: "invalid_request" });
      const result = await input.service.provisionWorkspace(session.user.id);
      return response.status(result.created ? 201 : 200).json(result);
    },
  );
  return router;
}

function isEmptyObject(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
  );
}
