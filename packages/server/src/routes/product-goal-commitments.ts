import {
  ApplicationIdSchema,
  ApplicationSlugSchema,
  GoalCommitmentCreateInputSchema,
  GoalCommitmentIdSchema,
  RoadmapItemGoalCommitmentLinkCreateInputSchema,
  RoadmapItemIdSchema,
} from "@lantern/contracts";
import { GoalCommitmentNotFoundError } from "@lantern/db";
import { Router } from "express";
import { z } from "zod";
import type { ProductGoalCommitmentService } from "../product-goal-commitment-service.js";
import { operatorFrom } from "../http.js";

const ListQuerySchema = z.object({
  goalSlug: ApplicationSlugSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

const LinksListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export function createProductGoalCommitmentsRouter(
  service: ProductGoalCommitmentService,
): Router {
  const router = Router({ mergeParams: true });

  router.post<{ applicationId: string }>(
    "/goal-commitments",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const result = await service.createCommitment(
        applicationId,
        GoalCommitmentCreateInputSchema.parse(request.body),
        operatorFrom(response).id,
      );
      response.status(result.replayed ? 200 : 201).json(result);
    },
  );

  router.get<{ applicationId: string }>(
    "/goal-commitments",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const { goalSlug, limit } = ListQuerySchema.parse(request.query);
      response.json({
        commitments: await service.listCommitments(
          applicationId,
          goalSlug,
          limit,
        ),
      });
    },
  );

  router.get<{ applicationId: string; goalCommitmentId: string }>(
    "/goal-commitments/:goalCommitmentId",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const goalCommitmentId = GoalCommitmentIdSchema.parse(
        request.params.goalCommitmentId,
      );
      const commitment = await service.getCommitment(
        applicationId,
        goalCommitmentId,
      );
      if (!commitment)
        throw new GoalCommitmentNotFoundError("Goal commitment was not found");
      response.json({ commitment });
    },
  );

  router.get<{ applicationId: string; goalCommitmentId: string }>(
    "/goal-commitments/:goalCommitmentId/roadmap-item-links",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const goalCommitmentId = GoalCommitmentIdSchema.parse(
        request.params.goalCommitmentId,
      );
      const { limit } = LinksListQuerySchema.parse(request.query);
      response.json({
        links: await service.listLinksByCommitment(
          applicationId,
          goalCommitmentId,
          limit,
        ),
      });
    },
  );

  router.post<{ applicationId: string; roadmapItemId: string }>(
    "/roadmap-items/:roadmapItemId/goal-commitment-links",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const roadmapItemId = RoadmapItemIdSchema.parse(
        request.params.roadmapItemId,
      );
      const result = await service.createLink(
        applicationId,
        roadmapItemId,
        RoadmapItemGoalCommitmentLinkCreateInputSchema.parse(request.body),
        operatorFrom(response).id,
      );
      response.status(result.replayed ? 200 : 201).json(result);
    },
  );

  router.get<{ applicationId: string; roadmapItemId: string }>(
    "/roadmap-items/:roadmapItemId/goal-commitment-links",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const roadmapItemId = RoadmapItemIdSchema.parse(
        request.params.roadmapItemId,
      );
      const { limit } = LinksListQuerySchema.parse(request.query);
      response.json({
        links: await service.listLinksByRoadmapItem(
          applicationId,
          roadmapItemId,
          limit,
        ),
      });
    },
  );

  return router;
}
