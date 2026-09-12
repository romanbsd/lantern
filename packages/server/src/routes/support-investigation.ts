import { randomUUID } from "node:crypto";
import { Router } from "express";
import {
  ApplicationIdSchema,
  ExternalChatwootIdSchema,
  IdempotencyKeySchema,
  IntegrationConnectionEndpointIdSchema,
  IntegrationConnectionIdSchema,
} from "@lantern/contracts";
import {
  SupportInvestigationEndpointNotFoundError,
  type ResolvedInvestigationEndpoint,
  type SupportInvestigationStore,
} from "@lantern/db";
import {
  ChatwootSupportProvider,
  SupportProviderError,
} from "@lantern/adapters";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import type { LanternLogger } from "@lantern/observability";
import { operatorFrom, requireTrustedOrigin } from "../http.js";

export type SupportInvestigationRouterDependencies = {
  store: SupportInvestigationStore;
  environment: NodeJS.ProcessEnv;
  chatwootAllowedHosts: readonly string[];
  chatwootTimeoutMs: number;
  trustedOrigins: readonly string[];
  logger: LanternLogger;
  now?: () => Date;
};

/**
 * Read-only investigation of a single conversation or message. Every write
 * this route performs is an append-only receipt/evidence record; it never
 * mutates the underlying Chatwoot conversation.
 */
export function createSupportInvestigationRouter(
  dependencies: SupportInvestigationRouterDependencies,
): Router {
  const router = Router({ mergeParams: true });
  const now = dependencies.now ?? (() => new Date());
  // Every response here is confidential support content backed by an audit
  // receipt/evidence write; caching would let a later read be satisfied
  // without going through recordConversationRead/recordMessageRead.
  router.use((_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    next();
  });
  // These handlers call an upstream provider and append durable
  // evidence/receipts/company events, so they are not "safe" methods in the
  // CSRF sense; a session cookie can still ride along on a cross-site
  // request. They are POST (not GET) specifically so browsers reliably send
  // Origin: a same-origin GET fetch omits Origin per the Fetch spec, which
  // would make an Origin-required GET route unusable from legitimate
  // same-origin callers. Pass an empty exemption list anyway, defensively,
  // in case a GET route is ever added to this router later.
  router.use(requireTrustedOrigin(dependencies.trustedOrigins, []));

  router.post<{
    applicationId: string;
    connectionId: string;
    endpointId: string;
    externalConversationId: string;
  }>(
    "/connections/:connectionId/endpoints/:endpointId/conversations/:externalConversationId",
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
      const externalConversationId = ExternalChatwootIdSchema.parse(
        request.params.externalConversationId,
      );
      const idempotencyKey = IdempotencyKeySchema.parse(
        request.header("idempotency-key"),
      );
      const traceId = randomUUID();
      const requestedAt = now().toISOString();

      const endpoint = await resolveBoundEndpoint(
        dependencies.store,
        applicationId,
        connectionId,
        endpointId,
      );

      // Checked before contacting Chatwoot: a retry of a request that
      // already completed must neither re-call the upstream API nor append
      // a duplicate evidence/receipt row.
      const replay = await dependencies.store.findConversationReceipt(
        endpoint,
        externalConversationId,
        idempotencyKey,
      );
      if (replay) {
        response.json({ conversation: replay });
        return;
      }

      const provider = createChatwootProvider(dependencies, endpoint);
      const snapshot = await provider.getConversation(externalConversationId);

      const conversation = await dependencies.store.recordConversationRead({
        endpoint,
        actorId: operatorFrom(response).id,
        traceId,
        requestedAt,
        idempotencyKey,
        externalConversationId,
        snapshot: {
          providerConversationId: snapshot.providerConversationId,
          status: snapshot.status,
          priority: snapshot.priority,
          labels: snapshot.labels,
          createdAt: snapshot.createdAt,
          updatedAt: snapshot.updatedAt,
          embeddedMessageCount: snapshot.embeddedMessageCount,
          responseSha256: snapshot.responseSha256,
        },
      });
      response.json({ conversation });
    },
  );

  router.post<{
    applicationId: string;
    connectionId: string;
    endpointId: string;
    externalConversationId: string;
    externalMessageId: string;
  }>(
    "/connections/:connectionId/endpoints/:endpointId/conversations/:externalConversationId/messages/:externalMessageId",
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
      const externalConversationId = ExternalChatwootIdSchema.parse(
        request.params.externalConversationId,
      );
      const externalMessageId = ExternalChatwootIdSchema.parse(
        request.params.externalMessageId,
      );
      const idempotencyKey = IdempotencyKeySchema.parse(
        request.header("idempotency-key"),
      );
      const traceId = randomUUID();
      const requestedAt = now().toISOString();

      const endpoint = await resolveBoundEndpoint(
        dependencies.store,
        applicationId,
        connectionId,
        endpointId,
      );

      // See the equivalent pre-check on the conversation route above.
      const replay = await dependencies.store.findMessageReceipt(
        endpoint,
        externalConversationId,
        externalMessageId,
        idempotencyKey,
      );
      if (replay) {
        response.json({ message: replay });
        return;
      }

      const provider = createChatwootProvider(dependencies, endpoint);
      const snapshot = await provider.getMessage(
        externalConversationId,
        externalMessageId,
      );

      const message = await dependencies.store.recordMessageRead({
        endpoint,
        actorId: operatorFrom(response).id,
        traceId,
        requestedAt,
        idempotencyKey,
        externalConversationId,
        externalMessageId,
        snapshot: {
          providerConversationId: snapshot.providerConversationId,
          providerMessageId: snapshot.providerMessageId,
          direction: snapshot.direction,
          isPrivate: snapshot.isPrivate,
          occurredAt: snapshot.occurredAt,
          providerUpdatedAt: snapshot.providerUpdatedAt,
          contentState: snapshot.contentState,
          text: snapshot.text,
          redactions: snapshot.redactions,
          attachmentCount: snapshot.attachmentCount,
          attachmentBytes: snapshot.attachmentBytes,
          responseSha256: snapshot.responseSha256,
        },
      });
      response.json({ message });
    },
  );

  return router;
}

