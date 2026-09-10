import {
  GooglePlayMcpError,
  googlePlayMcpAdapterRevision,
  withStdioGooglePlayMcp,
} from "@lantern/adapters";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  parseCompanyDefinition,
  type Evidence,
  type ExternalAction,
  type IntegrationConnection,
  type JsonValue,
} from "@lantern/company-model";
import {
  ApplicationConfigurationSchema,
  ApplicationControlsSchema,
  GooglePlayOpenTestingActionRequestSchema,
  GooglePlayOpenTestingEvidenceContentSchema,
  GooglePlayReleaseSubmissionActionRequestSchema,
  googlePlayEditCommitScope,
  googlePlayMcpProvider,
  googlePlayOpenTestingPromotionCapability,
  googlePlayPublisherScope,
  googlePlayReleaseSubmissionCapability,
  googlePlayTrackWriteScope,
  parseGooglePlayAccountIdentity,
  type ApplicationConfiguration,
  type ApplicationControls,
  type Campaign,
  type GooglePlayOpenTestingResult,
} from "@lantern/contracts";
import { evaluateReleaseCampaignReadiness } from "@lantern/core";
import {
  PostgresCampaignStore,
  PostgresEvidenceStore,
  PostgresExternalActionStore,
  PostgresIntegrationConnectionStore,
  PostgresReleaseArtifactStore,
  canonicalSha256,
  type DatabaseClient,
  type IntegrationConnectionStore,
  type ReleaseArtifactStore,
} from "@lantern/db";
import { type LanternLogger } from "@lantern/observability";
import { deterministicUuid } from "./deterministic-id.js";
import {
  ExternalActionExecutionError,
  type ExternalActionAdapter,
  type ExternalActionAdapterRegistry,
} from "./external-action-runtime.js";

type ApplicationExecutionState = {
  id: string;
  companyId: string;
  status: "draft" | "active" | "paused" | "retired";
  controls: ApplicationControls;
  configuration: ApplicationConfiguration;
};

type SourceActionStore = {
  list(applicationId: string): Promise<readonly ExternalAction[]>;
};

export function createGooglePlayOpenTestingActionAdapter(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  artifacts: Pick<ReleaseArtifactStore, "get">;
  sourceActions: SourceActionStore;
  loadCampaign(
    applicationId: string,
    campaignId: string,
  ): Promise<Campaign | null>;
  loadApplication(
    applicationId: string,
  ): Promise<ApplicationExecutionState | null>;
  loadSecret(reference: string): string;
  promote(input: {
    request: ReturnType<typeof GooglePlayOpenTestingActionRequestSchema.parse>;
    secretJson: string;
    signal: AbortSignal;
  }): Promise<GooglePlayOpenTestingResult>;
  recordEvidence(evidence: Evidence): Promise<Evidence>;
  now?: () => Date;
}): ExternalActionAdapter {
  const now = dependencies.now ?? (() => new Date());
  return {
    execute: async ({ action, signal }) => {
      const parsed = GooglePlayOpenTestingActionRequestSchema.safeParse(
        action.request,
      );
      if (
        !parsed.success ||
        canonicalSha256(parsed.data) !== action.requestSha256
      ) {
        throw permanent(
          "invalid_open_testing_request",
          "Open-testing promotion request no longer matches its approval digest",
        );
      }
      const request = parsed.data;
      if (
        action.capability !== googlePlayOpenTestingPromotionCapability ||
        request.artifact.applicationId !== action.applicationId ||
        canonicalSha256(request.artifact) !== request.artifactSha256 ||
        canonicalSha256(request.campaign) !== request.campaignSha256 ||
        canonicalSha256(request.readiness) !== request.readinessSha256
      ) {
        throw permanent(
          "invalid_open_testing_scope",
          "Open-testing approval does not bind this exact application state",
        );
      }

      const [application, connection, artifact, campaign, sourceActions] =
        await Promise.all([
          dependencies.loadApplication(action.applicationId),
          dependencies.connections.get(
            action.applicationId,
            request.connectionId,
          ),
          dependencies.artifacts.get(action.applicationId, request.artifact.id),
          dependencies.loadCampaign(action.applicationId, request.campaign.id),
          dependencies.sourceActions.list(action.applicationId),
        ]);
      if (!application) {
        throw permanent(
          "open_testing_unauthorized",
          "Application is not authorized for Google Play open testing",
        );
      }
      const authorizedConnection = requireExecutionAuthority(
        action,
        request,
        application,
        connection,
      );
      if (
        !artifact ||
        canonicalSha256(artifact) !== request.artifactSha256 ||
        !campaign ||
        canonicalSha256(campaign) !== request.campaignSha256
      ) {
        throw permanent(
          "stale_open_testing_release",
          "Artifact or campaign changed after open-testing approval",
        );
      }
      const readiness = evaluateReleaseCampaignReadiness({
        application: readinessApplication(application),
        campaign,
        artifact,
      });
      if (
        !readiness.submission.ready ||
        canonicalSha256(readiness) !== request.readinessSha256
      ) {
        throw permanent(
          "stale_open_testing_readiness",
          "Release readiness changed after open-testing approval",
        );
      }
      requireSourceSubmission(request, sourceActions);

      let secretJson: string;
      try {
        secretJson = dependencies.loadSecret(authorizedConnection.secretRef);
      } catch (error) {
        if (error instanceof SecretResolutionError) {
          throw permanent(
            "credential_unavailable",
            "Google Play MCP credential unavailable",
          );
        }
        throw error;
      }

      let promotion: GooglePlayOpenTestingResult;
      try {
        promotion = await dependencies.promote({ request, secretJson, signal });
      } catch (error) {
        if (error instanceof GooglePlayMcpError) {
          throw new ExternalActionExecutionError(
            error.message,
            `google_play_mcp_${error.kind}`,
            error.retryable,
            error.kind === "reconciliation_required",
            { cause: error },
          );
        }
        throw error;
      }

      const content = GooglePlayOpenTestingEvidenceContentSchema.parse({
        ...promotion,
        schemaVersion: "1.0.0",
        epistemicStatus: "source_claim",
        captureMethod: "google_play_mcp",
        untrusted: true,
      });
      const contentSha256 = canonicalSha256(content);
      const evidence = parseCompanyDefinition<Evidence>("Evidence", {
        id: deterministicUuid(
          `google-play-open-testing:${action.id}:${contentSha256}`,
        ),
        type: "evidence",
        schemaVersion: "1.0.0",
        companyId: action.companyId,
        applicationId: action.applicationId,
        createdAt: now().toISOString(),
        createdBy: { kind: "service", id: "google-play-open-testing" },
        traceId: action.traceId,
        causationId: action.id,
        correlationId: action.correlationId ?? action.id,
        provenance: [
          {
            kind: "tool",
            source: googlePlayMcpProvider,
            observedAt: promotion.observedAt,
            contentSha256: canonicalSha256(promotion),
            revision: googlePlayMcpAdapterRevision,
          },
        ],
        source: "google-play-mcp:open-testing-promotion",
        observedAt: promotion.observedAt,
        content: content as JsonValue,
        contentSha256,
        confidence: 1,
        sensitivity: "internal",
        artifactId: request.artifact.id,
        expiresAt: null,
      });
      try {
        await dependencies.recordEvidence(evidence);
      } catch (error) {
        throw new ExternalActionExecutionError(
          "Google Play accepted the promotion but Lantern could not persist its evidence",
          "open_testing_evidence_persistence_failed",
          false,
          true,
          { cause: error },
        );
      }
      return {
        response: { ...promotion, evidenceId: evidence.id },
        providerReference: `${request.packageName}:${request.track}:${String(promotion.versionCode)}:in_review`,
      };
    },
  };
}

