import {
  BilledToolRecoveryApplicationIdSchema,
  BilledToolRecoveryHistoryQuerySchema,
  validateBilledToolRecoveryHistory,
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
    response.json(
      validateBilledToolRecoveryHistory(
        await store.list(applicationId, query),
        applicationId,
        query,
      ),
    );
  });
  return router;
}
