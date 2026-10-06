import {
  BilledToolRecoveryApplicationIdSchema,
  BilledToolRecoveryQueueQuerySchema,
  BilledToolRecoveryQueueSchema,
} from "@lantern/contracts";
import type { PostgresBilledToolRecoveryQueueStore } from "@lantern/db";
import { Router } from "express";

export function createBilledToolRecoveryQueueRouter(
  store: Pick<PostgresBilledToolRecoveryQueueStore, "list">,
): Router {
  const router = Router({ mergeParams: true });
  router.get<{ applicationId: string }>("/", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const applicationId = BilledToolRecoveryApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const result = BilledToolRecoveryQueueSchema.safeParse(
      await store.list(
        applicationId,
        BilledToolRecoveryQueueQuerySchema.parse(request.query),
      ),
    );
    if (!result.success)
      throw new Error("Invalid recovery queue response", {
        cause: result.error,
      });
    if (result.data.applicationId !== applicationId)
      throw new Error("Recovery queue scope mismatch");
    response.json(result.data);
  });
  return router;
}
