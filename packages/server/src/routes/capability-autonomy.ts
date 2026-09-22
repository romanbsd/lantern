import {
  ActivatePolicyRevisionInputSchema,
  ApplicationIdSchema,
  CapabilityActionPreviewSchema,
  CapabilityActionTypeSchema,
  CapabilityNameSchema,
  CreatePolicyDraftInputSchema,
  RetirePolicyRevisionInputSchema,
  SetCapabilityKillInputSchema,
} from "@lantern/contracts";
import {
  CapabilityAutonomyAuthorityError,
  CapabilityAutonomyNotFoundError,
  CapabilityAutonomyRequestConflictError,
  CapabilityAutonomyStaleRevisionError,
  CapabilityAutonomyTransitionError,
} from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import { Router, type Response } from "express";
import { z } from "zod";
import {
  HistoryLimitSchema,
  type CapabilityAutonomyService,
} from "../capability-autonomy-service.js";
import { operatorFrom } from "../http.js";

const TupleQuerySchema = z
  .object({
    capability: CapabilityNameSchema,
    actionType: CapabilityActionTypeSchema,
  })
  .strict();

const HistoryQuerySchema = TupleQuerySchema.extend({
  limit: z.coerce.number().pipe(HistoryLimitSchema).default(50),
}).strict();

// Local mapping keeps this slice out of the shared http-errors classifier.
function rejection(error: unknown): { status: number; body: object } | null {
  if (error instanceof CapabilityAutonomyNotFoundError)
    return { status: 404, body: { error: "CapabilityAutonomyNotFound" } };
  if (error instanceof CapabilityAutonomyRequestConflictError)
    return { status: 409, body: { error: "IdempotencyConflict" } };
  if (error instanceof CapabilityAutonomyStaleRevisionError)
    return {
      status: 409,
      body: {
        error: "StaleActiveRevision",
        currentActiveRevisionId: error.currentActiveRevisionId,
      },
    };
  if (error instanceof CapabilityAutonomyTransitionError)
    return {
      status: 422,
      body: { error: "TransitionRefused", reason: error.reason },
    };
  if (error instanceof CapabilityAutonomyAuthorityError)
    return {
      status: 403,
      body: { error: "AuthorityIncreaseForbidden", increases: error.increases },
    };
  return null;
}

/**
 * Unmounted factory for /api/applications/:applicationId/capability-autonomy.
 * Every caller here is an authenticated operator, so the actor is human.
 */
export function createCapabilityAutonomyRouter(
  service: CapabilityAutonomyService,
  logger: LanternLogger,
): Router {
  const router = Router({ mergeParams: true });
  // Policy rejections are warned here because they never reach the app
  // error handler; anything unmapped propagates to it.
  const respond = async (
    response: Response,
    applicationId: string,
    work: () => Promise<void>,
  ) => {
    try {
      await work();
    } catch (error) {
      const mapped = rejection(error);
      if (!mapped) throw error;
      logger.warn(
        {
          eventType: "capability_autonomy.request_rejected",
          applicationId,
          operatorId: operatorFrom(response).id,
          status: mapped.status,
          err: normalizeError(error),
        },
        "Capability autonomy request rejected",
      );
      response.status(mapped.status).json(mapped.body);
    }
  };
  const human = (response: Response) =>
    ({ kind: "human", id: operatorFrom(response).id }) as const;
  const applicationOf = (params: { applicationId: string }) =>
    ApplicationIdSchema.parse(params.applicationId);

  router.post<{ applicationId: string }>(
    "/revisions",
    async (request, response) => {
      const applicationId = applicationOf(request.params);
      const input = CreatePolicyDraftInputSchema.parse(request.body);
      await respond(response, applicationId, async () => {
        const result = await service.createDraft(
          applicationId,
          input,
          human(response),
        );
        response.status(result.replayed ? 200 : 201).json(result);
      });
    },
  );

  router.post<{ applicationId: string; revisionId: string }>(
    "/revisions/:revisionId/activate",
    async (request, response) => {
      const applicationId = applicationOf(request.params);
      const revisionId = z.uuid().parse(request.params.revisionId);
      const input = ActivatePolicyRevisionInputSchema.parse(request.body);
      await respond(response, applicationId, async () => {
        response.json(
          await service.activate(
            applicationId,
            revisionId,
            input,
            human(response),
          ),
        );
      });
    },
  );

  router.post<{ applicationId: string; revisionId: string }>(
    "/revisions/:revisionId/retire",
    async (request, response) => {
      const applicationId = applicationOf(request.params);
      const revisionId = z.uuid().parse(request.params.revisionId);
      const input = RetirePolicyRevisionInputSchema.parse(request.body);
      await respond(response, applicationId, async () => {
        response.json(
          await service.retire(
            applicationId,
            revisionId,
            input,
            human(response),
          ),
        );
      });
    },
  );

  router.get<{ applicationId: string; revisionId: string }>(
    "/revisions/:revisionId",
    async (request, response) => {
      const applicationId = applicationOf(request.params);
      const revisionId = z.uuid().parse(request.params.revisionId);
      await respond(response, applicationId, async () => {
        response.json({
          revision: await service.getRevision(applicationId, revisionId),
        });
      });
    },
  );

  router.get<{ applicationId: string }>(
    "/revisions",
    async (request, response) => {
      const applicationId = applicationOf(request.params);
      const { capability, actionType, limit } = HistoryQuerySchema.parse(
        request.query,
      );
      await respond(response, applicationId, async () => {
        response.json({
          revisions: await service.history(
            applicationId,
            capability,
            actionType,
            limit,
          ),
        });
      });
    },
  );

  router.get<{ applicationId: string }>(
    "/current",
    async (request, response) => {
      const applicationId = applicationOf(request.params);
      const { capability, actionType } = TupleQuerySchema.parse(request.query);
      await respond(response, applicationId, async () => {
        response.json(
          await service.current(applicationId, capability, actionType),
        );
      });
    },
  );

  router.post<{ applicationId: string }>(
    "/preview",
    async (request, response) => {
      const applicationId = applicationOf(request.params);
      const proposal = CapabilityActionPreviewSchema.parse(request.body);
      await respond(response, applicationId, async () => {
        response.json({
          evaluation: await service.preview(applicationId, proposal),
        });
      });
    },
  );

  router.put<{ applicationId: string; capability: string }>(
    "/capabilities/:capability/kill",
    async (request, response) => {
      const applicationId = applicationOf(request.params);
      const capability = CapabilityNameSchema.parse(request.params.capability);
      const input = SetCapabilityKillInputSchema.parse(request.body);
      await respond(response, applicationId, async () => {
        response.json(
          await service.setKill(
            applicationId,
            capability,
            input,
            human(response),
          ),
        );
      });
    },
  );

  return router;
}
