import {
  ApplicationIdSchema,
  AttributionConfidenceAssessmentIdSchema,
  AttributionSubjectQuerySchema,
  EvaluateAttributionConfidenceRequestSchema,
} from "@lantern/contracts";
import { Router } from "express";
import { operatorFrom } from "../http.js";
import type { AttributionConfidenceService } from "../attribution-confidence-service.js";

export function createAttributionConfidenceRouter(
  service: AttributionConfidenceService,
): Router {
  const router = Router({ mergeParams: true });

  router.post<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const result = await service.evaluate(
      applicationId,
      EvaluateAttributionConfidenceRequestSchema.parse(request.body),
      operatorFrom(response).id,
    );
    response.status(result.replayed ? 200 : 201).json(result);
  });

  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const subject = AttributionSubjectQuerySchema.parse(request.query);
    response.json({ assessments: await service.list(applicationId, subject) });
  });

  router.get<{ applicationId: string; assessmentId: string }>(
    "/:assessmentId",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const assessmentId = AttributionConfidenceAssessmentIdSchema.parse(
        request.params.assessmentId,
      );
      const assessment = await service.get(applicationId, assessmentId);
      if (!assessment) {
        response.status(404).json({ error: "AttributionAssessmentNotFound" });
        return;
      }
      response.json(assessment);
    },
  );

  return router;
}
