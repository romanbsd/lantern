import {
  ApplicationIdSchema,
  CapabilityActionTypeSchema,
  CapabilityNameSchema,
} from "@lantern/contracts";
import { Router } from "express";
import { z } from "zod";
import {
  HistoryLimitSchema,
  type CapabilityReliabilityService,
} from "@lantern/agent-runtime";

const TupleQuerySchema = z
  .object({
    capability: CapabilityNameSchema,
    actionType: CapabilityActionTypeSchema,
  })
  .strict();

const HistoryQuerySchema = TupleQuerySchema.extend({
  limit: z.coerce.number().pipe(HistoryLimitSchema).default(50),
}).strict();

/**
 * Read-only views for /api/applications/:applicationId/capability-reliability.
 * Writes go through the operator-command transport only; there is no route
 * that accepts reliability observations.
 */
export function createCapabilityReliabilityRouter(
  service: Pick<
    CapabilityReliabilityService,
    "current" | "history" | "config" | "safety"
  >,
): Router {
  const router = Router({ mergeParams: true });
  const scope = <T extends typeof TupleQuerySchema>(
    params: { applicationId: string },
    query: unknown,
    schema = TupleQuerySchema as T,
  ) => ({
    applicationId: ApplicationIdSchema.parse(params.applicationId),
    ...schema.parse(query),
  });

  router.get<{ applicationId: string }>(
    "/current",
    async (request, response) => {
      const { applicationId, capability, actionType } = scope(
        request.params,
        request.query,
      );
      response.json({
        scorecard: await service.current(applicationId, capability, actionType),
      });
    },
  );

  router.get<{ applicationId: string }>(
    "/history",
    async (request, response) => {
      const { applicationId, capability, actionType, limit } = scope(
        request.params,
        request.query,
        HistoryQuerySchema,
      );
      response.json({
        scorecards: await service.history(
          applicationId,
          capability,
          actionType,
          limit,
        ),
      });
    },
  );

  router.get<{ applicationId: string }>(
    "/config",
    async (request, response) => {
      const { applicationId, capability, actionType } = scope(
        request.params,
        request.query,
      );
      response.json({
        config: await service.config(applicationId, capability, actionType),
      });
    },
  );

  router.get<{ applicationId: string }>(
    "/safety",
    async (request, response) => {
      const { applicationId, capability, actionType } = scope(
        request.params,
        request.query,
      );
      response.json(
        await service.safety(applicationId, capability, actionType),
      );
    },
  );

  return router;
}
