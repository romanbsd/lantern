import { Router } from "express";
import {
  BilledToolAmbiguousRequestSchema,
  BilledToolAuthorizeRequestSchema,
  BilledToolCallReferenceSchema,
  BilledToolCompletionRequestSchema,
} from "@lantern/contracts";
import type { BilledToolCallService } from "@lantern/agent-runtime";
import {
  requireActiveEveSession,
  type EveSessionLookup,
} from "./eve-session.js";

export function createBilledToolsRouter(options: {
  sessions: EveSessionLookup;
  service: BilledToolCallService;
}): Router {
  const router = Router();

  router.post("/authorize", async (request, response) => {
    const body = BilledToolAuthorizeRequestSchema.parse(request.body);
    const session = await requireActiveEveSession(
      request,
      response,
      options.sessions,
      body.toolId,
    );
    if (!session) return;
    response.json(await options.service.authorize(session, body));
  });

  router.post("/dispatch", async (request, response) => {
    const body = BilledToolCallReferenceSchema.parse(request.body);
    const session = await requireActiveEveSession(
      request,
      response,
      options.sessions,
      body.toolId,
    );
    if (!session) return;
    response.json({
      call: await options.service.dispatch(session, body.callId),
    });
  });

  router.post("/complete", async (request, response) => {
    const body = BilledToolCompletionRequestSchema.parse(request.body);
    const session = await requireActiveEveSession(
      request,
      response,
      options.sessions,
      body.toolId,
    );
    if (!session) return;
    response.json({
      call: await options.service.complete(session, body.callId, body.outcome),
    });
  });

  router.post("/ambiguous", async (request, response) => {
    const body = BilledToolAmbiguousRequestSchema.parse(request.body);
    const session = await requireActiveEveSession(
      request,
      response,
      options.sessions,
      body.toolId,
    );
    if (!session) return;
    response.status(409).json({
      call: await options.service.markAmbiguous(
        session,
        body.callId,
        body.reasonCode,
      ),
    });
  });

  return router;
}
