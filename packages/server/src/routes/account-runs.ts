import { Router, type Request, type Response } from "express";
import {
  AccountResearchNotFoundError,
  AccountResearchRefusedError,
} from "@lantern/db";
import { RunIdempotencyConflictError } from "@lantern/agent-runtime";
import type { LanternLogger } from "@lantern/observability";
import { resolveSession, type LanternAuth } from "../auth.js";
import {
  AccountResearchInputError,
  AccountResearchUnavailableError,
  type AccountRunService,
} from "../account-run-service.js";
import { requireTrustedOrigin } from "../http.js";

export function createAccountRunsRouter(input: {
  auth?: LanternAuth;
  service: AccountRunService;
  trustedOrigins: readonly string[];
  logger: LanternLogger;
}): Router {
  const router = Router();
  const identity = async (request: Request, response: Response) => {
    const session = input.auth
      ? await resolveSession(input.auth, request)
      : null;
    if (session) return session.user.id;
    input.logger.warn(
      {
        eventType: "account.research_unauthorized",
        actor: { kind: "service", id: "account-runs" },
      },
      "Private research request has no authenticated account",
    );
    response.status(input.auth ? 401 : 503).json({ error: "unauthorized" });
    return null;
  };
  router.get("/:applicationId/activity", async (request, response) => {
    const userId = await identity(request, response);
    if (!userId) return;
    try {
      return response.json(
        await input.service.getActivity(
          userId,
          request.params.applicationId,
          request.query,
        ),
      );
    } catch (error) {
      return respond(error, response);
    }
  });
  router.get("/:applicationId/runs/:runId", async (request, response) => {
    const userId = await identity(request, response);
    if (!userId) return;
    try {
      return response.json(
        await input.service.getRun(
          userId,
          request.params.applicationId,
          request.params.runId,
          request.query,
        ),
      );
    } catch (error) {
      return respond(error, response);
    }
  });
  const trustedOrigin = requireTrustedOrigin(input.trustedOrigins);
  router.post(
    "/:applicationId/research",
    trustedOrigin,
    async (request, response) => {
      const userId = await identity(request, response);
      if (!userId) return;
      try {
        const result = await input.service.queueResearch(
          userId,
          request.params.applicationId,
          request.body,
          request.query,
        );
        return response.status(result.replayed ? 200 : 201).json(result);
      } catch (error) {
        return respond(error, response);
      }
    },
  );
  router.post(
    "/:applicationId/runs/:runId/cancel",
    trustedOrigin,
    async (request, response) => {
      const userId = await identity(request, response);
      if (!userId) return;
      try {
        return response.json(
          await input.service.cancel(
            userId,
            request.params.applicationId,
            request.params.runId,
            request.body,
            request.query,
          ),
        );
      } catch (error) {
        return respond(error, response);
      }
    },
  );
  return router;
}

function respond(error: unknown, response: Response) {
  if (error instanceof AccountResearchNotFoundError)
    return response.status(404).json({ error: "not_found" });
  if (error instanceof AccountResearchInputError)
    return response.status(400).json({ error: "invalid_request" });
  if (error instanceof RunIdempotencyConflictError)
    return response.status(409).json({ error: "conflict" });
  if (error instanceof AccountResearchRefusedError)
    return response
      .status(409)
      .json({ error: "research_refused", reason: error.reason });
  if (error instanceof AccountResearchUnavailableError)
    return response.status(503).json({
      error: "queue_unavailable",
      ...(error.cancellationRecorded ? { cancellationRecorded: true } : {}),
    });
  throw error;
}
