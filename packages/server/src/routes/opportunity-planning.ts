import { Router } from "express";
import {
  ApplicationIdSchema,
  OpportunityAssessmentSchema,
  OpportunityDispositionStatusSchema,
  OpportunityIdSchema,
  OpportunityRankingWeightsSchema,
} from "@lantern/contracts";
import type { OpportunityPlanningStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { z } from "zod";
import { operatorFrom } from "../http.js";

const PolicyInput = z
  .object({
    requestId: z.uuid(),
    weights: OpportunityRankingWeightsSchema,
  })
  .strict();
const EvaluationInput = OpportunityAssessmentSchema.extend({
  requestId: z.uuid(),
}).strict();
const DispositionInput = z
  .object({
    requestId: z.uuid(),
    status: OpportunityDispositionStatusSchema,
    reason: z.string().trim().min(1).max(2_000),
  })
  .strict();

export function createOpportunityPlanningRouter(
  store: OpportunityPlanningStore,
  audit: AuditRecorder,
): Router {
  const router = Router({ mergeParams: true });

  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    response.json(await store.snapshot(applicationId));
  });

  router.put<{ applicationId: string }>(
    "/policy",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const input = PolicyInput.parse(request.body);
      const operator = operatorFrom(response);
      const policy = await store.configurePolicy(applicationId, input.weights, {
        id: operator.id,
        requestId: input.requestId,
      });
      await audit({
        eventType: "opportunity_ranking_policy.configured",
        message: "opportunity ranking policy configured",
        applicationId,
        metadata: { requestId: input.requestId, version: policy.version },
      });
      response.status(201).json(policy);
    },
  );

  router.post<{ applicationId: string; opportunityId: string }>(
    "/opportunities/:opportunityId/evaluations",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const opportunityId = OpportunityIdSchema.parse(
        request.params.opportunityId,
      );
      const { requestId, ...assessment } = EvaluationInput.parse(request.body);
      const operator = operatorFrom(response);
      const evaluation = await store.evaluate(
        applicationId,
        opportunityId,
        assessment,
        { id: operator.id, requestId },
      );
      await audit({
        eventType: "opportunity.ranked",
        message: "opportunity ranked",
        applicationId,
        metadata: {
          evidenceIds: evaluation.evidenceIds,
          evaluationId: evaluation.id,
          opportunityId,
          policyVersion: evaluation.policyVersion,
          requestId,
          score: evaluation.score,
        },
      });
      response.status(201).json(evaluation);
    },
  );

  router.post<{ applicationId: string; opportunityId: string }>(
    "/opportunities/:opportunityId/dispositions",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const opportunityId = OpportunityIdSchema.parse(
        request.params.opportunityId,
      );
      const input = DispositionInput.parse(request.body);
      const operator = operatorFrom(response);
      const disposition = await store.recordDisposition(
        applicationId,
        opportunityId,
        input.status,
        input.reason,
        { id: operator.id, requestId: input.requestId },
      );
      await audit({
        eventType: "opportunity.disposition_recorded",
        message: "opportunity disposition recorded",
        applicationId,
        metadata: {
          dispositionId: disposition.id,
          opportunityId,
          requestId: input.requestId,
          status: disposition.status,
        },
      });
      response.status(201).json(disposition);
    },
  );

  return router;
}
