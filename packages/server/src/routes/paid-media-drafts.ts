import {
  ApplicationIdSchema,
  PaidMediaProviderPreviewRequestSchema,
} from "@lantern/contracts";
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
const ListQuerySchema = z
  .object({ limit: z.coerce.number().int().min(1).max(100).default(50) })
  .strict();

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

/** Application-scoped local drafts; no provider mutation occurs here. */
export function createPaidMediaDraftRouter(
  service: PaidMediaDraftService,
): Router {
  const router = Router({ mergeParams: true });

  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const { limit } = ListQuerySchema.parse(request.query);
    await respond(response, async () => {
      response.json(await service.list(applicationId, limit));
    });
  });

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
    "/:draftId/provider-preview",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const draftId = DraftIdSchema.parse(request.params.draftId);
      const { expectedRevisionId } =
        PaidMediaProviderPreviewRequestSchema.parse(request.body);
      await respond(response, async () => {
        response.json(
          await service.providerPreview(
            applicationId,
            draftId,
            expectedRevisionId,
            operatorFrom(response).id,
          ),
        );
      });
    },
  );

  router.get<{ applicationId: string; draftId: string }>(
    "/:draftId/provider-previews",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const draftId = DraftIdSchema.parse(request.params.draftId);
      await respond(response, async () => {
        response.json({
          evidence: await service.providerPreviewHistory(
            applicationId,
            draftId,
          ),
        });
      });
    },
  );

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
