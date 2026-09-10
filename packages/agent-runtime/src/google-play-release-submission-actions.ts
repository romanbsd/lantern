import {
  GooglePlayMcpError,
  googlePlayMcpAdapterRevision,
  withStdioGooglePlayMcp,
} from "@lantern/adapters";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  parseCompanyDefinition,
  type Evidence,
  type IntegrationConnection,
  type JsonValue,
} from "@lantern/company-model";
import {
  ApplicationConfigurationSchema,
  ApplicationControlsSchema,
  GooglePlayReleaseSubmissionActionRequestSchema,
  GooglePlayReleaseSubmissionEvidenceContentSchema,
  googlePlayBundleUploadScope,
  googlePlayEditCommitScope,
  googlePlayMcpProvider,
  googlePlayPublisherScope,
  googlePlayReleaseSubmissionCapability,
  googlePlayTrackWriteScope,
  parseGooglePlayAccountIdentity,
  type ApplicationConfiguration,
  type ApplicationControls,
  type Campaign,
  type GooglePlayReleaseSubmissionResult,
} from "@lantern/contracts";
import { evaluateReleaseCampaignReadiness } from "@lantern/core";
import {
  PostgresCampaignStore,
  PostgresEvidenceStore,
  PostgresIntegrationConnectionStore,
  PostgresReleaseArtifactStore,
  canonicalSha256,
  type DatabaseClient,
  type IntegrationConnectionStore,
  type ReleaseArtifactStore,
} from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import { deterministicUuid } from "./deterministic-id.js";
import {
  ExternalActionExecutionError,
  type ExternalActionAdapter,
  type ExternalActionAdapterRegistry,
} from "./external-action-runtime.js";
import {
  ReleaseArtifactMaterializationError,
  withVerifiedReleaseArtifact,
} from "./release-artifact-materializer.js";

type ApplicationExecutionState = {
  id: string;
  companyId: string;
  status: "draft" | "active" | "paused" | "retired";
  controls: ApplicationControls;
  configuration: ApplicationConfiguration;
};

