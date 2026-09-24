import { ApplicationIdSchema } from "@lantern/contracts";
import { Router } from "express";
import { z } from "zod";
import type { SupportProductSignalService } from "../support-product-signal-service.js";

export function createSupportProductSignalsRouter(
  signals: SupportProductSignalService,
): Router {
  const router = Router({ mergeParams: true });
  router.use((_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    next();
  });

  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    response.json({ signals: await signals.listSignals(applicationId) });
  });

  router.get<{ applicationId: string; signalId: string }>(
    "/:signalId",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const signalId = z.uuid().parse(request.params.signalId);
      response.json({
        signal: await signals.getSignal(applicationId, signalId),
      });
    },
  );

  router.get<{ applicationId: string; signalId: string }>(
    "/:signalId/history",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const signalId = z.uuid().parse(request.params.signalId);
      response.json({
        events: await signals.signalHistory(applicationId, signalId),
      });
    },
  );

  return router;
}

export function createSupportProductClustersRouter(
  signals: SupportProductSignalService,
): Router {
  const router = Router({ mergeParams: true });
  router.use((_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    next();
  });

  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    response.json({ clusters: await signals.listClusters(applicationId) });
  });

  router.get<{ applicationId: string; clusterId: string }>(
    "/:clusterId/history",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const clusterId = z.uuid().parse(request.params.clusterId);
      response.json({
        events: await signals.clusterHistory(applicationId, clusterId),
      });
    },
  );

  router.get<{ applicationId: string; clusterId: string }>(
    "/:clusterId/materialization",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const clusterId = z.uuid().parse(request.params.clusterId);
      response.json({
        materialization: await signals.materialization(
          applicationId,
          clusterId,
        ),
      });
    },
  );

  router.get<{ applicationId: string; clusterId: string }>(
    "/:clusterId",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const clusterId = z.uuid().parse(request.params.clusterId);
      response.json({
        cluster: await signals.getCluster(applicationId, clusterId),
      });
    },
  );

  return router;
}
