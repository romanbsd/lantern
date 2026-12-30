import { Router } from "express";
import {
  ApplicationIdSchema,
  IntegrationConnectionEnabledSchema,
  IntegrationConnectionEndpointEnabledSchema,
  IntegrationConnectionEndpointIdSchema,
  IntegrationConnectionEndpointInputSchema,
  IntegrationConnectionIdSchema,
  IntegrationConnectionInputSchema,
  IntegrationConnectionPatchSchema,
  type IntegrationConnectionEndpointView,
} from "@lantern/contracts";
import type {
  IntegrationConnectionStore,
  SupportEventStore,
} from "@lantern/db";
import { operatorFrom } from "../http.js";
import type { IntegrationConnectionCommandService } from "../integration-connection-command-service.js";

export function createIntegrationConnectionsRouter(
  store: IntegrationConnectionStore,
  commands: Pick<
    IntegrationConnectionCommandService,
    | "createIntegrationConnection"
    | "updateIntegrationConnection"
    | "setIntegrationConnectionEnabled"
    | "checkIntegrationConnection"
    | "listIntegrationConnectionEndpoints"
    | "createIntegrationConnectionEndpoint"
    | "setIntegrationConnectionEndpointEnabled"
  >,
  supportEvents?: SupportEventStore,
  webhookPublicBaseUrl = "",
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
  if (supportEvents) {
    router.get<{ applicationId: string; connectionId: string }>(
      "/:connectionId/endpoints",
      async (request, response) => {
        const applicationId = ApplicationIdSchema.parse(
          request.params.applicationId,
        );
        const connectionId = IntegrationConnectionIdSchema.parse(
          request.params.connectionId,
        );
        const endpoints = await commands.listIntegrationConnectionEndpoints(
          applicationId,
          connectionId,
        );
        response.json({
          endpoints: endpoints.map((endpoint) =>
            presentEndpoint(endpoint, webhookPublicBaseUrl),
          ),
        });
      },
    );
    router.post<{ applicationId: string; connectionId: string }>(
      "/:connectionId/endpoints",
      async (request, response) => {
        const applicationId = ApplicationIdSchema.parse(
          request.params.applicationId,
        );
        const connectionId = IntegrationConnectionIdSchema.parse(
          request.params.connectionId,
        );
        const input = IntegrationConnectionEndpointInputSchema.parse(
          request.body,
        );
        const endpoint = await commands.createIntegrationConnectionEndpoint(
          applicationId,
          connectionId,
          input,
          operatorFrom(response).id,
        );
        response
          .status(201)
          .json(presentEndpoint(endpoint, webhookPublicBaseUrl));
      },
    );
    router.patch<{
      applicationId: string;
      connectionId: string;
      endpointId: string;
    }>(
      "/:connectionId/endpoints/:endpointId/enabled",
      async (request, response) => {
        const applicationId = ApplicationIdSchema.parse(
          request.params.applicationId,
        );
        const connectionId = IntegrationConnectionIdSchema.parse(
          request.params.connectionId,
        );
        const endpointId = IntegrationConnectionEndpointIdSchema.parse(
          request.params.endpointId,
        );
        const { enabled } = IntegrationConnectionEndpointEnabledSchema.parse(
          request.body,
        );
        const endpoint = await commands.setIntegrationConnectionEndpointEnabled(
          applicationId,
          connectionId,
          endpointId,
          enabled,
          operatorFrom(response).id,
        );
        response.json(presentEndpoint(endpoint, webhookPublicBaseUrl));
      },
    );
  }
  return router;
}

function presentEndpoint(
  endpoint: IntegrationConnectionEndpointView,
  baseUrl: string,
): { endpoint: IntegrationConnectionEndpointView; callbackUrl: string } {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  return {
    endpoint,
    callbackUrl: `${normalizedBase}${endpoint.callbackPath}`,
  };
}