export function registerGooglePlayOpenTestingActionAdapter(
  registry: ExternalActionAdapterRegistry,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  options: {
    command: string;
    args?: readonly string[];
    configPath?: string;
    timeoutMs: number;
    logger: LanternLogger;
  },
): void {
  const connections = new PostgresIntegrationConnectionStore(database.sql);
  const artifacts = new PostgresReleaseArtifactStore(database.sql);
  const campaigns = new PostgresCampaignStore(database.sql);
  const evidence = new PostgresEvidenceStore(database.sql);
  const sourceActions = new PostgresExternalActionStore(database.sql);
  registry.register(
    googlePlayOpenTestingPromotionCapability,
    createGooglePlayOpenTestingActionAdapter({
      connections,
      artifacts,
      sourceActions,
      loadCampaign: async (applicationId, campaignId) =>
        (await campaigns.snapshot(applicationId)).campaigns.find(
          (campaign) => campaign.id === campaignId,
        ) ?? null,
      loadApplication: async (applicationId) => {
        const rows = await database.sql<
          Array<{
            id: string;
            company_id: string;
            status: "draft" | "active" | "paused" | "retired";
            controls: unknown;
            configuration: unknown;
          }>
        >`
          SELECT app.id::text,
                 app.company_id::text,
                 app.status,
                 jsonb_build_object(
                   'externalActionsEnabled', controls.external_actions_enabled,
                   'modelActionsEnabled', controls.model_actions_enabled,
                   'publishingEnabled', controls.publishing_enabled
                 ) AS controls,
                 configuration.configuration
          FROM applications app
          JOIN application_controls controls ON controls.application_id = app.id
          JOIN application_configurations configuration
            ON configuration.application_id = app.id
          WHERE app.id = ${applicationId}
          LIMIT 1
        `;
        const row = rows[0];
        return row
          ? {
              companyId: row.company_id,
              id: row.id,
              status: row.status,
              controls: ApplicationControlsSchema.parse(row.controls),
              configuration: ApplicationConfigurationSchema.parse(
                row.configuration,
              ),
            }
          : null;
      },
      loadSecret: (reference) =>
        resolveSecret(environment, {
          name: reference,
          maxBytes: 65_536,
        }).reveal(),
      promote: async ({ request, secretJson }) => {
        const result = await withStdioGooglePlayMcp(
          {
            command: options.command,
            ...(options.args ? { args: options.args } : {}),
            timeoutMs: options.timeoutMs,
            serviceAccountJson: secretJson,
            ...(options.configPath ? { configPath: options.configPath } : {}),
            logger: options.logger.child({ component: "google-play-mcp" }),
          },
          (client) =>
            client.promoteBundleToOpenTesting({
              packageName: request.packageName,
              artifactId: request.artifact.id,
              artifactSha256: request.artifact.sha256,
              versionCode: request.sourceSubmission.versionCode,
              track: request.track,
              releaseName: request.releaseName,
              releaseNotes: request.releaseNotes,
              changesInReviewBehavior: request.changesInReviewBehavior,
            }),
        );
        options.logger.info(
          {
            eventType: "google_play.open_testing_reconciled",
            applicationId: request.artifact.applicationId,
            artifactId: request.artifact.id,
            packageName: request.packageName,
            track: request.track,
            versionCode: result.versionCode,
            lifecycleState: result.lifecycleState,
          },
          "Google Play open-testing promotion reconciled",
        );
        return result;
      },
      recordEvidence: (record) => evidence.record(record),
    }),
  );
}

