import { Router } from "express";
import { canonicalSha256 } from "@lantern/core";
import { PayloadOperatorCommandRequestSchema } from "@lantern/contracts";
import { enrichLogContext, type LanternLogger } from "@lantern/observability";
import type { OperatorCommandService } from "../operator-command-service.js";
import { createPayloadServiceAuth } from "../payload-service-auth.js";

export function createPayloadCommandsRouter(options: {
  secrets: readonly string[];
  serviceId: string;
  commands: OperatorCommandService;
  logger: LanternLogger;
}): Router {
  const router = Router();

  router.use(
    createPayloadServiceAuth({
      secrets: options.secrets,
      serviceId: options.serviceId,
      logger: options.logger,
      eventType: "payload.command.unauthorized",
      message: "Rejected unauthenticated Payload command",
    }),
  );

  router.post("/", async (request, response) => {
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
        serviceId: options.serviceId,
      },
      "Payload operator command completed",
    );
    response.json({
      result,
      ...(input.command.type === "social_publication.recovery.attribute"
        ? { attributionSha256: canonicalSha256(result) }
        : {}),
    });
  });

  return router;
}
