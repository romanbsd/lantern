import type {
  Evidence,
  ExternalAction,
  IntegrationConnection,
  JsonValue,
} from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import { GooglePlayMcpError, withStdioGooglePlayMcp } from "@lantern/adapters";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  ApplicationConfigurationSchema,
  GooglePlayOpenTestingActionRequestSchema,
  GooglePlayReleaseLifecycleCollectionInputSchema,
  GooglePlayReleaseLifecycleEvidenceContentSchema,
  googlePlayMcpProvider,
  googlePlayOpenTestingPromotionCapability,
  googlePlayPublisherScope,
  googlePlayReleaseLifecycleCollectionCapability,
  parseGooglePlayAccountIdentity,
  type GooglePlayReleaseLifecycleObservation,
} from "@lantern/contracts";
import {
  canonicalSha256,
  PostgresEvidenceStore,
  PostgresExternalActionStore,
  PostgresIntegrationConnectionStore,
  type DatabaseClient,
  type IntegrationConnectionStore,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import { deterministicUuid } from "./deterministic-id.js";
import { NonRetryableAgentError } from "./execution-error.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

type ApplicationState = {
  companyId: string;
  status: string;
  configuration: unknown;
};

type PriorObservation = {
  evidenceId: string;
  observedAt: string;
};

export function createGooglePlayReleaseLifecycleHandler(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  listActions(applicationId: string): Promise<readonly ExternalAction[]>;
  loadApplication(applicationId: string): Promise<ApplicationState | null>;
  listPriorObservations(
    applicationId: string,
    promotionActionId: string,
  ): Promise<readonly PriorObservation[]>;
  observe(input: {
    connection: IntegrationConnection;
    packageName: string;
    track: string;
    versionCode: number;
  }): Promise<GooglePlayReleaseLifecycleObservation>;
  recordEvidence(evidence: Evidence): Promise<Evidence>;
  expectedManifestRevision: string;
}): AgentCapabilityHandler {
  return async ({ run, progress }) => {
    const input = GooglePlayReleaseLifecycleCollectionInputSchema.parse(
      run.input,
    );
    const [application, connection, actions, priorObservations] =
      await Promise.all([
        dependencies.loadApplication(run.applicationId),
        dependencies.connections.get(run.applicationId, input.connectionId),
        dependencies.listActions(run.applicationId),
        dependencies.listPriorObservations(
          run.applicationId,
          input.promotionActionId,
        ),
      ]);
    if (!application || !connection) {
      throw new NonRetryableAgentError(
        "Google Play lifecycle application or connection was not found",
      );
    }
    const sourceAction = actions.find(
      (candidate) => candidate.id === input.promotionActionId,
    );
    const sourceRequest = GooglePlayOpenTestingActionRequestSchema.safeParse(
      sourceAction?.request,
    );
    if (!sourceAction) {
      throw new NonRetryableAgentError(
        "Google Play lifecycle source promotion is no longer an exact reconciled match",
      );
    }
    if (
      sourceAction.companyId !== run.companyId ||
      sourceAction.applicationId !== run.applicationId ||
      sourceAction.status !== "succeeded" ||
      sourceAction.capability !== googlePlayOpenTestingPromotionCapability ||
      sourceAction.requestSha256 !== input.promotionRequestSha256 ||
      !sourceRequest.success
    ) {
      throw new NonRetryableAgentError(
        "Google Play lifecycle source promotion is no longer an exact reconciled match",
      );
    }
    const request = sourceRequest.data;
    if (
      canonicalSha256(request) !== sourceAction.requestSha256 ||
      sourceAction.providerReference !==
        `${request.packageName}:${request.track}:${String(request.sourceSubmission.versionCode)}:in_review`
    ) {
      throw new NonRetryableAgentError(
        "Google Play lifecycle source promotion is no longer an exact reconciled match",
      );
    }
    const configuration = ApplicationConfigurationSchema.parse(
      application.configuration,
    );
    authorize(
      run.companyId,
      run.applicationId,
      application,
      configuration.stores.googlePlayPackage,
      connection,
      request.packageName,
      input.connectionId,
      dependencies.expectedManifestRevision,
    );

    await progress({
      stage: "google_play_release_lifecycle_collection_started",
      provider: googlePlayMcpProvider,
      connectionId: connection.id,
      promotionActionId: sourceAction.id,
      versionCode: request.sourceSubmission.versionCode,
      track: request.track,
    });
    let observation: GooglePlayReleaseLifecycleObservation;
    try {
      observation = await dependencies.observe({
        connection,
        packageName: request.packageName,
        track: request.track,
        versionCode: request.sourceSubmission.versionCode,
      });
    } catch (error) {
      if (error instanceof GooglePlayMcpError && !error.retryable) {
        throw new NonRetryableAgentError(error.message, { cause: error });
      }
      throw error;
    }

    const currentPrior = [...priorObservations].sort((left, right) =>
      right.observedAt.localeCompare(left.observedAt),
    )[0];
    const currentAtCapture =
      currentPrior === undefined ||
      observation.observedAt > currentPrior.observedAt;
    const content = GooglePlayReleaseLifecycleEvidenceContentSchema.parse({
      ...observation,
      schemaVersion: "1.0.0",
      epistemicStatus: "source_claim",
      captureMethod: "google_play_mcp",
      untrusted: true,
      promotionActionId: sourceAction.id,
      promotionRequestSha256: sourceAction.requestSha256,
      artifactId: request.artifact.id,
      supersedesEvidenceId:
        currentAtCapture && currentPrior ? currentPrior.evidenceId : null,
      currentAtCapture,
    });
    const contentSha256 = canonicalSha256(content);
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: deterministicUuid(
        `google-play-release-lifecycle:${run.id}:${contentSha256}`,
      ),
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId: run.companyId,
      applicationId: run.applicationId,
      createdAt: observation.observedAt,
      createdBy: { kind: "service", id: "google-play-release-lifecycle" },
      traceId: run.traceId,
      causationId: sourceAction.id,
      correlationId: run.correlationId ?? sourceAction.correlationId ?? run.id,
      provenance: [
        {
          kind: "tool",
          source: googlePlayMcpProvider,
          observedAt: observation.observedAt,
          contentSha256: observation.providerResultSha256,
          revision: connection.manifestRevision,
        },
      ],
      source: "google-play-mcp:release-lifecycle",
      observedAt: observation.observedAt,
      content: content as JsonValue,
      contentSha256,
      confidence: observation.dataState === "observed" ? 1 : 0.5,
      sensitivity: "internal",
      artifactId: request.artifact.id,
      expiresAt: null,
    });
    await dependencies.recordEvidence(evidence);
    await progress({
      stage: "google_play_release_lifecycle_recorded",
      provider: googlePlayMcpProvider,
      evidenceId: evidence.id,
      lifecycleState: observation.lifecycleState,
      testerVisible: observation.testerVisible,
      currentAtCapture,
    });
    return {
      provider: googlePlayMcpProvider,
      connectionId: connection.id,
      promotionActionId: sourceAction.id,
      evidenceId: evidence.id,
      lifecycleState: observation.lifecycleState,
      dataState: observation.dataState,
      testerVisible: observation.testerVisible,
      terminal: observation.terminal,
      currentAtCapture,
      supersedesEvidenceId: content.supersedesEvidenceId,
    };
  };
}

export function registerGooglePlayReleaseLifecycleCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  config: {
    command: string;
    configPath?: string;
    manifestRevision: string;
    timeoutMs: number;
  },
  logger: LanternLogger,
): void {
  const actions = new PostgresExternalActionStore(database.sql);
  const evidence = new PostgresEvidenceStore(database.sql);
  runtime.register(
    googlePlayReleaseLifecycleCollectionCapability,
    createGooglePlayReleaseLifecycleHandler({
      connections: new PostgresIntegrationConnectionStore(database.sql),
      listActions: (applicationId) => actions.list(applicationId),
      loadApplication: async (applicationId) => {
        const rows = await database.sql<
          Array<{
            company_id: string;
            status: string;
            configuration: unknown;
          }>
        >`
          SELECT app.company_id::text, app.status, config.configuration
            FROM applications app
            JOIN application_configurations config
              ON config.application_id = app.id
           WHERE app.id = ${applicationId}
           LIMIT 1
        `;
        const row = rows[0];
        return row
          ? {
              companyId: row.company_id,
              status: row.status,
              configuration: row.configuration,
            }
          : null;
      },
      listPriorObservations: async (applicationId, promotionActionId) => {
        const rows = await database.sql<
          Array<{ evidence_id: string; observed_at: Date | string }>
        >`
          SELECT id::text AS evidence_id, observed_at
            FROM evidence_records
           WHERE application_id = ${applicationId}
             AND source = 'google-play-mcp:release-lifecycle'
             AND content ->> 'promotionActionId' = ${promotionActionId}
           ORDER BY observed_at DESC, id DESC
           LIMIT 10
        `;
        return rows.map((row) => ({
          evidenceId: row.evidence_id,
          observedAt: new Date(row.observed_at).toISOString(),
        }));
      },
      observe: async ({ connection, packageName, track, versionCode }) => {
        if (!connection.secretRef) {
          throw new GooglePlayMcpError(
            "Google Play MCP connection has no service-account secret reference",
            "configuration",
            false,
          );
        }
        let serviceAccountJson: string;
        try {
          serviceAccountJson = resolveSecret(environment, {
            name: connection.secretRef,
          }).reveal();
        } catch (error) {
          if (error instanceof SecretResolutionError) {
            throw new GooglePlayMcpError(
              "Google Play MCP service-account secret cannot be resolved",
              "configuration",
              false,
              { cause: error },
            );
          }
          throw error;
        }
        return withStdioGooglePlayMcp(
          {
            command: config.command,
            serviceAccountJson,
            timeoutMs: config.timeoutMs,
            ...(config.configPath ? { configPath: config.configPath } : {}),
            logger: logger.child({ component: "google-play-mcp" }),
          },
          (collector) =>
            collector.observeReleaseLifecycle({
              packageName,
              track,
              versionCode,
            }),
        );
      },
      recordEvidence: (record) => evidence.record(record),
      expectedManifestRevision: config.manifestRevision,
    }),
  );
}

