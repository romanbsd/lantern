import { Router, type Request, type Response } from "express";
import { ApplicationIdSchema } from "@lantern/contracts";
import {
  AccountApplicationConflictError,
  AccountApplicationNotEditableError,
  AccountApplicationNotFoundError,
  AccountApplicationWorkspaceMissingError,
} from "@lantern/db";
import type { LanternAuth } from "../auth.js";
import { resolveSession } from "../auth.js";
import type { AccountApplicationService } from "../account-application-service.js";
import { requireTrustedOrigin } from "../http.js";

export function createAccountApplicationsRouter(input: {
  auth?: LanternAuth;
  service: AccountApplicationService;
  trustedOrigins: readonly string[];
}): Router {
  const router = Router();
  const account = async (request: Request) => {
    if (!input.auth) return null;
    return resolveSession(input.auth, request);
  };

  router.get("/", async (request, response) => {
    const session = await account(request);
    if (!session)
      return response
        .status(input.auth ? 401 : 503)
        .json({ error: "unauthorized" });
    return response.json({
      applications: await input.service.list(session.user.id),
    });
  });
  router.post(
    "/",
    requireTrustedOrigin(input.trustedOrigins),
    async (request, response) => {
      const session = await account(request);
      if (!session)
        return response
          .status(input.auth ? 401 : 503)
          .json({ error: "unauthorized" });
      try {
        const result = await input.service.create(
          session.user.id,
          request.body,
        );
        return response.status(result.replayed ? 200 : 201).json(result);
      } catch (error) {
        return respondAccountError(error, response);
      }
    },
  );
  router.get("/:applicationId", async (request, response) => {
    const session = await account(request);
    if (!session)
      return response
        .status(input.auth ? 401 : 503)
        .json({ error: "unauthorized" });
    try {
      const id = ApplicationIdSchema.parse(request.params.applicationId);
      return response.json({
        application: await input.service.get(session.user.id, id),
      });
    } catch (error) {
      return respondAccountError(error, response);
    }
  });
  router.patch(
    "/:applicationId",
    requireTrustedOrigin(input.trustedOrigins),
    async (request, response) => {
      const session = await account(request);
      if (!session)
        return response
          .status(input.auth ? 401 : 503)
          .json({ error: "unauthorized" });
      try {
        const id = ApplicationIdSchema.parse(request.params.applicationId);
        return response.json({
          application: await input.service.updateSummary(
            session.user.id,
            id,
            request.body,
          ),
        });
      } catch (error) {
        return respondAccountError(error, response);
      }
    },
  );
  return router;
}

function respondAccountError(error: unknown, response: Response) {
  if (
    error instanceof AccountApplicationNotFoundError ||
    error instanceof AccountApplicationWorkspaceMissingError
  )
    return response.status(404).json({ error: "not_found" });
  if (error instanceof AccountApplicationConflictError)
    return response.status(409).json({ error: "conflict" });
  if (error instanceof AccountApplicationNotEditableError)
    return response.status(409).json({ error: "not_editable" });
  if (error instanceof Error && "issues" in error)
    return response.status(400).json({ error: "invalid_request" });
  throw error;
}
