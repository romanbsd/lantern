import {
  chatwootHumanAssistCapability,
  chatwootHumanAssistScope,
  chatwootAcknowledgeCapability,
  SupportAcknowledgementActionRequestSchema,
  chatwootProvider,
  SupportHumanAssistActionRequestSchema,
} from "@lantern/contracts";
import {
  canonicalSha256,
  PostgresEvidenceStore,
  PostgresIntegrationConnectionStore,
  PostgresSupportEventStore,
  PostgresSupportAcknowledgementStore,
  SupportAcknowledgementRefusedError,
  type DatabaseClient,
} from "@lantern/db";
import {
  ChatwootSupportActionError,
  ChatwootSupportActions,
} from "@lantern/adapters";
import type { LanternLogger } from "@lantern/observability";
import { resolveSecret } from "@lantern/config";
import {
  ExternalActionExecutionError,
  type ExternalActionAdapter,
  type ExternalActionAdapterRegistry,
} from "./external-action-runtime.js";

export function registerChatwootSupportActionAdapter(
  registry: ExternalActionAdapterRegistry,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  options: {
    timeoutMs: number;
    allowedHosts: readonly string[];
  },
  logger: LanternLogger,
): void {
  const connections = new PostgresIntegrationConnectionStore(database.sql);
  const endpoints = new PostgresSupportEventStore(database.sql);
  const evidence = new PostgresEvidenceStore(database.sql);
  registry.register(
    chatwootHumanAssistCapability,
    createChatwootSupportActionAdapter({
      connections,
      endpoints,
      evidence,
      loadApplication: async (applicationId) => {
        const rows = await database.sql<
          Array<{ status: string; external_actions_enabled: boolean }>
        >`
          SELECT app.status, controls.external_actions_enabled
            FROM applications app
            JOIN application_controls controls
              ON controls.application_id = app.id
           WHERE app.id = ${applicationId}
           LIMIT 1
        `;
        const row = rows[0];
        if (!row) return null;
        return {
          status: row.status,
          externalActionsEnabled: row.external_actions_enabled,
        };
      },
      loadSecret: (reference) =>
        resolveSecret(environment, {
          name: reference,
          maxBytes: 8_192,
        }).reveal(),
      allowedHosts: options.allowedHosts,
      timeoutMs: options.timeoutMs,
      logger,
    }),
    { policyAdmission: "approval_only" },
    // A write whose outcome might be unknown must not be replayed after an
    // expired lease. Reconciliation is manual via external_action.resolve.
  );
}

/** Public acknowledgements use separate authority, request schema, and dispatch checks. */
export function registerChatwootSupportAcknowledgementAdapter(
  registry: ExternalActionAdapterRegistry,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  options: { timeoutMs: number; allowedHosts: readonly string[] },
  logger: LanternLogger,
): void {
  registry.register(
    chatwootAcknowledgeCapability,
    {
      async execute(context) {
        try {
          const parsed = SupportAcknowledgementActionRequestSchema.safeParse(
            context.action.request,
          );
          if (
            !parsed.success ||
            canonicalSha256(parsed.data) !== context.action.requestSha256 ||
            parsed.data.applicationId !== context.action.applicationId ||
            context.action.status !== "executing" ||
            !context.action.approvalId ||
            context.action.riskClass !== 3
          )
            throw new ExternalActionExecutionError(
              "Chatwoot acknowledgement request integrity failed",
              "malformed",
              false,
              false,
            );
          const request = parsed.data;
          const dispatchAuthorization =
            await new PostgresSupportAcknowledgementStore(
              database.sql,
            ).authorizeDispatch(context.action.id, request);
          if (!dispatchAuthorization)
            throw new ChatwootSupportActionError(
              "Chatwoot acknowledgement authorization changed",
              "authorization_scope",
              "before_dispatch",
            );
          const dispatchClient = new ChatwootSupportActions(
            dispatchAuthorization.accountIdentity,
            resolveSecret(environment, {
              name: dispatchAuthorization.secretRef,
              maxBytes: 8_192,
            }).reveal(),
            options.allowedHosts,
            options.timeoutMs,
            dispatchAuthorization.inboxId,
            fetch,
            logger,
          );
          return await dispatchClient.executeWebsiteAcknowledgement(
            request,
            context.signal,
          );
        } catch (error) {
          if (error instanceof SupportAcknowledgementRefusedError) {
            throw new ExternalActionExecutionError(
              error.message,
              "authorization_scope",
              false,
              false,
              { cause: error },
            );
          }
          throw toExecutionError(error);
        }
      },
    },
    { policyAdmission: "approval_only" },
  );
}

