import {
  AssetReviewRequestSchema,
  ApplicationIdSchema,
} from "@lantern/contracts";
import { Router } from "express";
import { z } from "zod";
import { operatorFrom } from "../http.js";
import type { ApprovalCommandService } from "../approval-command-service.js";

export function createAssetReviewsRouter(
  commands: ApprovalCommandService,
): Router {
  const router = Router({ mergeParams: true });

  router.post<{ applicationId: string; assetId: string }>(
    "/:assetId/reviews",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const assetId = z.uuid().parse(request.params.assetId);
      const reviewRequest = AssetReviewRequestSchema.parse(request.body);
      const review = await commands.reviewAsset(
        applicationId,
        assetId,
        reviewRequest,
        operatorFrom(response).id,
      );
      response.status(201).json(review);
    },
  );

  router.post<{ applicationId: string; assetId: string }>(
    "/:assetId/reviews/queue",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const assetId = z.uuid().parse(request.params.assetId);
      const reviewRequest = AssetReviewRequestSchema.parse(request.body);
      const run = await commands.queueAssetQualityReview(
        applicationId,
        assetId,
        reviewRequest,
        operatorFrom(response).id,
      );
      response.status(202).json({ run });
    },
  );

  return router;
}
