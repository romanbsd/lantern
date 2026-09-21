import { ApplicationIdSchema } from "@lantern/contracts";
import { Router } from "express";
import { PosthogEventSchemaNotConfiguredError } from "../posthog-contract-coverage-service.js";
import type { PosthogContractCoverageService } from "../posthog-contract-coverage-service.js";

export function createPosthogContractCoverageRouter(
  service: PosthogContractCoverageService,
): Router {
  const router = Router({ mergeParams: true });
  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    try {
      const report = await service.get(applicationId);
      if (!report) {
        response.status(404).json({ error: "ApplicationNotFound" });
        return;
      }
      response.json({ report });
    } catch (error) {
      if (error instanceof PosthogEventSchemaNotConfiguredError) {
        response.status(409).json({ error: "PosthogEventSchemaNotConfigured" });
        return;
      }
      throw error;
    }
  });
  return router;
}
