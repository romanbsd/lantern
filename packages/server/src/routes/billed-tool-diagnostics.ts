import {
  BilledToolRecoveryApplicationIdSchema,
  BilledToolRecoveryPreviewInputSchema,
  BilledToolDiagnosticQuerySchema,
  validateBilledToolDiagnostic,
} from "@lantern/contracts";
import type { PostgresBilledToolDiagnosticStore } from "@lantern/db";
import { Router } from "express";

export function createBilledToolDiagnosticsRouter(
  store: Pick<PostgresBilledToolDiagnosticStore, "get">,
): Router {
  const router = Router({ mergeParams: true });
  router.get<{ applicationId: string; billedToolCallId: string }>(
    "/:billedToolCallId/diagnostics",
    async (request, response) => {
      response.setHeader("Cache-Control", "no-store");
      const applicationId = BilledToolRecoveryApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const { billedToolCallId } = BilledToolRecoveryPreviewInputSchema.parse({
        billedToolCallId: request.params.billedToolCallId,
      });
      BilledToolDiagnosticQuerySchema.parse(request.query);
      response.json(
        validateBilledToolDiagnostic(
          await store.get(applicationId, billedToolCallId),
          applicationId,
          billedToolCallId,
        ),
      );
    },
  );
  return router;
}