export function createGooglePlayReleaseSubmissionActionAdapter(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  artifacts: Pick<ReleaseArtifactStore, "get">;
  loadCampaign(
    applicationId: string,
    campaignId: string,
  ): Promise<Campaign | null>;
  loadApplication(
    applicationId: string,
  ): Promise<ApplicationExecutionState | null>;
  loadSecret(reference: string): string;
  submit(input: {
    request: ReturnType<
      typeof GooglePlayReleaseSubmissionActionRequestSchema.parse
    >;
    secretJson: string;
    signal: AbortSignal;
    allowedDownloadHosts: readonly string[];
  }): Promise<GooglePlayReleaseSubmissionResult>;
  recordEvidence(evidence: Evidence): Promise<Evidence>;
  now?: () => Date;
}): ExternalActionAdapter {
  const now = dependencies.now ?? (() => new Date());
  return {
    execute: async ({ action, signal }) => {
      const parsed = GooglePlayReleaseSubmissionActionRequestSchema.safeParse(
        action.request,
      );
      if (
        !parsed.success ||
        canonicalSha256(parsed.data) !== action.requestSha256
      ) {
        throw permanent(
          "invalid_release_submission_request",
          "Release submission request digest is invalid",
        );
      }
      const request = parsed.data;
      if (
        action.capability !== googlePlayReleaseSubmissionCapability ||
        request.artifact.applicationId !== action.applicationId ||
        canonicalSha256(request.artifact) !== request.artifactSha256 ||
        canonicalSha256(request.campaign) !== request.campaignSha256 ||
        canonicalSha256(request.readiness) !== request.readinessSha256
      ) {
        throw permanent(
          "release_submission_scope_mismatch",
          "Release submission request is outside its approved scope",
        );
      }

      const [application, connection, artifact, campaign] = await Promise.all([
        dependencies.loadApplication(action.applicationId),
        dependencies.connections.get(
          action.applicationId,
          request.connectionId,
        ),
        dependencies.artifacts.get(action.applicationId, request.artifact.id),
        dependencies.loadCampaign(action.applicationId, request.campaign.id),
      ]);
      if (!application) {
        throw permanent(
          "release_submission_unauthorized",
          "Application is not authorized for Google Play release submission",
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
        !campaign ||
        canonicalSha256(artifact) !== request.artifactSha256 ||
        canonicalSha256(campaign) !== request.campaignSha256
      ) {
        throw permanent(
          "stale_release_submission",
          "Release campaign or artifact changed after approval",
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
          "stale_release_readiness",
          "Release readiness changed after approval",
        );
      }

      let secretJson: string;
      try {
        secretJson = dependencies.loadSecret(authorizedConnection.secretRef);
      } catch (error) {
        if (error instanceof SecretResolutionError) {
          throw permanent(
            "credential_unavailable",
            "Google Play MCP credential is unavailable",
          );
        }
        throw error;
      }

      let submission: GooglePlayReleaseSubmissionResult;
      try {
        submission = await dependencies.submit({
          request,
          secretJson,
          signal,
          allowedDownloadHosts:
            application.configuration.releaseArtifacts.allowedDownloadHosts,
        });
      } catch (error) {
        if (error instanceof ReleaseArtifactMaterializationError) {
          throw new ExternalActionExecutionError(
            error.message,
            `release_artifact_${error.code}`,
            error.retryable,
            error.code === "cleanup_failed",
            { cause: error },
          );
        }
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

      const content = GooglePlayReleaseSubmissionEvidenceContentSchema.parse({
        ...submission,
        schemaVersion: "1.0.0",
        epistemicStatus: "source_claim",
        captureMethod: "google_play_mcp",
        untrusted: true,
      });
      const contentSha256 = canonicalSha256(content);
      const evidence = parseCompanyDefinition<Evidence>("Evidence", {
        id: deterministicUuid(
          `google-play-release-submission:${action.id}:${contentSha256}`,
        ),
        type: "evidence",
        schemaVersion: "1.0.0",
        companyId: action.companyId,
        applicationId: action.applicationId,
        createdAt: now().toISOString(),
        createdBy: { kind: "service", id: "google-play-release-submission" },
        traceId: action.traceId,
        causationId: action.id,
        correlationId: action.correlationId ?? action.id,
        provenance: [
          {
            kind: "tool",
            source: googlePlayMcpProvider,
            observedAt: submission.observedAt,
            contentSha256: canonicalSha256(submission),
            revision: googlePlayMcpAdapterRevision,
          },
        ],
        source: "google-play-mcp:release-submission",
        observedAt: submission.observedAt,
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
          "Google Play accepted the release but Lantern could not persist its evidence",
          "release_submission_evidence_persistence_failed",
          false,
          true,
          { cause: error },
        );
      }
      return {
        response: { ...submission, evidenceId: evidence.id },
        providerReference: `${request.packageName}:${request.track}:${String(submission.versionCode)}`,
      };
    },
  };
}

export function registerGooglePlayReleaseSubmissionActionAdapter(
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
  registry.register(
    googlePlayReleaseSubmissionCapability,
    createGooglePlayReleaseSubmissionActionAdapter({
      connections,
      artifacts,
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
            JOIN application_configurations configuration ON configuration.application_id = app.id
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
      submit: async ({ request, secretJson, signal, allowedDownloadHosts }) =>
        withVerifiedReleaseArtifact(
          {
            downloadUrl: request.artifact.downloadUrl,
            expectedSha256: request.artifact.sha256,
            expectedByteSize: request.artifact.byteSize,
            allowedDownloadHosts,
            signal,
            onCleanupError: (error) =>
              options.logger.error(
                {
                  err: normalizeError(error),
                  eventType: "release_artifact.cleanup_failed",
                  applicationId: request.artifact.applicationId,
                  artifactId: request.artifact.id,
                },
                "Release artifact temporary directory cleanup failed",
              ),
          },
          async (materialized) => {
            options.logger.info(
              {
                eventType: "release_artifact.materialized",
                applicationId: request.artifact.applicationId,
                artifactId: request.artifact.id,
                artifactSha256: materialized.sha256,
                artifactByteSize: materialized.byteSize,
                expectedVersionCode: Number(request.artifact.build),
              },
              "Release artifact independently verified for submission",
            );
            const result = await withStdioGooglePlayMcp(
              {
                command: options.command,
                ...(options.args ? { args: options.args } : {}),
                timeoutMs: options.timeoutMs,
                serviceAccountJson: secretJson,
                mediaRoot: materialized.mediaRoot,
                ...(options.configPath
                  ? { configPath: options.configPath }
                  : {}),
                logger: options.logger.child({ component: "google-play-mcp" }),
              },
              (client) =>
                client.submitBundle({
                  packageName: request.packageName,
                  mediaFile: materialized.mediaFile,
                  artifactId: request.artifact.id,
                  artifactSha256: materialized.sha256,
                  artifactByteSize: materialized.byteSize,
                  expectedVersionCode: Number(request.artifact.build),
                  track: request.track,
                  releaseName: request.releaseName,
                }),
            );
            options.logger.info(
              {
                eventType: "google_play.release_submission_reconciled",
                applicationId: request.artifact.applicationId,
                artifactId: request.artifact.id,
                packageName: request.packageName,
                track: request.track,
                versionCode: result.versionCode,
              },
              "Google Play draft release submission reconciled",
            );
            return result;
          },
        ),
      recordEvidence: (record) => evidence.record(record),
    }),
  );
}

function requireExecutionAuthority(
  action: Parameters<ExternalActionAdapter["execute"]>[0]["action"],
  request: ReturnType<
    typeof GooglePlayReleaseSubmissionActionRequestSchema.parse
  >,
  application: ApplicationExecutionState,
  connection: IntegrationConnection | null,
): IntegrationConnection & { secretRef: string } {
  if (!connection) {
    throw permanent(
      "release_submission_unauthorized",
      "Application or connection is not authorized for Google Play release submission",
    );
  }
  const packageName =
    application.configuration.packageIdentifiers.androidPackageName;
  const connectedPackage = safeGooglePlayPackage(connection);
  if (
    application.companyId !== action.companyId ||
    application.status !== "active" ||
    !application.controls.externalActionsEnabled ||
    !application.controls.publishingEnabled ||
    !packageName ||
    application.configuration.stores.googlePlayPackage !== packageName ||
    request.packageName !== packageName ||
    !application.configuration.releaseArtifacts.allowedDownloadHosts.includes(
      new URL(request.artifact.downloadUrl).hostname.toLowerCase(),
    ) ||
    connection.companyId !== action.companyId ||
    connection.applicationId !== action.applicationId ||
    connection.scope !== "application" ||
    connection.provider !== googlePlayMcpProvider ||
    !connection.enabled ||
    connection.health.status !== "healthy" ||
    connection.manifestRevision !== googlePlayMcpAdapterRevision ||
    connectedPackage !== packageName ||
    !connection.secretRef ||
    !connection.capabilities.includes(googlePlayReleaseSubmissionCapability) ||
    !connection.grantedScopes.includes(googlePlayPublisherScope) ||
    !connection.grantedScopes.includes(googlePlayBundleUploadScope) ||
    !connection.grantedScopes.includes(googlePlayTrackWriteScope) ||
    !connection.grantedScopes.includes(googlePlayEditCommitScope)
  ) {
    throw permanent(
      "release_submission_unauthorized",
      "Application or connection is not authorized for Google Play release submission",
    );
  }
  return { ...connection, secretRef: connection.secretRef };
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
  return new ExternalActionExecutionError(message, code, false);
}
