import {
  ApplicationIdSchema,
  LifecycleDeliveryProposalInputSchema,
} from "@lantern/contracts";
import { Router } from "express";
import { operatorFrom } from "../http.js";
import type { OperatorCommandService } from "../operator-command-service.js";

export function createLifecycleDeliveryRouter(
  commands: OperatorCommandService,
): Router {
  const router = Router({ mergeParams: true });

  router.post<{ applicationId: string }>(
    "/delivery/previews",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const input = LifecycleDeliveryProposalInputSchema.parse(request.body);
      const preview = await commands.previewLifecycleDelivery(
        applicationId,
        input,
      );
      response.status(200).json(preview);
    },
  );

  router.post<{ applicationId: string }>(
    "/delivery/actions",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const input = LifecycleDeliveryProposalInputSchema.parse(request.body);
      const action = await commands.proposeLifecycleDelivery(
        applicationId,
        input,
        operatorFrom(response).id,
      );
      response.status(201).json(action);
    },
  );

  return router;
}
