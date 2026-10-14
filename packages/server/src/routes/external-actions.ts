import { Router } from "express";
import {
  ApplicationIdSchema,
  PayloadActionDetailSchema,
} from "@lantern/contracts";
import { ExternalActionNotFoundError } from "@lantern/db";
import type { PayloadActionReadService } from "@lantern/publishing";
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
  commands: Pick<ApprovalCommandService, "resolveExternalAction">,
  details?: Pick<PayloadActionReadService, "get">,
): Router {
  const router = Router({ mergeParams: true });
  if (details)
    router.get<{ applicationId: string; actionId: string }>(
      "/:actionId",
      async (request, response) => {
        response.setHeader("Cache-Control", "no-store");
        const applicationId = ApplicationIdSchema.parse(
          request.params.applicationId,
        ).toLowerCase();
        const actionId = z.uuid().parse(request.params.actionId).toLowerCase();
        z.object({}).strict().parse(request.query);
        try {
          const detail = PayloadActionDetailSchema.parse(
            await details.get(applicationId, actionId),
          );
          if (
            detail.applicationId !== applicationId ||
            detail.actionId !== actionId
          )
            throw new Error("Payload action response scope mismatch");
          response.json(detail);
        } catch (cause) {
          if (cause instanceof ExternalActionNotFoundError) throw cause;
          throw new Error("Payload action detail unavailable", { cause });
        }
      },
    );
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
