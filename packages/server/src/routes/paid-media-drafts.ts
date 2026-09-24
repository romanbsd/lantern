import { ApplicationIdSchema } from "@lantern/contracts";
import {
  PaidMediaDraftConflictError,
  PaidMediaDraftNotFoundError,
  PaidMediaDraftStaleRevisionError,
} from "@lantern/db";
import { Router, type Response } from "express";
import { z } from "zod";
import { operatorFrom } from "../http.js";
import {
  PaidMediaDraftRejectedError,
  type PaidMediaDraftService,
} from "../paid-media-draft-service.js";

const DraftIdSchema = z.uuid();

// Local mapping keeps this slice out of the shared http-errors classifier.
async function respond(response: Response, work: () => Promise<void>) {
  try {
    await work();
  } catch (error) {
    if (error instanceof PaidMediaDraftNotFoundError) {
      response.status(404).json({ error: "PaidMediaDraftNotFound" });
      return;
    }
    if (error instanceof PaidMediaDraftStaleRevisionError) {
      response.status(409).json({
        error: "PaidMediaDraftStaleRevision",
        expectedRevision: error.expectedRevision,
        currentRevision: error.currentRevision,
      });
      return;
    }
    if (error instanceof PaidMediaDraftConflictError) {
      response
        .status(409)
        .json({ error: "PaidMediaDraftConflict", message: error.message });
      return;
    }
    if (error instanceof PaidMediaDraftRejectedError) {
      response.status(422).json({
        error: "PaidMediaDraftRejected",
        reasonCodes: error.simulation.reasonCodes,
        simulation: error.simulation,
      });
      return;
    }
    throw error;
  }
}

/**
 * Unmounted: the integration agent mounts this under
 * `/api/applications/:applicationId/paid-media/drafts`.
 */
export function createPaidMediaDraftRouter(
  service: PaidMediaDraftService,
): Router {
  const router = Router({ mergeParams: true });

  router.post<{ applicationId: string }>(
    "/preview",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      await respond(response, async () => {
        response.json(await service.preview(applicationId, request.body));
      });
    },
  );

  router.post<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    await respond(response, async () => {
      const result = await service.create(
        applicationId,
        request.body,
        operatorFrom(response).id,
      );
      response.status(result.replayed ? 200 : 201).json(result);
    });
  });

  router.post<{ applicationId: string; draftId: string }>(
    "/:draftId/revisions",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const draftId = DraftIdSchema.parse(request.params.draftId);
      await respond(response, async () => {
        const result = await service.append(
          applicationId,
          draftId,
          request.body,
          operatorFrom(response).id,
        );
        response.status(result.replayed ? 200 : 201).json(result);
      });
    },
  );

  router.post<{ applicationId: string; draftId: string }>(
    "/:draftId/withdraw",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const draftId = DraftIdSchema.parse(request.params.draftId);
      await respond(response, async () => {
        const result = await service.withdraw(
          applicationId,
          draftId,
          request.body,
          operatorFrom(response).id,
        );
        response.status(result.replayed ? 200 : 201).json(result);
      });
    },
  );

  router.get<{ applicationId: string; draftId: string }>(
    "/:draftId",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const draftId = DraftIdSchema.parse(request.params.draftId);
      await respond(response, async () => {
        response.json(await service.current(applicationId, draftId));
      });
    },
  );

  router.get<{ applicationId: string; draftId: string }>(
    "/:draftId/revisions",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const draftId = DraftIdSchema.parse(request.params.draftId);
      await respond(response, async () => {
        response.json(await service.history(applicationId, draftId));
      });
    },
  );

  return router;
}
