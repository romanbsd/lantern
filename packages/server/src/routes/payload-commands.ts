import { createHash, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { PayloadOperatorCommandRequestSchema } from "@lantern/contracts";
import { enrichLogContext, type LanternLogger } from "@lantern/observability";
import type { OperatorCommandService } from "../operator-command-service.js";

export function createPayloadCommandsRouter(options: {
  secrets: readonly string[];
  serviceId: string;
  commands: OperatorCommandService;
  logger: LanternLogger;
}): Router {
  const router = Router();

  router.post("/", async (request, response) => {
    const authorization = request.header("authorization") ?? "";
    const supplied = authorization.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length)
      : "";
    const serviceId = request.header("x-lantern-service-id") ?? "";
    const credentialsMatch = options.secrets
      .map((secret) => safeEqual(supplied, secret))
      .reduce((matched, candidate) => matched || candidate, false);
    const authenticated =
      safeEqual(serviceId, options.serviceId) && credentialsMatch;
    if (!authenticated) {
      options.logger.warn(
        { eventType: "payload.command.unauthorized", serviceId },
        "Rejected unauthenticated Payload command",
      );
      response.status(401).json({ error: "unauthorized" });
      return;
    }

    const input = PayloadOperatorCommandRequestSchema.parse(request.body);
    enrichLogContext({ actorKind: "human", actorId: input.actor.id });
    const result = await options.commands.execute(
      input.command,
      input.actor.id,
    );
    options.logger.info(
      {
        eventType: "payload.command.completed",
        commandType: input.command.type,
        actorId: input.actor.id,
        serviceId,
      },
      "Payload operator command completed",
    );
    response.json({ result });
  });

  return router;
}

function safeEqual(left: string, right: string): boolean {
  const leftDigest = createHash("sha256").update(left).digest();
  const rightDigest = createHash("sha256").update(right).digest();
  return timingSafeEqual(leftDigest, rightDigest);
}
