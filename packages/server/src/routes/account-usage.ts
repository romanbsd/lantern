import { Router } from "express";
import type { LanternAuth } from "../auth.js";
import { resolveSession } from "../auth.js";
import type { AccountUsageService } from "../account-usage-service.js";
import { AccountUsageQueryError } from "../account-usage-service.js";
import { AccountUsageNotFoundError } from "@lantern/db";

export function createAccountUsageRouter(input: {
  auth?: LanternAuth;
  service: AccountUsageService;
}): Router {
  const router = Router();
  router.get("/", async (request, response) => {
    if (!input.auth)
      return response.status(503).json({ error: "unauthorized" });
    const session = await resolveSession(input.auth, request);
    if (!session) return response.status(401).json({ error: "unauthorized" });
    try {
      return response.json(
        await input.service.getUsage(session.user.id, request.query),
      );
    } catch (error) {
      if (error instanceof AccountUsageNotFoundError)
        return response.status(404).json({ error: "not_found" });
      if (error instanceof AccountUsageQueryError)
        return response.status(400).json({ error: "invalid_request" });
      throw error;
    }
  });
  return router;
}
