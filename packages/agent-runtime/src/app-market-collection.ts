import { AppMarketMcpError, withStdioAppMarketMcp } from "@lantern/adapters";
import {
  parseCompanyDefinition,
  type Evidence,
  type IntegrationConnection,
  type JsonValue,
} from "@lantern/company-model";
import {
  AppMarketCollectionInputSchema,
  AppMarketEvidenceContentSchema,
  ObservationSchema,
  appMarketAccountIdentity,
  appMarketAdapterRevision,
  appMarketCollectionCapability,
  appMarketProvider,
  appMarketReadScope,
  type AppMarketResult,
  type Observation,
} from "@lantern/contracts";
import {
  PostgresEvidenceStore,
  PostgresIntegrationConnectionStore,
  PostgresLifecycleStore,
  canonicalSha256,
  type DatabaseClient,
  type IntegrationConnectionStore,
  type LifecycleSnapshot,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import { deterministicUuid } from "./deterministic-id.js";
import { NonRetryableAgentError } from "./execution-error.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

const SOURCE_URL = "https://itunes.apple.com/";
const CONFIDENCE = 0.65;
type CollectionInput = ReturnType<typeof AppMarketCollectionInputSchema.parse>;

export type AppMarketEvidenceStore = {
  record(evidence: Evidence): Promise<Evidence>;
};
export type AppMarketLifecycleStore = {
  snapshot(applicationId: string): Promise<LifecycleSnapshot>;
  createObservation(observation: Observation): Promise<Observation>;
};

export function createAppMarketCollectionHandler(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  evidence: AppMarketEvidenceStore;
  lifecycle: AppMarketLifecycleStore;
  collect(
    connection: IntegrationConnection,
    input: CollectionInput,
  ): Promise<AppMarketResult>;
  now?: () => Date;
}): AgentCapabilityHandler {
  const now = dependencies.now ?? (() => new Date());
  return async ({ run, progress }) => {
    const input = AppMarketCollectionInputSchema.parse(run.input);
    const connection = await dependencies.connections.get(
      run.applicationId,
      input.connectionId,
    );
    if (!connection)
      throw new NonRetryableAgentError("Integration connection not found");
    assertAuthorizedConnection(run, connection);

    await progress({
      stage: "app_market_collection_started",
      connectionId: connection.id,
      operation: input.operation.kind,
    });
    let result: AppMarketResult;
    try {
      result = await dependencies.collect(connection, input);
    } catch (error) {
      if (error instanceof AppMarketMcpError && !error.retryable) {
        throw new NonRetryableAgentError(error.message, { cause: error });
      }
      throw error;
    }

    const createdAt = now();
    const expiresAt = new Date(
      Date.parse(result.observedAt) + input.freshnessDays * 86_400_000,
    ).toISOString();
    const content = AppMarketEvidenceContentSchema.parse({
      ...result,
      schemaVersion: "1.0.0",
      epistemicStatus: "source_claim",
      captureMethod: "app_market_mcp",
      untrusted: true,
      confidence: CONFIDENCE,
    });
    const contentSha256 = canonicalSha256(content);
    const evidenceId = deterministicUuid(
      `app-market:${run.id}:${contentSha256}`,
    );
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId: run.companyId,
      applicationId: run.applicationId,
      createdAt: createdAt.toISOString(),
      createdBy: { kind: "service", id: "app-market-collection" },
      traceId: run.traceId,
      causationId: run.id,
      correlationId: run.correlationId ?? run.id,
      provenance: [
        {
          kind: "tool",
          source: SOURCE_URL,
          observedAt: result.observedAt,
          contentSha256,
          revision: `${appMarketAdapterRevision}:${canonicalSha256(result)}`,
        },
      ],
      source: `aso:app_market:${result.kind}`,
      observedAt: result.observedAt,
      content: content as JsonValue,
      contentSha256,
      confidence: CONFIDENCE,
      sensitivity: "public",
      artifactId: null,
      expiresAt,
    });
    await dependencies.evidence.record(evidence);

    const observation = ObservationSchema.parse({
      id: deterministicUuid(`app-market-observation:${evidenceId}`),
      applicationId: run.applicationId,
      observedAt: result.observedAt,
      sourceType: "web",
      statement: observationStatement(result),
      evidenceIds: [evidenceId],
      confidence: CONFIDENCE,
      expiresAt,
    });
    const snapshot = await dependencies.lifecycle.snapshot(run.applicationId);
    const existing = snapshot.observations.find(
      (item) => item.id === observation.id,
    );
    if (
      existing &&
      canonicalSha256(existing) !== canonicalSha256(observation)
    ) {
      throw new NonRetryableAgentError(
        `Observation ${observation.id} already exists with different content`,
      );
    }
    if (!existing) await dependencies.lifecycle.createObservation(observation);

    await progress({
      stage: "app_market_collection_recorded",
      evidenceId,
      observationId: observation.id,
      evidenceKind: result.kind,
    });
    return {
      evidenceId,
      observationIds: [observation.id],
      expiresAt,
      evidenceKind: result.kind,
    } satisfies JsonValue;
  };
}

