import { Router } from "express";
import { z } from "zod";
import { knownCapabilities } from "@lantern/agent-runtime";
import type { OpenSoulTaskStore } from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import {
  authenticateOpenSoulRequest,
  OpenSoulAuthenticationError,
  OpenSoulReplayError,
} from "../opensoul-signature.js";
import type { OpenSoulTaskService } from "../opensoul-task-service.js";

const ExternalIdSchema = z.string().trim().min(1).max(200);
const TaskCommandSchema = z
  .object({
    companyId: z.uuid(),
    applicationId: z.uuid(),
    openSoulCompanyId: ExternalIdSchema,
    openSoulProjectId: ExternalIdSchema,
    openSoulAgentId: ExternalIdSchema,
    openSoulTaskId: ExternalIdSchema,
    role: z.string().trim().min(1).max(120),
    capability: z.enum(knownCapabilities),
    input: z.unknown(),
    recipient: z.string().trim().min(1).max(200),
    idempotencyKey: z.string().trim().min(16).max(200),
    deadline: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict();

const TaskLookupSchema = z.object({
  companyId: z.uuid(),
  taskId: ExternalIdSchema,
});
const CancelTaskSchema = z.object({ companyId: z.uuid() }).strict();

export function createOpenSoulTasksRouter(options: {
  secrets: readonly string[];
  serviceId: string;
  store: OpenSoulTaskStore;
  tasks: OpenSoulTaskService;
  logger: LanternLogger;
}): Router {
  const router = Router();

  router.use(async (request, response, next) => {
    try {
      const authentication = await authenticateOpenSoulRequest({
        request,
        store: options.store,
        secrets: options.secrets,
        expectedServiceId: options.serviceId,
      });
      response.locals.openSoulAuthentication = authentication;
      next();
    } catch (error) {
      if (error instanceof OpenSoulReplayError) {
        options.logger.warn(
          { eventType: "opensoul.request.replayed" },
          "Rejected replayed OpenSoul request",
        );
        response.status(409).json({ error: "replayed_request" });
        return;
      }
      if (error instanceof OpenSoulAuthenticationError) {
        options.logger.warn(
          { eventType: "opensoul.request.unauthorized" },
          "Rejected unauthenticated OpenSoul request",
        );
        response.status(401).json({ error: "unauthorized" });
        return;
      }
      next(error);
    }
  });

  router.post("/", async (request, response) => {
    const body = TaskCommandSchema.parse(request.body);
    const authentication = response.locals.openSoulAuthentication as {
      requestSha256: string;
    };
    const snapshot = await options.tasks.submit(
      { ...body, deadline: body.deadline ?? null },
      authentication.requestSha256,
    );
    response.status(202).json(snapshot);
  });

  router.get<{ taskId: string }>("/:taskId", async (request, response) => {
    const input = TaskLookupSchema.parse({
      companyId: request.query.companyId,
      taskId: request.params.taskId,
    });
    response.json(await options.tasks.get(input.companyId, input.taskId));
  });

  router.post<{ taskId: string }>(
    "/:taskId/cancel",
    async (request, response) => {
      const body = CancelTaskSchema.parse(request.body);
      const input = TaskLookupSchema.parse({
        companyId: body.companyId,
        taskId: request.params.taskId,
      });
      response.json(
        await options.tasks.cancel(
          input.companyId,
          input.taskId,
          options.serviceId,
        ),
      );
    },
  );

  return router;
}
