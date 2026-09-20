import {
  ApplicationIdSchema,
  LearningPromotionRequestSchema,
} from "@lantern/contracts";
import { Router } from "express";
import { operatorFrom } from "../http.js";
import type { LearningPromotionService } from "../learning-promotion-service.js";

export function createLearningPromotionsRouter(
  service: LearningPromotionService,
): Router {
  const router = Router({ mergeParams: true });

  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    response.json({ promotions: await service.list(applicationId) });
  });

  router.post<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const result = await service.promote(
      applicationId,
      LearningPromotionRequestSchema.parse(request.body),
      operatorFrom(response).id,
    );
    response.status(result.replayed ? 200 : 201).json(result);
  });

  return router;
}
