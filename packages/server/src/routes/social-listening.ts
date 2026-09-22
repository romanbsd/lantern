import { ApplicationIdSchema } from "@lantern/contracts";
import type { SocialListeningStore } from "@lantern/db";
import { Router } from "express";
import { z } from "zod";

const limitQuerySchema = z.coerce.number().int().min(1).max(200).optional();

export function createSocialListeningRouter(
  store: Pick<SocialListeningStore, "listMentions">,
): Router {
  const router = Router({ mergeParams: true });
  router.get<{ applicationId: string }>(
    "/mentions",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const includeDeleted = request.query.includeDeleted === "true";
      const limit = limitQuerySchema.parse(request.query.limit);
      const mentions = await store.listMentions(applicationId, {
        ...(limit !== undefined ? { limit } : {}),
        includeDeleted,
      });
      response.json({ mentions });
    },
  );
  return router;
}