async function resolveBoundEndpoint(
  store: SupportInvestigationStore,
  applicationId: string,
  connectionId: string,
  endpointId: string,
): Promise<ResolvedInvestigationEndpoint> {
  const endpoint = await store.resolveEndpoint(applicationId, endpointId);
  // The path-level connectionId must match the endpoint's own connection;
  // a mismatch is indistinguishable from an unknown endpoint to the caller.
  if (endpoint?.connectionId !== connectionId)
    throw new SupportInvestigationEndpointNotFoundError(
      "Support investigation endpoint was not found",
    );
  return endpoint;
}

function createChatwootProvider(
  dependencies: SupportInvestigationRouterDependencies,
  endpoint: ResolvedInvestigationEndpoint,
): ChatwootSupportProvider {
  if (!endpoint.secretRef)
    throw new SupportProviderError(
      "Chatwoot connection has no API-token secret reference",
      "authentication",
    );
  let token: string;
  try {
    token = resolveSecret(dependencies.environment, {
      name: endpoint.secretRef,
    }).reveal();
  } catch (error) {
    if (error instanceof SecretResolutionError)
      throw new SupportProviderError(
        "Chatwoot API token cannot be resolved",
        "authentication",
        { cause: error },
      );
    throw error;
  }
  return new ChatwootSupportProvider(
    endpoint.accountIdentity,
    token,
    dependencies.chatwootAllowedHosts,
    dependencies.chatwootTimeoutMs,
    endpoint.externalEndpointId,
    fetch,
    dependencies.logger.child({ component: "chatwoot-support-investigation" }),
  );
}