export function registerAppMarketCollectionCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  options: { command?: string; args?: string[]; timeoutMs: number },
  logger: LanternLogger,
): void {
  const connections = new PostgresIntegrationConnectionStore(database.sql);
  runtime.register(
    appMarketCollectionCapability,
    createAppMarketCollectionHandler({
      connections,
      evidence: new PostgresEvidenceStore(database.sql),
      lifecycle: new PostgresLifecycleStore(database.sql),
      collect: async (_connection, input) => {
        if (!options.command)
          throw new AppMarketMcpError(
            "app-market-mcp command is not configured",
            "configuration",
            false,
          );
        return withStdioAppMarketMcp(
          {
            command: options.command,
            ...(options.args ? { args: options.args } : {}),
            timeoutMs: options.timeoutMs,
            logger,
          },
          async (client) => {
            await client.verify();
            return client.collect(input.country, input.operation);
          },
        );
      },
    }),
  );
}

function assertAuthorizedConnection(
  run: { applicationId: string; companyId: string },
  connection: IntegrationConnection,
): void {
  if (
    connection.scope !== "application" ||
    connection.applicationId !== run.applicationId ||
    connection.companyId !== run.companyId
  )
    throw new NonRetryableAgentError(
      "app-market-mcp connection is outside the run scope",
    );
  if (connection.provider !== appMarketProvider)
    throw new NonRetryableAgentError(
      "Integration connection is not app-market-mcp",
    );
  if (!connection.enabled || connection.health.status !== "healthy")
    throw new NonRetryableAgentError(
      "app-market-mcp connection is not healthy and enabled",
    );
  if (connection.secretRef)
    throw new NonRetryableAgentError("app-market-mcp must not use credentials");
  if (connection.accountIdentity !== appMarketAccountIdentity)
    throw new NonRetryableAgentError(
      "app-market-mcp account identity is invalid",
    );
  if (connection.manifestRevision !== appMarketAdapterRevision)
    throw new NonRetryableAgentError("app-market-mcp revision is not pinned");
  if (!connection.capabilities.includes(appMarketCollectionCapability))
    throw new NonRetryableAgentError(
      "app-market-mcp capability is not granted",
    );
  if (!connection.grantedScopes.includes(appMarketReadScope))
    throw new NonRetryableAgentError(
      "app-market-mcp read scope is not granted",
    );
}

function observationStatement(result: AppMarketResult): string {
  const label = result.kind.replace(/^app_store_/, "").replaceAll("_", " ");
  const subject =
    typeof result.query.keyword === "string"
      ? ` for “${result.query.keyword}”`
      : "";
  return `app-market-mcp source claim: Apple ${label}${subject} in ${result.country}; coverage is bounded to ${String(result.coverageLimit)} results.`;
}
