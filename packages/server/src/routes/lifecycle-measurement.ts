import {
  ApplicationIdSchema,
  LifecycleMeasurementPlanRecordRequestSchema,
  LifecycleMeasurementResultIngestRequestSchema,
} from "@lantern/contracts";
import { Router } from "express";
import { operatorFrom } from "../http.js";
import type { LifecycleOpsCommandService } from "../lifecycle-ops-command-service.js";

export function createLifecycleMeasurementRouter(
  commands: Pick<
    LifecycleOpsCommandService,
    | "listLifecycleMeasurements"
    | "recordLifecycleMeasurementPlan"
    | "ingestLifecycleMeasurementResult"
  >,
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
    "/measurements/plans",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const input = LifecycleMeasurementPlanRecordRequestSchema.parse(
        request.body,
      );
      const result = await commands.recordLifecycleMeasurementPlan(
        applicationId,
        input,
        operatorFrom(response).id,
      );
      response.status(result.replayed ? 200 : 201).json(result);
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
      // A retry that answered with an already-committed result did not create
      // one, and says so rather than reporting a second admission.
      response.status(result.replayed ? 200 : 201).json(result);
    },
  );

  return router;
}