function requireExecutionAuthority(
  action: Parameters<ExternalActionAdapter["execute"]>[0]["action"],
  request: ReturnType<typeof GooglePlayOpenTestingActionRequestSchema.parse>,
  application: ApplicationExecutionState,
  connection: IntegrationConnection | null,
): IntegrationConnection & { secretRef: string } {
  if (!connection) {
    throw permanent(
      "open_testing_unauthorized",
      "Connection is not authorized for Google Play open testing",
    );
  }
  const packageName =
    application.configuration.packageIdentifiers.androidPackageName;
  if (
    application.companyId !== action.companyId ||
    application.status !== "active" ||
    !application.controls.externalActionsEnabled ||
    !application.controls.publishingEnabled ||
    !packageName ||
    application.configuration.stores.googlePlayPackage !== packageName ||
    application.configuration.stores.googlePlayOpenTestingTrack !==
      request.track ||
    request.packageName !== packageName ||
    connection.companyId !== action.companyId ||
    connection.applicationId !== action.applicationId ||
    connection.scope !== "application" ||
    connection.provider !== googlePlayMcpProvider ||
    !connection.enabled ||
    connection.health.status !== "healthy" ||
    connection.manifestRevision !== googlePlayMcpAdapterRevision ||
    !connection.secretRef ||
    safeGooglePlayPackage(connection) !== packageName ||
    !connection.capabilities.includes(
      googlePlayOpenTestingPromotionCapability,
    ) ||
    !connection.grantedScopes.includes(googlePlayPublisherScope) ||
    !connection.grantedScopes.includes(googlePlayTrackWriteScope) ||
    !connection.grantedScopes.includes(googlePlayEditCommitScope)
  ) {
    throw permanent(
      "open_testing_unauthorized",
      "Application or connection is not authorized for Google Play open testing",
    );
  }
  return { ...connection, secretRef: connection.secretRef };
}

function requireSourceSubmission(
  request: ReturnType<typeof GooglePlayOpenTestingActionRequestSchema.parse>,
  actions: readonly ExternalAction[],
): void {
  const source = actions.find(
    (candidate) => candidate.id === request.sourceSubmission.actionId,
  );
  if (!source) {
    throw permanent(
      "stale_source_submission",
      "The approved source submission no longer exists",
    );
  }
  const sourceRequest =
    GooglePlayReleaseSubmissionActionRequestSchema.safeParse(source.request);
  if (
    source.status !== "succeeded" ||
    source.capability !== googlePlayReleaseSubmissionCapability ||
    source.requestSha256 !== request.sourceSubmission.requestSha256 ||
    source.providerReference !== request.sourceSubmission.providerReference ||
    !sourceRequest.success ||
    sourceRequest.data.artifact.id !== request.artifact.id ||
    sourceRequest.data.artifactSha256 !== request.artifactSha256 ||
    sourceRequest.data.connectionId !== request.connectionId ||
    sourceRequest.data.track !== request.sourceSubmission.track ||
    source.providerReference !==
      `${request.packageName}:${sourceRequest.data.track}:${String(request.sourceSubmission.versionCode)}`
  ) {
    throw permanent(
      "stale_source_submission",
      "The approved source submission is no longer a reconciled exact match",
    );
  }
}

function safeGooglePlayPackage(
  connection: IntegrationConnection,
): string | null {
  try {
    return parseGooglePlayAccountIdentity(connection.accountIdentity)
      .packageName;
  } catch {
    return null;
  }
}

function readinessApplication(application: ApplicationExecutionState) {
  return {
    id: application.id,
    status: application.status,
    controls: application.controls,
    stores: application.configuration.stores,
    packageIdentifiers: application.configuration.packageIdentifiers,
  };
}

function permanent(
  code: string,
  message: string,
): ExternalActionExecutionError {
  return new ExternalActionExecutionError(message, code, false, false);
}
