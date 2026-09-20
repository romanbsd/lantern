import {
  ApplicationIdSchema,
  ExperimentDecisionMaterializationRequestSchema,
  ExperimentDecisionRequestSchema,
  ExperimentIdSchema,
  ExperimentMeasurementBindingRequestSchema,
} from "@lantern/contracts";
import { Router } from "express";
import { z } from "zod";
import type { ExperimentDecisionService } from "../experiment-decision-service.js";
import { operatorFrom } from "../http.js";

const ListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export function createExperimentDecisionsRouter(
  service: ExperimentDecisionService,
): Router {
  const router = Router({ mergeParams: true });

  router.post<{ applicationId: string; experimentId: string }>(
    "/experiments/:experimentId/measurement-binding",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const experimentId = ExperimentIdSchema.parse(
        request.params.experimentId,
      );
      const result = await service.bind(
        applicationId,
        experimentId,
        ExperimentMeasurementBindingRequestSchema.parse(request.body),
        operatorFrom(response).id,
      );
      response.status(result.replayed ? 200 : 201).json(result);
    },
  );

  router.post<{ applicationId: string; experimentId: string }>(
    "/experiments/:experimentId/decisions",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const experimentId = ExperimentIdSchema.parse(
        request.params.experimentId,
      );
      const result = await service.decide(
        applicationId,
        experimentId,
        ExperimentDecisionRequestSchema.parse(request.body),
        operatorFrom(response).id,
      );
      response.status(result.replayed ? 200 : 201).json(result);
    },
  );

  router.get<{ applicationId: string; experimentId: string }>(
    "/experiments/:experimentId/decisions",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const experimentId = ExperimentIdSchema.parse(
        request.params.experimentId,
      );
      const { limit } = ListQuerySchema.parse(request.query);
      response.json({
        decisions: await service.list(applicationId, experimentId, limit),
      });
    },
  );

  router.post<{
    applicationId: string;
    experimentId: string;
    decisionId: string;
  }>(
    "/experiments/:experimentId/decisions/:decisionId/materializations",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const experimentId = ExperimentIdSchema.parse(
        request.params.experimentId,
      );
      const decisionId = z.uuid().parse(request.params.decisionId);
      const result = await service.materialize(
        applicationId,
        experimentId,
        decisionId,
        ExperimentDecisionMaterializationRequestSchema.parse(request.body),
        operatorFrom(response).id,
      );
      response.status(result.replayed ? 200 : 201).json(result);
    },
  );

  router.get<{ applicationId: string; experimentId: string }>(
    "/experiments/:experimentId/decision-materializations",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const experimentId = ExperimentIdSchema.parse(
        request.params.experimentId,
      );
      const { limit } = ListQuerySchema.parse(request.query);
      response.json({
        materializations: await service.listMaterializations(
          applicationId,
          experimentId,
          limit,
        ),
      });
    },
  );

  return router;
}
