import {
  BilledToolRecoveryApplicationIdSchema,
  BilledToolRecoveryHistoryQuerySchema,
  BilledToolRecoveryHistorySchema,
} from "@lantern/contracts";
import type { PostgresBilledToolRecoveryHistoryStore } from "@lantern/db";
import { Router } from "express";

export function createBilledToolRecoveryHistoryRouter(
  store: Pick<PostgresBilledToolRecoveryHistoryStore, "list">,
): Router {
  const router = Router({ mergeParams: true });
  router.get<{ applicationId: string }>("/", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const applicationId = BilledToolRecoveryApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const query = BilledToolRecoveryHistoryQuerySchema.parse(request.query);
    const result = BilledToolRecoveryHistorySchema.safeParse(
      await store.list(applicationId, query),
    );
    if (!result.success)
      throw new Error("Invalid recovery history response", {
        cause: result.error,
      });
    if (
      result.data.applicationId !== applicationId ||
      result.data.items.length > query.limit ||
      result.data.items.some(
        (item) =>
          (query.requestId !== undefined &&
            item.requestId !== query.requestId) ||
          (query.billedToolCallId !== undefined &&
            item.billedToolCallId !== query.billedToolCallId),
      )
    )
      throw new Error("Recovery history scope or filter mismatch");
    response.json(result.data);
  });
  return router;
}
