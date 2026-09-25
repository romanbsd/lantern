import { Router } from "express";
import type { CodingSandboxJobService } from "../coding-sandbox-job-service.js";

export function createCodingSandboxRouter(
  service: Pick<
    CodingSandboxJobService,
    "listPolicies" | "listJobs" | "getJob"
  >,
): Router {
  const router = Router({ mergeParams: true });

  router.get<{ applicationId: string }>(
    "/policies",
    async (request, response) => {
      const policies = await service.listPolicies(request.params.applicationId);
      response.json({ policies });
    },
  );

  router.get<{ applicationId: string }>("/jobs", async (request, response) => {
    const jobs = await service.listJobs(request.params.applicationId);
    response.json({ jobs });
  });

  router.get<{ applicationId: string; jobId: string }>(
    "/jobs/:jobId",
    async (request, response) => {
      response.json(
        await service.getJob(
          request.params.applicationId,
          request.params.jobId,
        ),
      );
    },
  );

  return router;
}
