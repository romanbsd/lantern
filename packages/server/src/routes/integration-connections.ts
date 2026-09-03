import { Router } from "express";
import {
  ApplicationIdSchema,
  IntegrationConnectionEnabledSchema,
  IntegrationConnectionIdSchema,
  IntegrationConnectionInputSchema,
  IntegrationConnectionPatchSchema,
} from "@lantern/contracts";
import type { IntegrationConnectionStore } from "@lantern/db";
import { operatorFrom } from "../http.js";
import type { OperatorCommandService } from "../operator-command-service.js";

export function createIntegrationConnectionsRouter(
  store: IntegrationConnectionStore,
  commands: OperatorCommandService,
): Router {
  const router = Router({ mergeParams: true });
  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    response.json({ connections: await store.list(applicationId) });
  });
  router.post<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const input = IntegrationConnectionInputSchema.parse(request.body);
    const connection = await commands.createIntegrationConnection(
      applicationId,
      input,
      operatorFrom(response).id,
    );
    response.status(201).json({ connection });
  });
  router.patch<{ applicationId: string; connectionId: string }>(
    "/:connectionId",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const connectionId = IntegrationConnectionIdSchema.parse(
        request.params.connectionId,
      );
      const input = IntegrationConnectionPatchSchema.parse(request.body);
      response.json({
        connection: await commands.updateIntegrationConnection(
          applicationId,
          connectionId,
          input,
          operatorFrom(response).id,
        ),
      });
    },
  );
  router.put<{ applicationId: string; connectionId: string }>(
    "/:connectionId/enabled",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const connectionId = IntegrationConnectionIdSchema.parse(
        request.params.connectionId,
      );
      const { enabled } = IntegrationConnectionEnabledSchema.parse(
        request.body,
      );
      response.json({
        connection: await commands.setIntegrationConnectionEnabled(
          applicationId,
          connectionId,
          enabled,
          operatorFrom(response).id,
        ),
      });
    },
  );
  router.post<{ applicationId: string; connectionId: string }>(
    "/:connectionId/health-checks",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const connectionId = IntegrationConnectionIdSchema.parse(
        request.params.connectionId,
      );
      response.status(202).json({
        run: await commands.checkIntegrationConnection(
          applicationId,
          connectionId,
          operatorFrom(response).id,
        ),
      });
    },
  );
  return router;
}