function authorize(
  companyId: string,
  applicationId: string,
  application: ApplicationState,
  configuredPackageName: string | null,
  connection: IntegrationConnection,
  packageName: string,
  connectionId: string,
  expectedManifestRevision: string,
): void {
  let connectedPackageName: string | null = null;
  try {
    connectedPackageName = parseGooglePlayAccountIdentity(
      connection.accountIdentity,
    ).packageName;
  } catch {
    // The generic refusal below intentionally avoids leaking provider identity.
  }
  if (
    application.companyId !== companyId ||
    application.status !== "active" ||
    configuredPackageName !== packageName ||
    connection.id !== connectionId ||
    connection.companyId !== companyId ||
    connection.applicationId !== applicationId ||
    connection.scope !== "application" ||
    connection.provider !== googlePlayMcpProvider ||
    !connection.enabled ||
    connection.health.status !== "healthy" ||
    connection.manifestRevision !== expectedManifestRevision ||
    connectedPackageName !== packageName ||
    !connection.capabilities.includes(
      googlePlayReleaseLifecycleCollectionCapability,
    ) ||
    !connection.grantedScopes.includes(googlePlayPublisherScope)
  ) {
    throw new NonRetryableAgentError(
      "Google Play lifecycle collection is not authorized for this application",
    );
  }
}
