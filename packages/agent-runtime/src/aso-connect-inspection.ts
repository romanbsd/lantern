import { AsoConnectError, withStdioAsoConnect } from "@lantern/adapters";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  parseCompanyDefinition,
  type Evidence,
  type IntegrationConnection,
  type JsonValue,
} from "@lantern/company-model";
import {
  ApplicationConfigurationSchema,
  AsoConnectEvidenceContentSchema,
  AsoConnectInspectionInputSchema,
  asoConnectAccountIdentity,
  asoConnectAdapterRevision,
  asoConnectCapability,
  asoConnectMetadataReadScope,
  asoConnectProvider,
  asoConnectValidationScope,
  type AsoConnectResult,
  type StoreListingProposal,
} from "@lantern/contracts";
import {
  PostgresEvidenceStore,
  PostgresIntegrationConnectionStore,
  PostgresStoreListingStore,
  canonicalSha256,
  type DatabaseClient,
  type IntegrationConnectionStore,
  type StoreListingStore,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import { deterministicUuid } from "./deterministic-id.js";
import { NonRetryableAgentError } from "./execution-error.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

const CONFIDENCE = 0.9;

export type AsoConnectEvidenceStore = {
  record(evidence: Evidence): Promise<Evidence>;
};

export function createAsoConnectInspectionHandler(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  listings: Pick<StoreListingStore, "requireCurrentProposal">;
  evidence: AsoConnectEvidenceStore;
  loadConfiguration(applicationId: string): Promise<unknown>;
  inspect(input: {
    connection: IntegrationConnection;
    bundleId: string;
    locale?: string;
    proposal?: StoreListingProposal;
  }): Promise<Exclude<AsoConnectResult, { kind: "metadata_publication" }>>;
  logger?: LanternLogger;
  now?: () => Date;
}): AgentCapabilityHandler {
  const now = dependencies.now ?? (() => new Date());
  return async ({ run, progress }) => {
    const input = AsoConnectInspectionInputSchema.parse(run.input);
    const [connection, rawConfiguration] = await Promise.all([
      dependencies.connections.get(run.applicationId, input.connectionId),
      dependencies.loadConfiguration(run.applicationId),
    ]);
    if (!connection)
      throw new NonRetryableAgentError("Integration connection not found");
    const parsedConfiguration =
      ApplicationConfigurationSchema.safeParse(rawConfiguration);
    if (!parsedConfiguration.success) {
      throw new NonRetryableAgentError(
        "Application configuration is missing or invalid for ASO inspection",
      );
    }
    const bundleId = parsedConfiguration.data.packageIdentifiers.iosBundleId;
    if (!bundleId)
      throw new NonRetryableAgentError(
        "Application iOS bundle ID is required for ASO inspection",
      );
    assertAuthorizedConnection(run, input.operation.kind, connection, bundleId);

    let proposal: StoreListingProposal | undefined;
    if (input.operation.kind === "validate_proposal") {
      proposal = await dependencies.listings.requireCurrentProposal(
        run.applicationId,
        input.operation.proposalId,
      );
      const configuredAppId = parsedConfiguration.data.stores.appleAppId;
      if (
        proposal.platform !== "apple_app_store" ||
        !configuredAppId ||
        proposal.externalAppId !== configuredAppId
      ) {
        throw new NonRetryableAgentError(
          "Store listing proposal is outside the configured Apple application scope",
        );
      }
    }

    await progress({
      stage: "aso_connect_inspection_started",
      connectionId: connection.id,
      operation: input.operation.kind,
      ...(proposal ? { proposalId: proposal.id } : {}),
    });

    let result: AsoConnectResult;
    try {
      result = await dependencies.inspect({
        connection,
        bundleId,
        ...(input.operation.kind === "current_metadata"
          ? { locale: input.operation.locale }
          : {}),
        ...(proposal ? { proposal } : {}),
      });
    } catch (error) {
      dependencies.logger?.warn(
        {
          eventType: "aso_connect.inspection_failed",
          applicationId: run.applicationId,
          connectionId: connection.id,
          errorCode:
            error instanceof AsoConnectError
              ? `aso_connect.${error.kind}`
              : "aso_connect.unavailable",
        },
        "ASO Connect inspection failed",
      );
      if (error instanceof AsoConnectError && !error.retryable) {
        throw new NonRetryableAgentError(error.message, { cause: error });
      }
      throw error;
    }

    const observedAt = now().toISOString();
    const content = AsoConnectEvidenceContentSchema.parse({
      ...result,
      schemaVersion: "1.0.0",
      epistemicStatus: "source_claim",
      captureMethod: "aso_connect_mcp",
      untrusted: true,
    });
    const contentSha256 = canonicalSha256(content);
    const evidenceId = deterministicUuid(
      `aso-connect:${run.id}:${contentSha256}`,
    );
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId: run.companyId,
      applicationId: run.applicationId,
      createdAt: observedAt,
      createdBy: { kind: "service", id: "aso-connect-inspection" },
      traceId: run.traceId,
      causationId: run.id,
      correlationId: run.correlationId ?? run.id,
      provenance: [
        {
          kind: "tool",
          source: asoConnectProvider,
          observedAt: result.observedAt,
          contentSha256: canonicalSha256(result),
          revision: asoConnectAdapterRevision,
        },
      ],
      source: `aso:aso_connect:${result.kind}`,
      observedAt: result.observedAt,
      content: content as JsonValue,
      contentSha256,
      confidence: CONFIDENCE,
      sensitivity: "internal",
      artifactId: null,
      expiresAt:
        result.kind === "metadata_validation"
          ? null
          : new Date(
              Date.parse(result.observedAt) + input.freshnessDays * 86_400_000,
            ).toISOString(),
    });
    await dependencies.evidence.record(evidence);
    await progress({
      stage: "aso_connect_inspection_recorded",
      evidenceId,
      resultKind: result.kind,
    });
    return {
      evidenceId,
      resultKind: result.kind,
      ...(result.kind === "metadata_validation"
        ? {
            proposalId: result.proposalId,
            proposalContentSha256: result.proposalContentSha256,
            valid: result.valid,
          }
        : {
            bundleId: result.bundleId,
            locale: result.requestedLocale,
            exactLocale: result.current !== null,
          }),
    } satisfies JsonValue;
  };
}

export function registerAsoConnectInspectionCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  options: {
    command?: string;
    args?: readonly string[];
    nodeCommand?: string;
    timeoutMs: number;
  },
  logger: LanternLogger,
): void {
  runtime.register(
    asoConnectCapability,
    createAsoConnectInspectionHandler({
      connections: new PostgresIntegrationConnectionStore(database.sql),
      listings: new PostgresStoreListingStore(database.sql),
      evidence: new PostgresEvidenceStore(database.sql),
      logger,
      loadConfiguration: async (applicationId) => {
        const rows = await database.sql<Array<{ configuration: unknown }>>`
          SELECT configuration FROM application_configurations
          WHERE application_id = ${applicationId}
        `;
        return rows[0]?.configuration;
      },
      inspect: async ({ connection, bundleId, locale, proposal }) => {
        if (!options.command) {
          throw new AsoConnectError(
            "ASO Connect command is not configured",
            "configuration",
            false,
          );
        }
        let secretJson: string | undefined;
        if (locale) {
          if (!connection.secretRef) {
            throw new AsoConnectError(
              "ASO Connect metadata read requires an API-key secret reference",
              "configuration",
              false,
            );
          }
          try {
            secretJson = resolveSecret(environment, {
              name: connection.secretRef,
            }).reveal();
          } catch (error) {
            if (error instanceof SecretResolutionError) {
              throw new AsoConnectError(
                "ASO Connect API-key secret cannot be resolved",
                "configuration",
                false,
                { cause: error },
              );
            }
            throw error;
          }
        }
        return withStdioAsoConnect(
          {
            command: options.command,
            ...(options.args ? { args: options.args } : {}),
            timeoutMs: options.timeoutMs,
            ...(secretJson ? { secretJson } : {}),
            ...(options.nodeCommand
              ? { nodeCommand: options.nodeCommand }
              : {}),
            logger,
          },
          async (client) => {
            if (proposal) return client.validateProposal(proposal);
            if (locale) return client.getCurrentMetadata(bundleId, locale);
            throw new AsoConnectError(
              "ASO Connect operation is incomplete",
              "configuration",
              false,
            );
          },
        );
      },
    }),
  );
}

function assertAuthorizedConnection(
  run: { applicationId: string; companyId: string },
  operation: "validate_proposal" | "current_metadata",
  connection: IntegrationConnection,
  bundleId: string,
): void {
  if (
    connection.scope !== "application" ||
    connection.applicationId !== run.applicationId ||
    connection.companyId !== run.companyId
  ) {
    throw new NonRetryableAgentError(
      "ASO Connect connection is outside the run scope",
    );
  }
  if (connection.provider !== asoConnectProvider)
    throw new NonRetryableAgentError(
      "Integration connection is not ASO Connect",
    );
  if (!connection.enabled || connection.health.status !== "healthy") {
    throw new NonRetryableAgentError(
      "ASO Connect connection is not healthy and enabled",
    );
  }
  if (connection.accountIdentity !== asoConnectAccountIdentity(bundleId)) {
    throw new NonRetryableAgentError(
      "ASO Connect account identity does not match the configured iOS application",
    );
  }
  if (connection.manifestRevision !== asoConnectAdapterRevision)
    throw new NonRetryableAgentError("ASO Connect revision is not pinned");
  if (!connection.capabilities.includes(asoConnectCapability))
    throw new NonRetryableAgentError("ASO Connect capability is not granted");
  const requiredScope =
    operation === "validate_proposal"
      ? asoConnectValidationScope
      : asoConnectMetadataReadScope;
  if (!connection.grantedScopes.includes(requiredScope))
    throw new NonRetryableAgentError(
      "ASO Connect operation scope is not granted",
    );
  if (operation === "current_metadata" && !connection.secretRef) {
    throw new NonRetryableAgentError(
      "ASO Connect metadata read requires credentials",
    );
  }
}
