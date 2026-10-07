import { Router } from "express";
import {
  ApplicationIdSchema,
  ExternalActionAdmissionHistoryQuerySchema,
  parseExternalActionAdmissionHistory,
} from "@lantern/contracts";
import type { PostgresExternalActionAdmissionReadStore } from "@lantern/db";
import { parseExternalActionTriage } from "@lantern/core";
import { z } from "zod";

/** Mounted only behind operator authentication. No mutation/replay methods. */
export function createExternalActionAdmissionsRouter(
  store: Pick<PostgresExternalActionAdmissionReadStore, "list" | "diagnose">,
): Router {
  const router = Router({ mergeParams: true });
  router.get<{ applicationId: string; actionId: string }>(
    "/actions/:actionId/triage",
    async (request, response) => {
      response.setHeader("Cache-Control", "no-store");
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const actionId = z.uuid().parse(request.params.actionId);
      z.object({}).strict().parse(request.query);
      const raw = await store.diagnose(applicationId, actionId);
      try {
        response.json(parseExternalActionTriage(applicationId, actionId, raw));
      } catch (cause) {
        throw new Error("Invalid action triage response", { cause });
      }
    },
  );
  router.get<{ applicationId: string }>("/", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const query = ExternalActionAdmissionHistoryQuerySchema.parse(
      request.query,
    );
    const raw = await store.list(applicationId, query);
    // Store/port corruption must reach the 500 handler, not the caller's 400 mapping.
    try {
      response.json(
        parseExternalActionAdmissionHistory(applicationId, query, raw),
      );
    } catch (cause) {
      throw new Error("Invalid admission history response", { cause });
    }
  });
  return router;
}