export function createChatwootSupportActionAdapter(dependencies: {
  connections: Pick<PostgresIntegrationConnectionStore, "get">;
  endpoints: Pick<PostgresSupportEventStore, "listEndpoints">;
  evidence: Pick<PostgresEvidenceStore, "get">;
  loadApplication: (
    applicationId: string,
  ) => Promise<{ status: string; externalActionsEnabled: boolean } | null>;
  loadSecret: (secretRef: string) => string;
  allowedHosts: readonly string[];
  timeoutMs: number;
  logger?: LanternLogger;
  fetchImplementation?: typeof fetch;
}): ExternalActionAdapter {
  return {
    async execute(context) {
      try {
        const parsed = SupportHumanAssistActionRequestSchema.safeParse(
          context.action.request,
        );
        if (
          !parsed.success ||
          canonicalSha256(parsed.data) !== context.action.requestSha256 ||
          parsed.data.applicationId !== context.action.applicationId
        ) {
          throw new ExternalActionExecutionError(
            "Chatwoot human-assist request digest is invalid",
            "malformed",
            false,
            false,
          );
        }
        const request = parsed.data;
        const [application, connection, endpointList] = await Promise.all([
          dependencies.loadApplication(request.applicationId),
          dependencies.connections.get(
            request.applicationId,
            request.connectionId,
          ),
          dependencies.endpoints.listEndpoints(
            request.applicationId,
            request.connectionId,
          ),
        ]);
        const endpoint = endpointList.find(
          (candidate) => candidate.id === request.endpointId,
        );
        if (
          application?.status !== "active" ||
          !application.externalActionsEnabled ||
          connection?.provider !== chatwootProvider ||
          connection.scope !== "application" ||
          !connection.enabled ||
          connection.health.status !== "healthy" ||
          connection.accountIdentity !== request.accountIdentity ||
          !connection.secretRef ||
          !connection.capabilities.includes(chatwootHumanAssistCapability) ||
          !connection.grantedScopes.includes(chatwootHumanAssistScope) ||
          !endpoint ||
          !endpoint.enabled ||
          endpoint.provider !== chatwootProvider ||
          endpoint.externalAccountId !== request.externalAccountId ||
          endpoint.externalEndpointId !== request.externalInboxId
        ) {
          throw new ChatwootSupportActionError(
            "Chatwoot human-assist binding is no longer authorized",
            "authorization_scope",
            "before_dispatch",
          );
        }
        const evidenceRecords = await Promise.all(
          request.evidenceIds.map((evidenceId) =>
            dependencies.evidence.get(request.applicationId, evidenceId),
          ),
        );
        if (
          evidenceRecords.some(
            (record) => record?.applicationId !== request.applicationId,
          )
        ) {
          throw new ChatwootSupportActionError(
            "Cited evidence is no longer available for this application",
            "authorization_scope",
            "before_dispatch",
          );
        }
        const client = new ChatwootSupportActions(
          connection.accountIdentity,
          dependencies.loadSecret(connection.secretRef),
          dependencies.allowedHosts,
          dependencies.timeoutMs,
          endpoint.externalEndpointId,
          dependencies.fetchImplementation,
          dependencies.logger,
        );
        const result = await client.execute(request, context.signal);
        return {
          response: result,
          providerReference: result.providerReference,
        };
      } catch (error) {
        throw toExecutionError(error);
      }
    },
  };
}

function toExecutionError(error: unknown): ExternalActionExecutionError {
  if (error instanceof ExternalActionExecutionError) return error;
  if (error instanceof ChatwootSupportActionError) {
    const after = error.phase === "after_dispatch";
    const retryable =
      !after && (error.code === "outage" || error.code === "rate_limit");
    return new ExternalActionExecutionError(
      error.message,
      error.code,
      retryable,
      after,
      { cause: error },
    );
  }
  return new ExternalActionExecutionError(
    error instanceof Error ? error.message : "Chatwoot human-assist failed",
    "outage",
    true,
    false,
    { cause: error },
  );
}
