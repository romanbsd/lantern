import {
  ApplicationIdSchema,
  DeliveryGateEvaluationRequestSchema,
  EvidenceIdSchema,
} from "@lantern/contracts";
import { Router } from "express";
import { operatorFrom } from "../http.js";
import type { LifecycleOpsCommandService } from "../lifecycle-ops-command-service.js";

export function createDeliveryGatesRouter(
  commands: Pick<
    LifecycleOpsCommandService,
    "evaluateDeliveryGateReport" | "getDeliveryGateEvaluation"
  >,
): Router {
  const router = Router({ mergeParams: true });

  router.post<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const evaluationRequest = DeliveryGateEvaluationRequestSchema.parse(
      request.body,
    );
    const result = await commands.evaluateDeliveryGateReport(
      applicationId,
      evaluationRequest,
      operatorFrom(response).id,
    );
    response.status(201).json(result);
  });

  router.get<{ applicationId: string; evidenceId: string }>(
    "/:evidenceId",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const evidenceId = EvidenceIdSchema.parse(request.params.evidenceId);
      const result = await commands.getDeliveryGateEvaluation(
        applicationId,
        evidenceId,
      );
      if (!result) {
        response.status(404).json({ error: "DeliveryGateEvaluationNotFound" });
        return;
      }
      response.json(result);
    },
  );

  return router;
}
