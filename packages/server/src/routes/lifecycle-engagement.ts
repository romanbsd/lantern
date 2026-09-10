import {
  ApplicationIdSchema,
  LifecycleAudienceDryRunRequestSchema,
} from "@lantern/contracts";
import { Router } from "express";
import { operatorFrom } from "../http.js";
import type { OperatorCommandService } from "../operator-command-service.js";

export function createLifecycleEngagementRouter(
  commands: OperatorCommandService,
): Router {
  const router = Router({ mergeParams: true });

  router.post<{ applicationId: string }>(
    "/audience-dry-runs",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const dryRunRequest = LifecycleAudienceDryRunRequestSchema.parse(
        request.body,
      );
      const result = await commands.evaluateLifecycleAudienceDryRun(
        applicationId,
        dryRunRequest,
        operatorFrom(response).id,
      );
      response.status(result.evidenceId ? 201 : 200).json(result);
    },
  );

  return router;
}
