import type { UnifapiSerpEvidenceProjector } from "@lantern/agent-runtime";
import { EveToolCallIdSchema, unifapiPublicDataTool } from "@lantern/contracts";
import { Router } from "express";
import { z } from "zod";
import {
  requireActiveEveSession,
  type EveSessionLookup,
} from "./eve-session.js";

const ProjectionRequestSchema = z
  .object({
    callId: EveToolCallIdSchema,
    toolId: z.literal(unifapiPublicDataTool),
  })
  .strict();

export function createUnifapiRouter(options: {
  sessions: EveSessionLookup;
  projector: Pick<UnifapiSerpEvidenceProjector, "project">;
}): Router {
  const router = Router();
  router.post("/serp-evidence", async (request, response) => {
    const body = ProjectionRequestSchema.parse(request.body);
    const session = await requireActiveEveSession(
      request,
      response,
      options.sessions,
      body.toolId,
    );
    if (!session) return;
    response.json({
      projection: await options.projector.project(session, body.callId),
    });
  });
  return router;
}
