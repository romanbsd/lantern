import {
  ApplicationIdSchema,
  PaidMediaBindingIdSchema,
  PaidMediaBindingInputSchema,
} from "@lantern/contracts";
import { PaidMediaBindingConflictError } from "@lantern/db";
import { Router, type Response } from "express";
import { z } from "zod";
import { operatorFrom } from "../http.js";
import {
  PaidMediaBindingRejectedError,
  PaidMediaNotFoundError,
  type PaidMediaReconciliationService,
} from "../paid-media-reconciliation-service.js";

const FindingsQuerySchema = z
  .object({
    bindingId: PaidMediaBindingIdSchema.optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
  })
  .strict();

// Local mapping keeps this slice out of the shared http-errors classifier.
async function respond(response: Response, work: () => Promise<void>) {
  try {
    await work();
  } catch (error) {
    if (error instanceof PaidMediaNotFoundError) {
      response.status(404).json({ error: "PaidMediaNotFound" });
      return;
    }
    if (error instanceof PaidMediaBindingConflictError) {
      response.status(409).json({ error: "PaidMediaBindingConflict" });
      return;
    }
    if (error instanceof PaidMediaBindingRejectedError) {
      response
        .status(422)
        .json({ error: "PaidMediaBindingRejected", message: error.message });
      return;
    }
    throw error;
  }
}

export function createPaidMediaReconciliationRouter(
  service: PaidMediaReconciliationService,
): Router {
  const router = Router({ mergeParams: true });

  router.post<{ applicationId: string }>(
    "/bindings",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const input = PaidMediaBindingInputSchema.parse(request.body);
      await respond(response, async () => {
        const result = await service.createBinding(
          applicationId,
          input,
          operatorFrom(response).id,
        );
        response.status(result.replayed ? 200 : 201).json(result);
      });
    },
  );

  router.get<{ applicationId: string }>(
    "/bindings",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      await respond(response, async () => {
        response.json({ bindings: await service.listBindings(applicationId) });
      });
    },
  );

  router.get<{ applicationId: string; bindingId: string }>(
    "/bindings/:bindingId/reports",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const bindingId = PaidMediaBindingIdSchema.parse(
        request.params.bindingId,
      );
      const query = z
        .object({ from: z.string(), to: z.string() })
        .strict()
        .parse(request.query);
      await respond(response, async () => {
        response.json({
          reports: await service.latestReports(applicationId, bindingId, query),
        });
      });
    },
  );

  router.get<{ applicationId: string }>(
    "/findings",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const { bindingId, limit } = FindingsQuerySchema.parse(request.query);
      await respond(response, async () => {
        response.json(
          await service.listFindings(applicationId, bindingId, limit),
        );
      });
    },
  );

  return router;
}
