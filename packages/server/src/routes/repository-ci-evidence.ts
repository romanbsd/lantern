import {
  ApplicationIdSchema,
  RepositoryCiItemTypeSchema,
} from "@lantern/contracts";
import type { RepositoryCiEvidenceStore } from "@lantern/db";
import { Router } from "express";
import { z } from "zod";

const limitQuerySchema = z.coerce.number().int().min(1).max(200).optional();
const itemTypeQuerySchema = RepositoryCiItemTypeSchema.optional();
const bindingIdSchema = z.uuid();

export function createRepositoryCiEvidenceRouter(
  store: Pick<RepositoryCiEvidenceStore, "listBindings" | "listItems">,
): Router {
  const router = Router({ mergeParams: true });

  router.get<{ applicationId: string }>(
    "/bindings",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const bindings = await store.listBindings(applicationId);
      response.json({ bindings });
    },
  );

  router.get<{ applicationId: string; bindingId: string }>(
    "/bindings/:bindingId/items",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const bindingId = bindingIdSchema.parse(request.params.bindingId);
      const itemType = itemTypeQuerySchema.parse(request.query.itemType);
      const limit = limitQuerySchema.parse(request.query.limit);
      const items = await store.listItems(applicationId, bindingId, {
        ...(itemType !== undefined ? { itemType } : {}),
        ...(limit !== undefined ? { limit } : {}),
      });
      response.json({ items });
    },
  );

  return router;
}
