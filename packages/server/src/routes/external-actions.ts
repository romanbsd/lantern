import { Router } from "express";
import { ApplicationIdSchema } from "@lantern/contracts";
import { PostgresExternalActionStore, type DatabaseClient } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { z } from "zod";
import { operatorFrom } from "../http.js";

const Resolution = z.object({
  status: z.enum(["approved", "rejected"]),
  reason: z.string().max(2_000).nullable().optional(),
});

export function createExternalActionsRouter(
  database: DatabaseClient,
  audit: AuditRecorder,
): Router {
  const router = Router({ mergeParams: true });
  const store = new PostgresExternalActionStore(database.sql);
  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    response.json({
      actions: await store.list(applicationId),
      pendingApprovals: await store.pendingApprovals(applicationId),
    });
  });
  router.post<{ applicationId: string; actionId: string }>(
    "/:actionId/resolve",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const actionId = z.uuid().parse(request.params.actionId);
      const resolution = Resolution.parse(request.body);
      const action = await store.resolve(
        applicationId,
        actionId,
        resolution.status,
        operatorFrom(response).id,
        resolution.reason ?? null,
      );
      await audit({
        eventType: `external_action.${resolution.status}`,
        message: `External action ${resolution.status}`,
        applicationId,
        metadata: {
          actionId,
          requestSha256: action.requestSha256,
          reason: resolution.reason ?? null,
        },
      });
      response.json(action);
    },
  );
  return router;
}
