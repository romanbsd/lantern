import {
  ApplicationIdSchema,
  LifecycleMeasurementResultIngestRequestSchema,
} from "@lantern/contracts";
import { Router } from "express";
import { operatorFrom } from "../http.js";
import type { OperatorCommandService } from "../operator-command-service.js";

export function createLifecycleMeasurementRouter(
  commands: OperatorCommandService,
): Router {
  const router = Router({ mergeParams: true });

  router.get<{ applicationId: string }>(
    "/measurements",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const portfolio = await commands.listLifecycleMeasurements(applicationId);
      response.status(200).json(portfolio);
    },
  );

  router.post<{ applicationId: string }>(
    "/measurements/results",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const input = LifecycleMeasurementResultIngestRequestSchema.parse(
        request.body,
      );
      const result = await commands.ingestLifecycleMeasurementResult(
        applicationId,
        input,
        operatorFrom(response).id,
      );
      response.status(201).json(result);
    },
  );

  return router;
}
