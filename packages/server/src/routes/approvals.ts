import { Router } from "express";
import {
  ApprovalResolutionSchema,
  ApplicationIdSchema,
} from "@lantern/contracts";
import type { AssetApprovalStore } from "@lantern/db";
import { z } from "zod";
import { operatorFrom } from "../http.js";
import type { ApprovalCommandService } from "../approval-command-service.js";

export function createApprovalsRouter(
  approvals: AssetApprovalStore,
  commands: ApprovalCommandService,
): Router {
  const router = Router({ mergeParams: true });

  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    response.json({ approvals: await approvals.list(applicationId) });
  });

  router.post<{ applicationId: string; approvalId: string }>(
    "/:approvalId/resolve",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const approvalId = z.uuid().parse(request.params.approvalId);
      const resolution = ApprovalResolutionSchema.parse(request.body);
      const resolved = await commands.resolveAssetApproval(
        applicationId,
        approvalId,
        resolution,
        operatorFrom(response).id,
      );
      response.json(resolved);
    },
  );

  return router;
}
