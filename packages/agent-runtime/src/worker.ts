import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { registerMastodonRecoveryReadCapability } from "./mastodon-recovery-read.js";
import { registerGrowthMission } from "./growth-mission.js";
import { registerMarketScouting } from "./market-scouting.js";
import { MarketScoutingFindingsProjector } from "./market-scouting-findings.js";
import { loadApplicationExecutionState } from "./application-execution-state.js";
import {
  createPublicForumMarketScoutingSourceAuthority,
  createPublicForumMarketScoutingSourceExecutor,
} from "./market-scouting-public-forum.js";
import { registerPublicPlayCollection } from "./public-play-collection.js";
import {
  createDatabaseClient,
  PostgresAuditStore,
  PostgresCapabilityAutonomyStore,
  PostgresCapabilityReliabilityStore,
  PostgresPlatformEmergencyStopStore,
  PostgresRunStore,
  PostgresExternalActionStore,
  PostgresOperationalAlertStore,
  PostgresScheduleStore,
  PostgresEveRunBindingStore,
  PostgresIntegrationConnectionStore,
  PostgresEvidenceStore,
  PostgresLifecycleStore,
  PostgresMarketScoutingStore,
  PostgresCodingSandboxStore,
  PostgresRepositoryCiEvidenceStore,
  PostgresSupportInvestigationStore,
  PostgresApplicationStore,
  PostgresSocialListeningStore,
  PostgresSupportProductSignalStore,
  type DatabaseClient,
} from "@lantern/db";
import {
  PayloadDraftAdapter,
  PayloadPublicationAdapter,
  PostgresPayloadDraftRepository,
  PostgresPayloadPublicationRepository,
} from "@lantern/publishing";
// Subpath keeps the Daytona SDK (and its key handling) out of Eve bundles.
import { DaytonaCodingSandboxProvider } from "@lantern/adapters/daytona";
import {
  DittofeedLifecycleDeliveryClient,
  GitHubClient,
  PageSpeedCollector,
  S3ArtifactBlobStore,
} from "@lantern/adapters";
import {
  closeHttpServer,
  createAuditRecorder,
  createLogger,
  installProcessLifecycle,
  listenHttpServer,
  normalizeError,
  runCleanupSteps,
  startTelemetry,
  type LanternLogger,
  type TelemetryRuntime,
} from "@lantern/observability";
import {
  MemoryOutboxProjector,
  MnemonDerivedMemoryBackend,
  PostgresCompanyMemory,
  PostgresMemoryOutboxStore,
  RankedCompanyMemory,
  mnemonBackendOptionsFromEnv,
} from "@lantern/memory";
import { materializeSecretEnvironment } from "@lantern/config";
import { PgBossAgentTransport } from "./pg-boss-transport.js";
import { CodingSandboxRuntime } from "./coding-sandbox-runtime.js";
import { CapabilityAutonomyService } from "./capability-autonomy-service.js";
import { CapabilityReliabilityService } from "./capability-reliability-service.js";
import { CapabilityReliabilitySafetyProjector } from "./capability-reliability-safety-projector.js";
import {
  createMarketingEveRegistrations,
  registerMarketingCapabilities,
  type MarketingModelConfig,
} from "./marketing.js";
import {
  createPostgresEveBudgetPort,
  EveAgentRegistry,
  EveHost,
  EveHttpClientPort,
} from "./eve-host.js";
import { createMarketingConnectionGrantResolver } from "./marketing-connection-grants.js";
import { registerEvidenceCollectionCapabilities } from "./evidence-collection.js";
import { registerGa4CollectionCapability } from "./ga4-collection.js";
import { registerPosthogCollectionCapability } from "./posthog-collection.js";
import { registerPaidMediaReconciliationCapability } from "./paid-media-reconciliation.js";
import { registerSearchConsoleCollectionCapability } from "./search-console-collection.js";
import { registerStoreReportCollectionCapability } from "./store-report-collection.js";
import { registerCustomerVoiceCollectionCapability } from "./customer-voice-collection.js";
import { registerMastodonMentionCollectionCapability } from "./social-listening-collection.js";
import { registerRepositoryCiEvidenceCollectionCapability } from "./repository-ci-evidence-collection.js";
import { registerGooglePlayListingCollectionCapability } from "./google-play-listing-collection.js";
import { registerAppleStoreListingCollectionCapability } from "./apple-store-listing-collection.js";
import { registerAppTweakKeywordMetricsCapability } from "./apptweak-keyword-metrics.js";
import { registerAppMarketCollectionCapability } from "./app-market-collection.js";
import { registerAsoConnectInspectionCapability } from "./aso-connect-inspection.js";
import { registerAsoConnectPublicationActionAdapter } from "./aso-connect-publication-actions.js";
import { registerGooglePlayPublicationActionAdapter } from "./google-play-publication-actions.js";
import { registerGooglePlayReleaseSubmissionActionAdapter } from "./google-play-release-submission-actions.js";
import { registerGooglePlayOpenTestingActionAdapter } from "./google-play-open-testing-actions.js";
import { registerLifecycleDeliveryActionAdapter } from "./lifecycle-delivery-actions.js";
import { registerLifecycleMeasurementCollectionCapability } from "./lifecycle-measurement-collection.js";
import { registerExperimentEvaluationCapability } from "./experiment-evaluation.js";
import { experimentDecisionMaxAgeHoursFromEnv } from "./experiment-decision-service.js";
import { registerGooglePlayReleaseLifecycleCapability } from "./google-play-release-lifecycle.js";
import { registerSocialPublisherActionAdapter } from "./social-publisher-actions.js";
import {
  registerChatwootSupportActionAdapter,
  registerChatwootSupportAcknowledgementAdapter,
} from "./chatwoot-support-actions.js";
import { SupportAcknowledgementScheduler } from "./support-acknowledgements.js";
import { registerGrowthBookExperimentActionAdapter } from "./growthbook-experiment-actions.js";
import { registerGitHubIssueCreateActionAdapter } from "./github-issue-actions.js";
import { registerMarketClaimCapability } from "./market-claim.js";
import { registerLearningPromotionReevaluationCapability } from "./learning-promotion-reevaluation.js";
import { registerSupportLabelExtractionCapability } from "./support-label-extraction.js";
import { AgentWorkerRuntime } from "./worker-runtime.js";
import { AgentRunCoordinator } from "./coordinator.js";
import { ScheduleDispatcher } from "./schedule-dispatcher.js";
import { loadWorkerConfig, type WorkerConfig } from "./worker-config.js";
import { registerIntegrationHealthCapabilities } from "./integration-health.js";
import {
  ExternalActionAdapterRegistry,
  ExternalActionRuntime,
} from "./external-action-runtime.js";
import { registerPayloadDraftActionAdapter } from "./payload-draft-actions.js";
import { registerPayloadPublicationActionAdapter } from "./payload-publication-actions.js";

