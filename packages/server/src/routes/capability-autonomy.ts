import {
  ActivatePolicyRevisionInputSchema,
  ApplicationIdSchema,
  CapabilityActionPreviewSchema,
  CapabilityActionTypeSchema,
  CapabilityNameSchema,
  CreatePolicyDraftInputSchema,
  DraftPolicySimulationInputSchema,
  ExternalActionAutonomyPreviewInputSchema,
  RetirePolicyRevisionInputSchema,
  SetCapabilityKillInputSchema,
} from "@lantern/contracts";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import { Router, type Response } from "express";
import { z } from "zod";
import {
  HistoryLimitSchema,
  type CapabilityAutonomyService,
} from "../capability-autonomy-service.js";
import { operatorFrom } from "../http.js";
import { classifyHttpError } from "../http-errors.js";
import type { ExternalActionAutonomyService } from "@lantern/agent-runtime";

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
 * Application-scoped policy API mounted behind the operator authentication gate.
 * Every caller here is an authenticated operator, so the actor is human.
 */
export function createCapabilityAutonomyRouter(
  service: CapabilityAutonomyService,
  logger: LanternLogger,
  externalActions?: Pick<ExternalActionAutonomyService, "preview">,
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
      const mapped = classifyHttpError(error);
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

  if (externalActions)
    router.post<{ applicationId: string; actionId: string }>(
      "/actions/:actionId/preview",
      async (request, response) => {
        const applicationId = applicationOf(request.params);
        const actionId = z.uuid().parse(request.params.actionId);
        const input = ExternalActionAutonomyPreviewInputSchema.parse(
          request.body,
        );
        await respond(response, applicationId, async () => {
          response.json({
            result: await externalActions.preview(
              applicationId,
              actionId,
              input,
              human(response),
            ),
          });
        });
      },
    );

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

  router.post<{ applicationId: string; revisionId: string }>(
    "/revisions/:revisionId/simulate",
    async (request, response) => {
      const applicationId = applicationOf(request.params);
      const revisionId = z.uuid().parse(request.params.revisionId);
      const input = DraftPolicySimulationInputSchema.parse(request.body);
      await respond(response, applicationId, async () => {
        response.json({
          result: await service.simulateDraft(
            applicationId,
            revisionId,
            input,
            human(response),
          ),
        });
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
