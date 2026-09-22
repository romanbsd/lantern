import {
  ApplicationIdSchema,
  RoadmapDecisionRequestSchema,
  RoadmapItemCreateInputSchema,
  RoadmapItemIdSchema,
} from "@lantern/contracts";
import { RoadmapItemNotFoundError } from "@lantern/db";
import { Router } from "express";
import { z } from "zod";
import type { ProductRoadmapDecisionService } from "../product-roadmap-decision-service.js";
import { operatorFrom } from "../http.js";

const ListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export function createProductRoadmapDecisionsRouter(
  service: ProductRoadmapDecisionService,
): Router {
  const router = Router({ mergeParams: true });

  router.post<{ applicationId: string }>(
    "/roadmap-items",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const result = await service.createItem(
        applicationId,
        RoadmapItemCreateInputSchema.parse(request.body),
        operatorFrom(response).id,
      );
      response.status(result.replayed ? 200 : 201).json(result);
    },
  );

  router.get<{ applicationId: string }>(
    "/roadmap-items",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const { limit } = ListQuerySchema.parse(request.query);
      response.json({ items: await service.listItems(applicationId, limit) });
    },
  );

  router.get<{ applicationId: string; roadmapItemId: string }>(
    "/roadmap-items/:roadmapItemId",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const roadmapItemId = RoadmapItemIdSchema.parse(
        request.params.roadmapItemId,
      );
      const item = await service.getItem(applicationId, roadmapItemId);
      if (!item)
        throw new RoadmapItemNotFoundError("Roadmap item was not found");
      response.json({ item });
    },
  );

  router.post<{ applicationId: string; roadmapItemId: string }>(
    "/roadmap-items/:roadmapItemId/decisions",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const roadmapItemId = RoadmapItemIdSchema.parse(
        request.params.roadmapItemId,
      );
      const result = await service.decide(
        applicationId,
        roadmapItemId,
        RoadmapDecisionRequestSchema.parse(request.body),
        operatorFrom(response).id,
      );
      response.status(result.replayed ? 200 : 201).json(result);
    },
  );

  router.get<{ applicationId: string; roadmapItemId: string }>(
    "/roadmap-items/:roadmapItemId/decisions",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const roadmapItemId = RoadmapItemIdSchema.parse(
        request.params.roadmapItemId,
      );
      const { limit } = ListQuerySchema.parse(request.query);
      response.json({
        decisions: await service.listDecisions(
          applicationId,
          roadmapItemId,
          limit,
        ),
      });
    },
  );

  return router;
}