const logger = createLogger({ service: "lantern-worker", level: "info" });

type WorkerResources = {
  database: DatabaseClient;
  artifactBlobStore?: S3ArtifactBlobStore;
  healthServer?: Server;
  retentionTimer?: NodeJS.Timeout;
  runtime: AgentWorkerRuntime;
  actionRuntime: ExternalActionRuntime;
  codingSandboxRuntime?: CodingSandboxRuntime;
  memoryProjector: MemoryOutboxProjector;
  safetyProjector: CapabilityReliabilitySafetyProjector;
  marketScoutingFindingsProjector: MarketScoutingFindingsProjector;
  memoryBackend: MnemonDerivedMemoryBackend;
  telemetry: TelemetryRuntime;
  scheduler: ScheduleDispatcher;
  supportAcknowledgementScheduler: SupportAcknowledgementScheduler;
};

let resources: WorkerResources | undefined;
let shuttingDown = false;

async function main(): Promise<void> {
  const environment = materializeSecretEnvironment(process.env, [
    { name: "DATABASE_URL" },
    { name: "LANTERN_EVE_HTTP_USERNAME", required: false },
    { name: "LANTERN_EVE_HTTP_PASSWORD", required: false },
    { name: "LANTERN_PAGESPEED_API_KEY", required: false },
    { name: "LANTERN_APPTWEAK_API_KEY", required: false },
    { name: "LANTERN_MNEMON_EMBED_API_KEY", required: false },
    { name: "PAYLOAD_API_KEY", required: false },
    { name: "AWS_ACCESS_KEY_ID", required: false },
    { name: "AWS_SECRET_ACCESS_KEY", required: false },
    { name: "AWS_SESSION_TOKEN", required: false },
    { name: "LANTERN_DAYTONA_API_KEY", required: false },
  ]);
  const config = loadWorkerConfig(environment);
  logger.level = config.logLevel;
  const telemetry = startTelemetry({
    service: "lantern-worker",
    environment: config.nodeEnv,
    metricsHost: config.metricsHost,
    metricsPort: config.metricsPort,
    ...(config.otlpTraceEndpoint
      ? { otlpTraceEndpoint: config.otlpTraceEndpoint }
      : {}),
    disabled: config.telemetryDisabled,
  });

  const database = createDatabaseClient(config.databaseUrl);
  const artifactBlobStore = config.artifactS3Uri
    ? new S3ArtifactBlobStore({
        uri: config.artifactS3Uri,
        region: config.artifactS3Region,
        forcePathStyle: config.artifactS3ForcePathStyle,
        ...(config.artifactS3Endpoint
          ? { endpoint: config.artifactS3Endpoint }
          : {}),
        ...(config.artifactS3ServerSideEncryption
          ? {
              serverSideEncryption: config.artifactS3ServerSideEncryption,
            }
          : {}),
        ...(config.artifactS3KmsKeyId
          ? { kmsKeyId: config.artifactS3KmsKeyId }
          : {}),
        ...artifactCredentials(environment),
      })
    : undefined;
  const audit = new PostgresAuditStore(database.sql);
  const alerts = new PostgresOperationalAlertStore(database.sql);
  const transport = PgBossAgentTransport.fromConnectionString(
    config.databaseUrl,
    logger.child({ component: "pg-boss" }),
    { migrate: false },
  );
  const runStore = new PostgresRunStore(database.sql);
  const runCoordinator = new AgentRunCoordinator(runStore, transport);
  const recordAudit = createAuditRecorder({
    audit,
    logger: logger.child({ component: "audit" }),
    service: "lantern-worker",
  });
  const runtime = new AgentWorkerRuntime(
    runStore,
    transport,
    logger.child({ component: "agent-runtime" }),
    recordAudit,
    alerts,
  );
  registerSupportLabelExtractionCapability(runtime, {
    applications: new PostgresApplicationStore(database.sql),
    signals: new PostgresSupportProductSignalStore(database.sql),
    audit: recordAudit,
    logger: logger.child({ component: "support-label-extraction" }),
  });
  const memoryBackend = new MnemonDerivedMemoryBackend(
    mnemonBackendOptionsFromEnv(
      environment,
      logger.child({ component: "mnemon" }),
      database.pool,
    ),
  );
  const memoryProjector = new MemoryOutboxProjector(
    new PostgresMemoryOutboxStore(database.sql),
    memoryBackend,
    logger.child({ component: "memory-projector" }),
    {
      pollIntervalMs: config.memoryProjectorPollMs,
      leaseDurationMs: config.memoryProjectorLeaseMs,
      batchSize: config.memoryProjectorBatchSize,
      maxAttempts: config.memoryProjectorMaxAttempts,
    },
    alerts,
  );
  const companyMemory = new RankedCompanyMemory(
    new PostgresCompanyMemory(database.sql),
    memoryBackend,
    logger.child({ component: "memory-recall" }),
  );
  const actionRegistry = new ExternalActionAdapterRegistry();
  if (config.payloadApiKey) {
    const draftRepository = new PostgresPayloadDraftRepository(database.sql);
    registerPayloadDraftActionAdapter(
      actionRegistry,
      new PayloadDraftAdapter(
        config.payloadServerUrl,
        config.payloadApiKey,
        draftRepository,
      ),
    );
    registerPayloadPublicationActionAdapter(
      actionRegistry,
      new PayloadPublicationAdapter(
        config.payloadServerUrl,
        config.payloadPublicUrl,
        config.payloadApiKey,
        new PostgresPayloadPublicationRepository(database.sql),
        config.pageSpeedApiKey
          ? new PageSpeedCollector(
              config.pageSpeedApiKey,
              config.pageSpeedTimeoutMs,
              fetch,
              logger.child({ component: "payload-publication-pagespeed" }),
            )
          : undefined,
      ),
    );
  }
  if (config.asoConnectCommand) {
    registerAsoConnectPublicationActionAdapter(
      actionRegistry,
      database,
      environment,
      {
        command: config.asoConnectCommand,
        ...(config.asoConnectNodeCommand
          ? { nodeCommand: config.asoConnectNodeCommand }
          : {}),
        timeoutMs: config.asoConnectTimeoutMs,
      },
      logger.child({ component: "aso-connect-publication" }),
    );
  }
  if (config.googlePlayMcpCommand) {
    registerGooglePlayPublicationActionAdapter(
      actionRegistry,
      database,
      environment,
      {
        command: config.googlePlayMcpCommand,
        ...(config.googlePlayMcpConfigPath
          ? { configPath: config.googlePlayMcpConfigPath }
          : {}),
        timeoutMs: config.googlePlayTimeoutMs,
      },
      logger.child({ component: "google-play-publication" }),
    );
    registerGooglePlayReleaseSubmissionActionAdapter(
      actionRegistry,
      database,
      environment,
      {
        command: config.googlePlayMcpCommand,
        ...(config.googlePlayMcpConfigPath
          ? { configPath: config.googlePlayMcpConfigPath }
          : {}),
        timeoutMs: config.googlePlayTimeoutMs,
        logger: logger.child({ component: "google-play-release-submission" }),
      },
    );
    registerGooglePlayOpenTestingActionAdapter(
      actionRegistry,
      database,
      environment,
      {
        command: config.googlePlayMcpCommand,
        ...(config.googlePlayMcpConfigPath
          ? { configPath: config.googlePlayMcpConfigPath }
          : {}),
        timeoutMs: config.googlePlayTimeoutMs,
        logger: logger.child({ component: "google-play-open-testing" }),
      },
    );
  }
  const lifecycleDeliveryActions = new PostgresExternalActionStore(
    database.sql,
  );
  registerLifecycleDeliveryActionAdapter(
    actionRegistry,
    database,
    environment,
    new DittofeedLifecycleDeliveryClient(config.dittofeedTimeoutMs),
    (action, notBefore) => lifecycleDeliveryActions.propose(action, notBefore),
  );
  // ponytail: Mastodon needs no MCP command config (plain REST + fetch), so
  // unlike the ASO Connect/Google Play adapters this registers
  // unconditionally rather than behind a config gate.
  registerSocialPublisherActionAdapter(
    actionRegistry,
    database,
    environment,
    { timeoutMs: 15_000 },
    logger.child({ component: "social-publisher" }),
  );
  registerChatwootSupportActionAdapter(
    actionRegistry,
    database,
    environment,
    {
      timeoutMs: config.chatwootTimeoutMs,
      allowedHosts: config.chatwootAllowedHosts,
    },
    logger.child({ component: "chatwoot-human-assist" }),
  );
  registerChatwootSupportAcknowledgementAdapter(
    actionRegistry,
    database,
    environment,
    {
      timeoutMs: config.chatwootTimeoutMs,
      allowedHosts: config.chatwootAllowedHosts,
    },
    logger.child({ component: "chatwoot-automatic-acknowledgement" }),
  );
  registerGrowthBookExperimentActionAdapter(
    actionRegistry,
    database,
    environment,
    {
      allowedHosts: config.growthBookWriteAllowedHosts,
      timeoutMs: config.growthBookWriteTimeoutMs,
    },
    logger.child({ component: "growthbook-experiment-actions" }),
  );
  registerGitHubIssueCreateActionAdapter(
    actionRegistry,
    database,
    environment,
    logger.child({ component: "github-issue-actions" }),
  );
  const actionRuntime = new ExternalActionRuntime(
    new PostgresExternalActionStore(database.sql),
    actionRegistry,
    logger.child({ component: "external-actions" }),
    {
      pollIntervalMs: config.externalActionPollMs,
      leaseDurationMs: config.externalActionLeaseMs,
      executionTimeoutMs: config.externalActionTimeoutMs,
      maxAttempts: config.externalActionMaxAttempts,
    },
    alerts,
  );
  const codingSandboxRuntime = createCodingSandboxRuntime(
    config,
    environment,
    database,
    artifactBlobStore,
    alerts,
  );
  const scheduler = new ScheduleDispatcher(
    new PostgresScheduleStore(database.sql),
    runStore,
    runCoordinator,
    logger.child({ component: "scheduler" }),
    {
      owner: `lantern-worker:${String(process.pid)}`,
      pollIntervalMs: config.schedulerPollMs,
      leaseDurationMs: config.schedulerLeaseMs,
      batchSize: config.schedulerBatchSize,
    },
  );
  const supportAcknowledgementScheduler = new SupportAcknowledgementScheduler(
    database,
    environment,
    {
      timeoutMs: config.chatwootTimeoutMs,
      allowedHosts: config.chatwootAllowedHosts,
    },
    recordAudit,
    logger.child({ component: "support-acknowledgement-scheduler" }),
  );
  const platformEmergencyStop = new PostgresPlatformEmergencyStopStore(
    database.sql,
  );
  const capabilityAutonomy = new CapabilityAutonomyService(
    new PostgresCapabilityAutonomyStore(database.sql),
    recordAudit,
    () => platformEmergencyStop.isStopped(),
  );
  const reliabilityStore = new PostgresCapabilityReliabilityStore(database.sql);
  const safetyProjector = new CapabilityReliabilitySafetyProjector(
    reliabilityStore,
    capabilityAutonomy,
    new CapabilityReliabilityService(
      reliabilityStore,
      capabilityAutonomy,
      recordAudit,
    ),
    alerts,
    recordAudit,
    logger.child({ component: "capability-reliability-safety" }),
    { pollIntervalMs: 15_000 },
  );
  const marketScoutingFindingsProjector = new MarketScoutingFindingsProjector({
    store: new PostgresMarketScoutingStore(database.sql),
    evidence: new PostgresEvidenceStore(database.sql),
    lifecycle: new PostgresLifecycleStore(database.sql),
    socialListening: new PostgresSocialListeningStore(database.sql),
    loadApplication: (applicationId) =>
      loadApplicationExecutionState(database, applicationId),
    isStopped: () =>
      new PostgresPlatformEmergencyStopStore(database.sql).isStopped(),
    logger: logger.child({ component: "market-scouting.findings-projector" }),
  });
  // Make partial startup resources visible to the shared shutdown path.
  resources = {
    database,
    ...(artifactBlobStore ? { artifactBlobStore } : {}),
    runtime,
    actionRuntime,
    ...(codingSandboxRuntime ? { codingSandboxRuntime } : {}),
    memoryProjector,
    safetyProjector,
    marketScoutingFindingsProjector,
    memoryBackend,
    telemetry,
    scheduler,
    supportAcknowledgementScheduler,
  };
  const marketingConfig: MarketingModelConfig = {
    defaultModel: {
      model: config.defaultModel,
      inputMicrosPerMillionTokens: config.inputPrice,
      outputMicrosPerMillionTokens: config.outputPrice,
    },
    largeModel: {
      model: config.largeModel,
      inputMicrosPerMillionTokens: config.largeInputPrice,
      outputMicrosPerMillionTokens: config.largeOutputPrice,
    },
    maxOutputTokens: config.maxOutputTokens,
  };
  const marketingHost = new EveHost(
    new EveHttpClientPort((agentId) => ({
      baseUrl:
        config.eveAgentHosts[agentId as keyof typeof config.eveAgentHosts],
      ...(config.eveHttpBasicAuth
        ? { auth: { basic: config.eveHttpBasicAuth } }
        : {}),
    })),
    new PostgresEveRunBindingStore(database.sql),
    new EveAgentRegistry(createMarketingEveRegistrations(marketingConfig)),
    createPostgresEveBudgetPort(database.sql),
    100,
    createMarketingConnectionGrantResolver(
      new PostgresIntegrationConnectionStore(database.sql),
    ),
  );
  logger.info(
    {
      eventType: "marketing.backend_configured",
      backend: "eve",
      roleCount: Object.keys(config.eveAgentHosts).length,
    },
    "Marketing agent backend configured",
  );
  registerMarketingCapabilities(
    runtime,
    database,
    marketingConfig,
    runCoordinator,
    marketingHost,
    companyMemory,
  );
  registerPublicPlayCollection(
    runtime,
    database,
    logger.child({ component: "public-play" }),
  );
  registerGrowthMission(
    runtime,
    database,
    runCoordinator,
    logger.child({ component: "growth-mission" }),
    recordAudit,
  );
  const marketScoutingConnections = new PostgresIntegrationConnectionStore(
    database.sql,
  );
  const marketScoutingAuthorityDependencies = {
    connections: marketScoutingConnections,
    applicationCompanyId: async (applicationId: string) =>
      (await loadApplicationExecutionState(database, applicationId))
        ?.companyId ?? null,
  };
  const marketScoutingSourceAuthority =
    createPublicForumMarketScoutingSourceAuthority(
      marketScoutingAuthorityDependencies,
    );
  const marketScoutingSourceExecutor =
    createPublicForumMarketScoutingSourceExecutor({
      authority: marketScoutingAuthorityDependencies,
      ...(config.firepandaCommand
        ? { firepandaCommand: config.firepandaCommand }
        : {}),
      ...(config.firepandaLightpandaCommand
        ? { firepandaLightpandaCommand: config.firepandaLightpandaCommand }
        : {}),
      firepandaTimeoutMs: config.firepandaTimeoutMs,
      isCurrentPolicy: async ({
        applicationId,
        companyId,
        policyRevision,
        policyDigest,
      }) => {
        const policy = await new PostgresMarketScoutingStore(
          database.sql,
        ).getPolicy(applicationId);
        return (
          policy?.lifecycle === "active" &&
          policy.companyId === companyId &&
          policy.revision === policyRevision &&
          policy.policyDigest === policyDigest
        );
      },
      socialListening: new PostgresSocialListeningStore(database.sql),
      loadApplication: (applicationId) =>
        loadApplicationExecutionState(database, applicationId),
      isStopped: () =>
        new PostgresPlatformEmergencyStopStore(database.sql).isStopped(),
      logger: logger.child({ component: "market-scouting.public-forum" }),
    });

  registerMarketScouting(
    runtime,
    database,
    logger.child({ component: "market-scouting" }),
    marketScoutingSourceExecutor,
    marketScoutingSourceAuthority,
    () => marketScoutingFindingsProjector.runPending(),
  );
  registerEvidenceCollectionCapabilities(
    runtime,
    database,
    {
      ...(config.pageSpeedApiKey
        ? { pageSpeedApiKey: config.pageSpeedApiKey }
        : {}),
      pageSpeedTimeoutMs: config.pageSpeedTimeoutMs,
    },
    logger.child({ component: "evidence-collection" }),
  );
  registerMastodonRecoveryReadCapability(
    runtime,
    database,
    environment,
    logger.child({ component: "mastodon-recovery-read" }),
  );
  registerGa4CollectionCapability(
    runtime,
    database,
    environment,
    config.ga4TimeoutMs,
    logger.child({ component: "ga4-collection" }),
    artifactBlobStore,
    config.maxObjectArtifactBytes,
  );
  registerPosthogCollectionCapability(
    runtime,
    database,
    environment,
    config.ga4TimeoutMs,
    logger.child({ component: "posthog-collection" }),
    artifactBlobStore,
    config.maxObjectArtifactBytes,
  );
  registerPaidMediaReconciliationCapability(
    runtime,
    database,
    environment,
    config.adportTimeoutMs,
    logger.child({ component: "paid-media-reconciliation" }),
  );
  registerSearchConsoleCollectionCapability(
    runtime,
    database,
    environment,
    config.searchConsoleTimeoutMs,
    logger.child({ component: "search-console-collection" }),
    artifactBlobStore,
    config.maxObjectArtifactBytes,
  );
  registerStoreReportCollectionCapability(
    runtime,
    database,
    environment,
    config.appStoreConnectTimeoutMs,
    config.googlePlayTimeoutMs,
    config.googlePlayExportTimeoutMs,
    logger.child({ component: "store-report-collection" }),
    artifactBlobStore,
    config.maxObjectArtifactBytes,
  );
  registerCustomerVoiceCollectionCapability(
    runtime,
    database,
    environment,
    config.googlePlayTimeoutMs,
    config.customerVoiceFeedTimeoutMs,
    config.customerVoiceFeedAllowedHosts,
    config.chatwootTimeoutMs,
    config.chatwootAllowedHosts,
    logger.child({ component: "customer-voice-collection" }),
  );
  registerMastodonMentionCollectionCapability(
    runtime,
    database,
    environment,
    config.mastodonMentionsTimeoutMs,
    logger.child({ component: "social-listening-collection" }),
  );
  registerRepositoryCiEvidenceCollectionCapability(
    runtime,
    database,
    environment,
    config.githubTimeoutMs,
    logger,
  );
  registerGooglePlayListingCollectionCapability(
    runtime,
    database,
    environment,
    {
      ...(config.googlePlayMcpCommand
        ? { command: config.googlePlayMcpCommand }
        : {}),
      ...(config.googlePlayMcpConfigPath
        ? { configPath: config.googlePlayMcpConfigPath }
        : {}),
      manifestRevision: config.googlePlayMcpManifestRevision,
      timeoutMs: config.googlePlayTimeoutMs,
    },
    logger.child({ component: "google-play-listing-collection" }),
    artifactBlobStore,
    config.maxObjectArtifactBytes,
  );
  if (config.googlePlayMcpCommand) {
    registerGooglePlayReleaseLifecycleCapability(
      runtime,
      database,
      environment,
      {
        command: config.googlePlayMcpCommand,
        ...(config.googlePlayMcpConfigPath
          ? { configPath: config.googlePlayMcpConfigPath }
          : {}),
        manifestRevision: config.googlePlayMcpManifestRevision,
        timeoutMs: config.googlePlayTimeoutMs,
      },
      logger.child({ component: "google-play-release-lifecycle" }),
    );
  }
  registerAppleStoreListingCollectionCapability(
    runtime,
    database,
    environment,
    config.appStoreConnectTimeoutMs,
    logger.child({ component: "apple-store-listing-collection" }),
    artifactBlobStore,
    config.maxObjectArtifactBytes,
  );
  registerAppTweakKeywordMetricsCapability(
    runtime,
    database,
    environment,
    config.appTweakTimeoutMs,
    logger.child({ component: "apptweak-keyword-metrics" }),
  );
  registerAppMarketCollectionCapability(
    runtime,
    database,
    {
      ...(config.appMarketMcpCommand
        ? { command: config.appMarketMcpCommand }
        : {}),
      timeoutMs: config.appMarketMcpTimeoutMs,
    },
    logger.child({ component: "app-market-collection" }),
  );
  registerAsoConnectInspectionCapability(
    runtime,
    database,
    environment,
    {
      ...(config.asoConnectCommand
        ? { command: config.asoConnectCommand }
        : {}),
      ...(config.asoConnectNodeCommand
        ? { nodeCommand: config.asoConnectNodeCommand }
        : {}),
      timeoutMs: config.asoConnectTimeoutMs,
    },
    logger.child({ component: "aso-connect-inspection" }),
  );
  registerMarketClaimCapability(runtime, database);
  registerLearningPromotionReevaluationCapability(
    runtime,
    database,
    companyMemory,
    recordAudit,
  );
  // The provider credential travels in the connection's secret. The request
  // deadline remains an operator-owned worker setting rather than a provider
  // or agent choice.
  const measurementCollector = registerLifecycleMeasurementCollectionCapability(
    runtime,
    database,
    environment,
    config.lifecycleMeasurementTimeoutMs,
    logger.child({ component: "lifecycle-measurement-collection" }),
  );
  registerExperimentEvaluationCapability(
    runtime,
    database,
    recordAudit,
    measurementCollector,
    experimentDecisionMaxAgeHoursFromEnv(
      environment.LANTERN_EXPERIMENT_DECISION_MAX_AGE_HOURS,
    ),
  );
  registerIntegrationHealthCapabilities(
    runtime,
    database,
    environment,
    config.pageSpeedTimeoutMs,
    config.ga4TimeoutMs,
    config.searchConsoleTimeoutMs,
    config.appStoreConnectTimeoutMs,
    config.appTweakTimeoutMs,
    config.appMarketMcpCommand,
    config.appMarketMcpTimeoutMs,
    config.asoConnectCommand,
    config.asoConnectNodeCommand,
    config.asoConnectTimeoutMs,
    config.googlePlayMcpCommand,
    config.googlePlayMcpConfigPath,
    config.googlePlayTimeoutMs,
    config.googlePlayExportTimeoutMs,
    config.dittofeedTimeoutMs,
    15_000,
    logger.child({ component: "integration-health" }),
  );

  await runtime.start();
  const startedResources = resources;
  scheduler.start();
  memoryProjector.start();
  safetyProjector.start();
  startedResources.marketScoutingFindingsProjector.start();
  await actionRuntime.start();
  await supportAcknowledgementScheduler.start();
  await codingSandboxRuntime?.start();
  const healthHost = config.healthHost;
  const healthPort = config.healthPort;
  const healthServer = createServer((request, response) => {
    void handleHealth(request, response, transport, database, logger).catch(
      (error: unknown) => {
        logger.error(
          { err: normalizeError(error), eventType: "health.response_failed" },
          "Worker health response failed",
        );
        if (!response.headersSent) response.writeHead(500);
        response.end();
      },
    );
  });
  await listenHttpServer(healthServer, healthPort, healthHost);
  startedResources.healthServer = healthServer;

  const purgeAuditEvents = async () => {
    try {
      const deletedCount = await audit.purgeOlderThan(
        config.auditRetentionDays,
      );
      logger.info(
        {
          eventType: "audit.retention.completed",
          deletedCount,
          retentionDays: config.auditRetentionDays,
        },
        "Audit retention completed",
      );
    } catch (error) {
      logger.error(
        { err: normalizeError(error), eventType: "audit.retention.failed" },
        "Audit retention failed",
      );
    }
  };
  const supportInvestigationStore = new PostgresSupportInvestigationStore(
    database.sql,
  );
  const purgeSupportInvestigationReceipts = async () => {
    try {
      const expiredCount =
        await supportInvestigationStore.purgeExpiredReceipts();
      logger.info(
        {
          eventType: "support_investigation.retention.completed",
          expiredCount,
        },
        "Support investigation receipt retention completed",
      );
    } catch (error) {
      logger.error(
        {
          err: normalizeError(error),
          eventType: "support_investigation.retention.failed",
        },
        "Support investigation receipt retention failed",
      );
    }
  };
  await purgeAuditEvents();
  await purgeSupportInvestigationReceipts();
  const retentionTimer = setInterval(
    () => {
      void purgeAuditEvents();
      void purgeSupportInvestigationReceipts();
    },
    24 * 60 * 60 * 1_000,
  );
  retentionTimer.unref();
  startedResources.retentionTimer = retentionTimer;

  logger.info(
    {
      eventType: "worker.started",
      capabilityCount: runtime.registeredCapabilityCount(),
      defaultModel: config.defaultModel,
      healthHost,
      healthPort,
      largeModel: config.largeModel,
      auditRetentionDays: config.auditRetentionDays,
      externalActionAdapterCount: actionRegistry.capabilities().length,
      payloadDraftAdapterConfigured: config.payloadApiKey !== undefined,
      pageSpeedConfigured: config.pageSpeedApiKey !== undefined,
      ga4CollectionEnabled: true,
      artifactBlobStoreConfigured: artifactBlobStore !== undefined,
      searchConsoleCollectionEnabled: true,
      schedulerPollMs: config.schedulerPollMs,
      metricsUrl: telemetry.metricsUrl,
    },
    "Lantern agent worker started",
  );
}

