import { Router } from "express";
import {
  ApplicationIdSchema,
  OpportunityDispositionRequestSchema,
  OpportunityIdSchema,
  OpportunityRankingEvaluationRequestSchema,
  OpportunityRankingPolicyRequestSchema,
} from "@lantern/contracts";
import type { OpportunityPlanningStore } from "@lantern/db";
import { operatorFrom } from "../http.js";
import type { OpportunityPlanningCommandService } from "../opportunity-planning-command-service.js";

export function createOpportunityPlanningRouter(
  store: OpportunityPlanningStore,
  commands: OpportunityPlanningCommandService,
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
      const input = OpportunityRankingPolicyRequestSchema.parse(request.body);
      const operator = operatorFrom(response);
      const policy = await commands.configureOpportunityRankingPolicy(
        applicationId,
        input,
        operator.id,
      );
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
      const input = OpportunityRankingEvaluationRequestSchema.parse(
        request.body,
      );
      const operator = operatorFrom(response);
      const evaluation = await commands.evaluateOpportunity(
        applicationId,
        opportunityId,
        input,
        operator.id,
      );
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
      const input = OpportunityDispositionRequestSchema.parse(request.body);
      const operator = operatorFrom(response);
      const disposition = await commands.recordOpportunityDisposition(
        applicationId,
        opportunityId,
        input,
        operator.id,
      );
      response.status(201).json(disposition);
    },
  );

  return router;
}
