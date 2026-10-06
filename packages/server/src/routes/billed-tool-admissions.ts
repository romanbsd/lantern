import {
  ApplicationIdSchema,
  BilledToolAdmissionHistoryQuerySchema,
  BilledToolAdmissionHistorySchema,
} from "@lantern/contracts";
import type { PostgresBilledToolAdmissionReadStore } from "@lantern/db";
import { Router } from "express";

/** Mount behind the existing authenticated operator middleware, not the Eve tool API. */
export function createBilledToolAdmissionsRouter(
  store: Pick<PostgresBilledToolAdmissionReadStore, "list">,
): Router {
  const router = Router({ mergeParams: true });
  router.get<{ applicationId: string }>("/", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const parsed = BilledToolAdmissionHistorySchema.safeParse(
      await store.list(
        applicationId,
        BilledToolAdmissionHistoryQuerySchema.parse(request.query),
      ),
    );
    if (!parsed.success)
      throw new Error("Invalid admission history response", {
        cause: parsed.error,
      });
    const history = parsed.data;
    if (history.applicationId !== applicationId)
      throw new Error("Admission history scope mismatch");
    response.json(history);
  });
  return router;
}