function artifactCredentials(environment: NodeJS.ProcessEnv): {
  credentials?: {
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken?: string;
  };
} {
  const accessKeyId = environment.AWS_ACCESS_KEY_ID;
  const secretAccessKey = environment.AWS_SECRET_ACCESS_KEY;
  if (!accessKeyId && !secretAccessKey) return {};
  if (!accessKeyId || !secretAccessKey) {
    throw new Error(
      "AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY must be configured together",
    );
  }
  return {
    credentials: {
      accessKeyId,
      secretAccessKey,
      ...(environment.AWS_SESSION_TOKEN
        ? { sessionToken: environment.AWS_SESSION_TOKEN }
        : {}),
    },
  };
}

async function handleHealth(
  request: IncomingMessage,
  response: ServerResponse,
  transport: PgBossAgentTransport,
  database: DatabaseClient,
  requestLogger: LanternLogger,
): Promise<void> {
  if (request.method !== "GET" || request.url !== "/healthz") {
    response.writeHead(404).end();
    return;
  }
  try {
    const [queue] = await Promise.all([
      transport.health(),
      database.sql`SELECT 1`,
    ]);
    if (!queue.ready) throw new Error("Agent queue is not ready");
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({ status: "ok", queueDepth: queue.queueDepth }),
    );
  } catch (error) {
    requestLogger.error(
      { err: normalizeError(error), eventType: "health.check_failed" },
      "Lantern agent worker health check failed",
    );
    response.writeHead(503, { "content-type": "application/json" });
    response.end(JSON.stringify({ status: "unavailable" }));
  }
}

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(
    { signal, eventType: "worker.stopping" },
    "Lantern agent worker shutting down",
  );
  const current = resources;
  if (!current) return;
  if (current.retentionTimer) clearInterval(current.retentionTimer);
  current.actionRuntime.stop();
  current.codingSandboxRuntime?.stop();
  current.memoryProjector.stop();
  current.safetyProjector.stop();
  current.marketScoutingFindingsProjector.stop();
  const healthServer = current.healthServer;
  const artifactBlobStore = current.artifactBlobStore;
  const cleanupSteps = [
    ...(healthServer
      ? [
          {
            eventType: "health.server_close_failed",
            message: "Worker health server shutdown failed",
            run: () => closeHttpServer(healthServer),
          },
        ]
      : []),
    {
      eventType: "scheduler.shutdown_failed",
      message: "Schedule dispatcher shutdown failed",
      run: () => current.scheduler.stop(),
    },
    {
      eventType: "support.acknowledgement.scheduler_shutdown_failed",
      message: "Support acknowledgement scheduler shutdown failed",
      run: () => current.supportAcknowledgementScheduler.stop(),
    },
    {
      eventType: "telemetry.shutdown_failed",
      message: "Worker telemetry shutdown failed",
      run: () => current.telemetry.shutdown(),
    },
    {
      eventType: "worker.runtime_stop_failed",
      message: "Agent runtime shutdown failed",
      run: () => current.runtime.stop(),
    },
    {
      eventType: "memory.backend_close_failed",
      message: "Mnemon memory backend shutdown failed",
      run: () => current.memoryBackend.close(),
    },
    ...(artifactBlobStore
      ? [
          {
            eventType: "artifact.storage_close_failed",
            message: "Artifact object storage client shutdown failed",
            run: () => Promise.resolve(artifactBlobStore.close()),
          },
        ]
      : []),
    {
      eventType: "database.close_failed",
      message: "Worker database shutdown failed",
      run: () => current.database.close(),
    },
  ];
  const failureCount = await runCleanupSteps(logger, cleanupSteps);
  if (failureCount > 0) process.exitCode = 1;
  logger.info(
    { signal, eventType: "worker.stopped", failureCount },
    "Lantern agent worker stopped",
  );
}

