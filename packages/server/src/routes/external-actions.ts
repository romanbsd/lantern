import { Router } from "express";
import { ApplicationIdSchema } from "@lantern/contracts";
import { z } from "zod";
import { operatorFrom } from "../http.js";
import type { ExternalActionCommandStore } from "../operator-command-types.js";
import type { ApprovalCommandService } from "../approval-command-service.js";

const Resolution = z.object({
  status: z.enum(["approved", "rejected"]),
  reason: z.string().max(2_000).nullable().optional(),
});

export function createExternalActionsRouter(
  store: Pick<ExternalActionCommandStore, "list" | "pendingApprovals">,
  commands: ApprovalCommandService,
): Router {
  const router = Router({ mergeParams: true });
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
      const action = await commands.resolveExternalAction(
        applicationId,
        actionId,
        resolution,
        operatorFrom(response).id,
      );
      response.json(action);
    },
  );
  return router;
}
