import { Router, type RequestHandler } from "express";
import { ApplicationIdSchema } from "@lantern/contracts";
import type { MarketScoutingCommandService } from "../market-scouting-command-service.js";

export function createMarketScoutingRouter(
  service: Pick<MarketScoutingCommandService, "status">,
): Router {
  const router = Router({ mergeParams: true });
  router.get<{ applicationId: string }>(
    "/",
    createMarketScoutingStatusHandler(service),
  );
  return router;
}

function createMarketScoutingStatusHandler(
  service: Pick<MarketScoutingCommandService, "status">,
): RequestHandler<{ applicationId: string }> {
  return async (request, response, next) => {
    try {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      response.json(await service.status(applicationId));
    } catch (error) {
      next(error);
    }
  };
}