const lifecycle = installProcessLifecycle({
  logger,
  serviceName: "Lantern worker",
  shutdown,
});

await main().catch(async (error: unknown) => {
  logger.fatal(
    { err: normalizeError(error), eventType: "worker.startup_failed" },
    "Lantern agent worker failed to start",
  );
  process.exitCode = 1;
  await shutdown("startupFailure");
  lifecycle.forceExit();
});

/**
 * Coding jobs need both Daytona and artifact storage: a job whose transcript
 * and patch cannot be stored must never run. The Daytona key stays in this
 * process; it is never written to config, PostgreSQL, or sandboxes.
 */
function createCodingSandboxRuntime(
  config: WorkerConfig,
  environment: NodeJS.ProcessEnv,
  database: DatabaseClient,
  artifactBlobStore: S3ArtifactBlobStore | undefined,
  alerts: PostgresOperationalAlertStore,
): CodingSandboxRuntime | undefined {
  const apiKey = environment.LANTERN_DAYTONA_API_KEY;
  const missing = [
    ...(apiKey ? [] : ["LANTERN_DAYTONA_API_KEY"]),
    ...(config.daytonaSnapshot || config.daytonaImage
      ? []
      : ["LANTERN_DAYTONA_SNAPSHOT or LANTERN_DAYTONA_IMAGE"]),
    ...(artifactBlobStore ? [] : ["LANTERN_ARTIFACT_S3_URI"]),
  ];
  if (missing.length > 0 || !apiKey || !artifactBlobStore) {
    logger.warn(
      { eventType: "coding_sandbox.runtime_disabled", missing },
      "Coding sandbox jobs disabled: required configuration is missing",
    );
    return undefined;
  }
  return new CodingSandboxRuntime({
    store: new PostgresCodingSandboxStore(database.sql),
    bindings: new PostgresRepositoryCiEvidenceStore(database.sql),
    connections: new PostgresIntegrationConnectionStore(database.sql),
    environment,
    createGitHubClient: (token) =>
      new GitHubClient(token, { timeoutMs: config.githubTimeoutMs }),
    provider: new DaytonaCodingSandboxProvider({
      apiKey,
      ...(config.daytonaApiUrl ? { apiUrl: config.daytonaApiUrl } : {}),
      ...(config.daytonaTarget ? { target: config.daytonaTarget } : {}),
      ...(config.daytonaSnapshot ? { snapshot: config.daytonaSnapshot } : {}),
      ...(config.daytonaImage ? { image: config.daytonaImage } : {}),
    }),
    artifacts: artifactBlobStore,
    logger: logger.child({ component: "coding-sandbox" }),
    alerts,
    workerId: `lantern-worker:${String(process.pid)}`,
    options: {
      pollIntervalMs: config.codingSandboxPollMs,
      leaseMs: config.codingSandboxLeaseMs,
      heartbeatMs: config.codingSandboxHeartbeatMs,
    },
  });
}
