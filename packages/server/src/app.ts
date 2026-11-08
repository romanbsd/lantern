import { createPlayListingMetricsService } from "./play-listing-metrics-service.js";
import express, {
  type ErrorRequestHandler,
  type Express,
  type RequestHandler,
} from "express";
import { createApplicationEconomicsRouter } from "./routes/application-economics.js";
import { PostgresApplicationEconomicsStore } from "@lantern/db";
import {
  PostgresStoreConversionPlanStore,
  PostgresListingIntentStore,
} from "@lantern/db";
import type { ApplicationEconomicsReader } from "@lantern/contracts";
import { MastodonRecoveryReadService } from "./mastodon-recovery-read-service.js";
import { MastodonRecoveryAttributionService } from "./mastodon-recovery-attribution-service.js";
import { MastodonRecoveryAcceptanceService } from "./mastodon-recovery-acceptance-service.js";
import { PostgresMastodonRecoveryAcceptanceStore } from "@lantern/db";
import { PostgresMastodonDispatchGapStore } from "@lantern/db";
import { MastodonDispatchGapService } from "./mastodon-dispatch-gap-service.js";
import { BilledToolRecoveryService } from "./billed-tool-recovery-service.js";
import { AppTweakCreditService } from "./apptweak-credit-service.js";
import { PostgresAppTweakCreditStore } from "@lantern/db";
import { PostgresOperationalAlertTriageStore } from "@lantern/db";
import { OperationalAlertTriageService } from "./operational-alert-triage-service.js";
import {
  BilledToolCallService,
  GrowthStageService,
  CapabilityAutonomyService,
  ExternalActionAutonomyService,
  CapabilityReliabilityService,
  type BilledToolPolicy,
  type BilledToolBudgetPort,
  UnifapiSerpEvidenceProjector,
  createPaidMediaAdportClient,
  createPublicForumMarketScoutingSourceAuthority,
} from "@lantern/agent-runtime";
import {
  ApplicationIdSchema,
  unifapiProvider,
  unifapiPublicDataCapability,
  unifapiPublicDataScope,
  unifapiPublicDataTool,
} from "@lantern/contracts";
import {
  createAuditRecorder,
  normalizeError,
  createLogger,
  type AuditStore,
  type LanternLogger,
} from "@lantern/observability";
import {
  PostgresBilledToolCallStore,
  PostgresBilledToolRecoveryStore,
  PostgresBilledToolAdmissionReadStore,
  PostgresExternalActionAdmissionReadStore,
  PostgresBilledToolRecoveryQueueStore,
  PostgresBilledToolRecoveryHistoryStore,
  PostgresBilledToolDiagnosticStore,
  PostgresBilledToolEvidenceStore,
  PostgresBudgetStore,
  PostgresApplicationStore,
  PostgresAccountAccessStore,
  PostgresAccountApplicationStore,
  PostgresModelUsageStore,
  PostgresAssetApprovalStore,
  PostgresAssetReviewStore,
  PostgresExternalActionStore,
  PostgresGitHubIssueIntentStore,
  PostgresMastodonDispatchStore,
  PostgresExperimentDecisionStore,
  PostgresGrowthBookExperimentStore,
  PostgresLifecycleStore,
  PostgresLifecycleDeliveryStore,
  PostgresLifecycleMeasurementStore,
  PostgresIntegrationConnectionStore,
  PostgresPosthogContractCoverageStore,
  PostgresOpenSoulTaskStore,
  PostgresOpportunityPlanningStore,
  PostgresScheduleStore,
  PostgresCustomerVoiceStore,
  PostgresSupportEventStore,
  PostgresSupportInvestigationStore,
  PostgresSupportProductSignalStore,
  PostgresCampaignStore,
  PostgresEveFleetStore,
  PostgresStoreListingStore,
  PostgresProductFeedbackStore,
  PostgresProductRoadmapDecisionStore,
  PostgresProductGoalCommitmentStore,
  PostgresReleaseArtifactStore,
  PostgresReleaseTrainStore,
  PostgresSocialExportStore,
  PostgresSocialPublisherReservationStore,
  PostgresAttributionConfidenceStore,
  PostgresLearningPromotionStore,
  PostgresPaidMediaDraftStore,
  PostgresPaidMediaReconciliationStore,
  PostgresMemoryRecallQualityStore,
  type AttributionConfidenceStore,
  type LearningPromotionStore,
  type MemoryRecallQualityStore,
  type SocialPublisherReservationStore,
  PostgresEveRunBindingStore,
  PostgresEvidenceStore,
  PostgresRunStore,
  PostgresSocialListeningStore,
  PostgresCodingSandboxStore,
  PostgresRepositoryCiEvidenceStore,
  PostgresCapabilityAutonomyStore,
  PostgresCapabilityReliabilityStore,
  PostgresPlatformEmergencyStopStore,
  PostgresMarketScoutingStore,
  type DatabaseClient,
  type ApplicationStore,
  type AssetApprovalStore,
  type AssetReviewStore,
  type ExperimentDecisionStore,
  type LifecycleStore,
  type LifecycleDeliveryStore,
  type LifecycleMeasurementStore,
  type IntegrationConnectionStore,
  type SupportEventStore,
  type SupportInvestigationStore,
  type OpenSoulTaskStore,
  type OpportunityPlanningStore,
  type RunScheduleStore,
  type CampaignStore,
  type EveFleetStore,
  type StoreListingStore,
  type ProductFeedbackStore,
  type ProductRoadmapDecisionStore,
  type ProductGoalCommitmentStore,
  type ReleaseArtifactStore,
  type ReleaseTrainStore,
  type SocialExportStore,
  type GitHubIssueIntentStore,
} from "@lantern/db";
import {
  PayloadDraftService,
  PayloadPublicationService,
  PayloadActionReadService,
  PostgresPayloadDraftRepository,
  PostgresPayloadPublicationRepository,
  PostgresCreativeVariantStore,
  type CreativeVariantStore,
} from "@lantern/publishing";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import { SupportHumanAssistCommandService } from "./support-human-assist-command-service.js";
import {
  defaultEveFleetReconcilePaths,
  RunWispUnixClient,
  type EveFleetReconcilePaths,
} from "@lantern/runwisp";
import type { AuthSession, LanternAuth } from "./auth.js";
import {
  accountAuthCapabilities,
  createAuthHandler,
  resolveOperatorSession,
} from "./auth.js";
import { AccountAccessService } from "./account-access-service.js";
import { AccountApplicationService } from "./account-application-service.js";
import { AccountUsageService } from "./account-usage-service.js";
import {
  AccountRunService,
  type AccountResearchTransport,
} from "./account-run-service.js";
import { PostgresAccountRunStore } from "@lantern/db";
import { createAccountRunsRouter } from "./routes/account-runs.js";
import { createAccountWorkspaceRouter } from "./routes/account-workspace.js";
import { createAccountApplicationsRouter } from "./routes/account-applications.js";
import { createAccountUsageRouter } from "./routes/account-usage.js";
import {
  corsForTrustedOrigins,
  operatorFrom,
  requireOperator,
  requireTrustedOrigin,
} from "./http.js";
import { createApprovalsRouter } from "./routes/approvals.js";
import { createAuditEventsRouter } from "./routes/audit-events.js";
import {
  createBudgetsRouter,
  type BudgetReservationStore,
} from "./routes/budgets.js";
import { createApplicationsRouter } from "./routes/applications.js";
import { createRunsRouter, type RunControl } from "./routes/runs.js";
import { createEvidenceRouter } from "./routes/evidence.js";
import { createExternalActionsRouter } from "./routes/external-actions.js";
import { requestLogging, templatedPath } from "./request-logging.js";
import { classifyHttpError } from "./http-errors.js";
import { LifecycleRecordCommandService } from "./lifecycle-record-command-service.js";
import { OperatorCommandService } from "./operator-command-service.js";
import { ApplicationCommandService } from "./application-command-service.js";
import { ApprovalCommandService } from "./approval-command-service.js";
import { CampaignCommandService } from "./campaign-command-service.js";
import { CollectionQueueService } from "./collection-queue-service.js";
import { ExternalActionProposalService } from "./external-action-proposal-service.js";
import { GitHubIssueProposalService } from "./github-issue-proposal-service.js";
import { GooglePlayReleaseLifecycleCommandService } from "./google-play-release-lifecycle-command-service.js";
import { IntegrationConnectionCommandService } from "./integration-connection-command-service.js";
import { LifecycleOpsCommandService } from "./lifecycle-ops-command-service.js";
import { OpportunityPlanningCommandService } from "./opportunity-planning-command-service.js";
import { ProductFeedbackCommandService } from "./product-feedback-command-service.js";
import { ReleaseTrainCommandService } from "./release-train-command-service.js";
import { ScheduleCommandService } from "./schedule-command-service.js";
import { MarketScoutingCommandService } from "./market-scouting-command-service.js";
import { OneOffResearchRunService } from "./one-off-research-run-service.js";
import { SocialExportCommandService } from "./social-export-command-service.js";
import type {
  CustomerVoicePrivacyCommands,
  ExternalActionCommandStore,
  MemoryProjectionCommands,
} from "./operator-command-types.js";
import { createPayloadCommandsRouter } from "./routes/payload-commands.js";
import { createPayloadAgentsRouter } from "./routes/payload-agents.js";
import { EveFleetService } from "./eve-fleet-service.js";
import { createLifecycleRouter } from "./routes/lifecycle.js";
import { createLifecycleEngagementRouter } from "./routes/lifecycle-engagement.js";
import { createLifecycleDeliveryRouter } from "./routes/lifecycle-delivery.js";
import { createLifecycleMeasurementRouter } from "./routes/lifecycle-measurement.js";
import { createExperimentDecisionsRouter } from "./routes/experiment-decisions.js";
import { createProductRoadmapDecisionsRouter } from "./routes/product-roadmap-decisions.js";
import { ProductRoadmapDecisionService } from "./product-roadmap-decision-service.js";
import { createProductGoalCommitmentsRouter } from "./routes/product-goal-commitments.js";
import { ProductGoalCommitmentService } from "./product-goal-commitment-service.js";
import { PosthogContractScheduleService } from "./posthog-contract-schedules.js";
import {
  ExperimentDecisionService,
  experimentDecisionMaxAgeHoursFromEnv,
} from "@lantern/agent-runtime";
import { createIntegrationConnectionsRouter } from "./routes/integration-connections.js";
import { createSocialListeningRouter } from "./routes/social-listening.js";
import { createCodingSandboxRouter } from "./routes/coding-sandbox.js";
import { createRepositoryCiEvidenceRouter } from "./routes/repository-ci-evidence.js";
import { CodingSandboxJobService } from "./coding-sandbox-job-service.js";
import { RepositoryBindingCommandService } from "./repository-binding-command-service.js";
import { createPosthogContractCoverageRouter } from "./routes/posthog-contract-coverage.js";
import { PosthogContractCoverageService } from "./posthog-contract-coverage-service.js";
import { createChatwootWebhookRouter } from "./routes/chatwoot-webhooks.js";
import { createSupportInvestigationRouter } from "./routes/support-investigation.js";
import {
  createSupportProductClustersRouter,
  createSupportProductSignalsRouter,
} from "./routes/support-product-signals.js";
import { SupportProductSignalService } from "./support-product-signal-service.js";
import {
  GrowthBookExperimentProposalService,
  GrowthBookProposalError,
} from "./growthbook-experiment-proposal-service.js";
import {
  GrowthBookExperimentActionError,
  GrowthBookExperimentActions,
  parseGrowthBookWriteCredential,
  readGrowthBookSnapshot,
} from "@lantern/adapters";
import { createOpenSoulTasksRouter } from "./routes/opensoul-tasks.js";
import { OpenSoulTaskService } from "./opensoul-task-service.js";
import { createSchedulesRouter } from "./routes/schedules.js";
import { createMarketScoutingRouter } from "./routes/market-scouting.js";
import { createOpportunityPlanningRouter } from "./routes/opportunity-planning.js";
import { createAssetReviewsRouter } from "./routes/asset-reviews.js";
import { createCampaignsRouter } from "./routes/campaigns.js";
import { createContentDraftsRouter } from "./routes/content-drafts.js";
import { createCreativeVariantsRouter } from "./routes/creative-variants.js";
import { createStoreListingsRouter } from "./routes/store-listings.js";
import { createReleaseArtifactsRouter } from "./routes/release-artifacts.js";
import { createReleaseTrainsRouter } from "./routes/release-trains.js";
import { createDeliveryGatesRouter } from "./routes/delivery-gates.js";
import {
  createCampaignSocialExportsRouter,
  createSocialExportPackagesRouter,
} from "./routes/social-exports.js";
import { createSocialPublisherRouter } from "./routes/social-publisher.js";
import { createAttributionConfidenceRouter } from "./routes/attribution-confidence.js";
import { createCapabilityReliabilityRouter } from "./routes/capability-reliability.js";
import { createCapabilityAutonomyRouter } from "./routes/capability-autonomy.js";
import { AttributionConfidenceService } from "./attribution-confidence-service.js";
import { createLearningPromotionsRouter } from "./routes/learning-promotions.js";
import { LearningPromotionService } from "./learning-promotion-service.js";
import { MemoryRecallQualityService } from "./memory-recall-quality-service.js";
import { createMemoryRouter } from "./routes/memory.js";
import { createBilledToolsRouter } from "./routes/billed-tools.js";
import { createBilledToolAdmissionsRouter } from "./routes/billed-tool-admissions.js";
import { createExternalActionAdmissionsRouter } from "./routes/external-action-admissions.js";
import { createBilledToolRecoveryQueueRouter } from "./routes/billed-tool-recovery-queue.js";
import { createBilledToolRecoveryHistoryRouter } from "./routes/billed-tool-recovery-history.js";
import { createBilledToolDiagnosticsRouter } from "./routes/billed-tool-diagnostics.js";
import { createUnifapiRouter } from "./routes/unifapi.js";
import { createPaidMediaDraftRouter } from "./routes/paid-media-drafts.js";
import { createPaidMediaReconciliationRouter } from "./routes/paid-media-reconciliation.js";
import { PaidMediaDraftService } from "./paid-media-draft-service.js";
import { PaidMediaReconciliationService } from "./paid-media-reconciliation-service.js";
import {
  PostgresCompanyMemory,
  type CompanyMemory,
  type MeasuredMemoryRecall,
} from "@lantern/memory";

type SessionResolver = (
  request: Parameters<RequestHandler>[0],
) => Promise<AuthSession | null>;

// Mirrors the LANTERN_CHATWOOT_TIMEOUT_MS bound enforced in
// packages/agent-runtime/src/worker-config.ts, so a malformed, zero, or
// negative value fails closed at startup instead of aborting every
// investigation request immediately via an invalid setTimeout delay.
function chatwootTimeoutMsFromEnv(value: string | undefined): number {
  const parsed = Number(value ?? "30000");
  if (!Number.isInteger(parsed) || parsed < 1_000 || parsed > 120_000)
    throw new Error(
      "LANTERN_CHATWOOT_TIMEOUT_MS must be an integer between 1000 and 120000",
    );
  return parsed;
}

function growthBookWriteTimeoutMsFromEnv(value: string | undefined): number {
  const parsed = Number(value ?? "15000");
  if (!Number.isInteger(parsed) || parsed < 1_000 || parsed > 120_000)
    throw new Error(
      "LANTERN_GROWTHBOOK_WRITE_TIMEOUT_MS must be an integer between 1000 and 120000",
    );
  return parsed;
}

export function createApp(options: {
  database: DatabaseClient;
  applicationEconomics?: ApplicationEconomicsReader;
  auth?: LanternAuth;
  operatorCompanyId?: string;
  sessionResolver?: SessionResolver;
  applicationStore?: ApplicationStore;
  assetApprovalStore?: AssetApprovalStore;
  assetReviewStore?: AssetReviewStore;
  externalActionStore?: ExternalActionCommandStore;
  githubIssueIntentStore?: GitHubIssueIntentStore;
  lifecycleStore?: LifecycleStore;
  lifecycleDeliveryStore?: LifecycleDeliveryStore;
  lifecycleMeasurementStore?: LifecycleMeasurementStore;
  experimentDecisionStore?: ExperimentDecisionStore;
  experimentDecisionMaxAgeHours?: number;
  opportunityPlanningStore?: OpportunityPlanningStore;
  campaignStore?: CampaignStore;
  integrationConnectionStore?: IntegrationConnectionStore;
  supportEventStore?: SupportEventStore;
  supportInvestigationStore?: SupportInvestigationStore;
  chatwootAllowedHosts?: readonly string[];
  chatwootTimeoutMs?: number;
  webhookPublicBaseUrl?: string;
  budgetStore?: BudgetReservationStore &
    Pick<BilledToolBudgetPort, "getBilledToolAttribution">;
  runControl?: RunControl;
  accountRunTransport?: AccountResearchTransport;
  logger?: LanternLogger;
  audit?: AuditStore;
  payloadCommandSecrets?: readonly string[];
  payloadServiceId?: string;
  openSoulTaskStore?: OpenSoulTaskStore;
  openSoulTaskService?: OpenSoulTaskService;
  openSoulSigningSecrets?: readonly string[];
  openSoulServiceId?: string;
  memoryProjectionCommands?: MemoryProjectionCommands;
  scheduleStore?: RunScheduleStore;
  customerVoicePrivacy?: CustomerVoicePrivacyCommands;
  payloadDraftService?: Pick<PayloadDraftService, "list" | "propose">;
  payloadPublicationService?: Pick<
    PayloadPublicationService,
    "list" | "propose"
  >;
  payloadPublicUrl?: string;
  creativeVariantStore?: CreativeVariantStore;
  storeListingStore?: StoreListingStore;
  productFeedbackStore?: ProductFeedbackStore;
  productRoadmapDecisionStore?: ProductRoadmapDecisionStore;
  productGoalCommitmentStore?: ProductGoalCommitmentStore;
  releaseArtifactStore?: ReleaseArtifactStore;
  releaseTrainStore?: ReleaseTrainStore;
  socialExportStore?: SocialExportStore;
  socialPublisherReservationStore?: SocialPublisherReservationStore;
  attributionConfidenceStore?: AttributionConfidenceStore;
  learningPromotionStore?: LearningPromotionStore;
  trustedOrigins: readonly string[];
  eveFleetStore?: EveFleetStore;
  eveFleetReconcilePaths?: EveFleetReconcilePaths;
  runwispSocketPath?: string;
  memory?: Pick<CompanyMemory, "recall" | "retain"> & {
    recallWithDiagnostics?: (
      query: Parameters<CompanyMemory["recall"]>[0],
    ) => Promise<MeasuredMemoryRecall>;
  };
  memoryRecallQualityStore?: MemoryRecallQualityStore;
  learningMemory?: Pick<CompanyMemory, "hydrate" | "retain" | "supersede">;
  billedToolCallService?: BilledToolCallService;
  billedToolPolicies?: readonly BilledToolPolicy[];
  unifapiEvidenceProjector?: Pick<UnifapiSerpEvidenceProjector, "project">;
}): Express {
  const app = express();
  const logger =
    options.logger ??
    createLogger({ service: "lantern-server", level: "silent" });
  const budgetStore =
    options.budgetStore ?? new PostgresBudgetStore(options.database.sql);
  const applicationStore =
    options.applicationStore ??
    new PostgresApplicationStore(options.database.sql);
  const assetApprovalStore =
    options.assetApprovalStore ??
    new PostgresAssetApprovalStore(options.database.sql);
  const assetReviewStore =
    options.assetReviewStore ??
    new PostgresAssetReviewStore(options.database.sql);
  const externalActionStore =
    options.externalActionStore ??
    new PostgresExternalActionStore(options.database.sql);
  const lifecycleStore =
    options.lifecycleStore ?? new PostgresLifecycleStore(options.database.sql);
  const lifecycleDeliveryStore =
    options.lifecycleDeliveryStore ??
    new PostgresLifecycleDeliveryStore(options.database.sql);
  const lifecycleMeasurementStore =
    options.lifecycleMeasurementStore ??
    new PostgresLifecycleMeasurementStore(options.database.sql);
  const experimentDecisionStore =
    options.experimentDecisionStore ??
    new PostgresExperimentDecisionStore(options.database.sql);
  const opportunityPlanningStore =
    options.opportunityPlanningStore ??
    new PostgresOpportunityPlanningStore(options.database.sql);
  const campaignStore =
    options.campaignStore ?? new PostgresCampaignStore(options.database.sql);
  const integrationConnectionStore =
    options.integrationConnectionStore ??
    new PostgresIntegrationConnectionStore(options.database.sql);
  const paidMediaReconciliationStore = new PostgresPaidMediaReconciliationStore(
    options.database.sql,
  );
  const supportEventStore =
    options.supportEventStore ??
    new PostgresSupportEventStore(options.database.sql);
  const supportInvestigationStore =
    options.supportInvestigationStore ??
    new PostgresSupportInvestigationStore(options.database.sql);
  const chatwootAllowedHosts =
    options.chatwootAllowedHosts ??
    (process.env.LANTERN_CHATWOOT_ALLOWED_HOSTS ?? "")
      .split(",")
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean);
  const chatwootTimeoutMs =
    options.chatwootTimeoutMs ??
    chatwootTimeoutMsFromEnv(process.env.LANTERN_CHATWOOT_TIMEOUT_MS);
  const openSoulTaskStore =
    options.openSoulTaskStore ??
    new PostgresOpenSoulTaskStore(options.database.sql);
  const scheduleStore =
    options.scheduleStore ?? new PostgresScheduleStore(options.database.sql);
  const customerVoicePrivacy =
    options.customerVoicePrivacy ??
    new PostgresCustomerVoiceStore(options.database.sql);
  const payloadDraftService =
    options.payloadDraftService ??
    new PayloadDraftService(
      new PostgresPayloadDraftRepository(options.database.sql),
      new PostgresExternalActionStore(options.database.sql),
    );
  const payloadPublicationService =
    options.payloadPublicationService ??
    new PayloadPublicationService(
      new PostgresPayloadPublicationRepository(options.database.sql),
      new PostgresExternalActionStore(options.database.sql),
      options.payloadPublicUrl ?? "http://127.0.0.1:3211",
    );
  const creativeVariantStore =
    options.creativeVariantStore ??
    new PostgresCreativeVariantStore(options.database.sql);
  const storeListingStore =
    options.storeListingStore ??
    new PostgresStoreListingStore(options.database.sql);
  const productFeedbackStore =
    options.productFeedbackStore ??
    new PostgresProductFeedbackStore(options.database.sql);
  const productRoadmapDecisionStore =
    options.productRoadmapDecisionStore ??
    new PostgresProductRoadmapDecisionStore(options.database.sql);
  const productGoalCommitmentStore =
    options.productGoalCommitmentStore ??
    new PostgresProductGoalCommitmentStore(options.database.sql);
  const releaseArtifactStore =
    options.releaseArtifactStore ??
    new PostgresReleaseArtifactStore(options.database.sql);
  const releaseTrainStore =
    options.releaseTrainStore ??
    new PostgresReleaseTrainStore(options.database.sql);
  const socialExportStore =
    options.socialExportStore ??
    new PostgresSocialExportStore(options.database.sql);
  const socialPublisherReservationStore =
    options.socialPublisherReservationStore ??
    new PostgresSocialPublisherReservationStore(options.database.sql);
  const attributionConfidenceStore =
    options.attributionConfidenceStore ??
    new PostgresAttributionConfidenceStore(options.database.sql);
  const learningPromotionStore =
    options.learningPromotionStore ??
    new PostgresLearningPromotionStore(options.database.sql);
  const openSoulTaskService =
    options.openSoulTaskService ??
    (options.runControl
      ? new OpenSoulTaskService(openSoulTaskStore, options.runControl, logger)
      : undefined);
  const auth = options.auth;
  const accountAccessStore = new PostgresAccountAccessStore(
    options.database.sql,
  );
  const accountAccessService = new AccountAccessService(
    accountAccessStore,
    logger,
  );
  const accountApplicationService = new AccountApplicationService(
    new PostgresAccountApplicationStore(options.database.sql),
    logger.child({ component: "account-applications" }),
  );
  const accountUsageService = new AccountUsageService(
    new PostgresModelUsageStore(options.database.sql),
    logger.child({ component: "account-usage" }),
  );
  const accountRunService = new AccountRunService(
    new PostgresAccountRunStore(options.database.sql),
    logger.child({ component: "account-research" }),
    options.accountRunTransport,
  );
  const sessionResolver =
    options.sessionResolver ??
    (auth
      ? (request: Parameters<RequestHandler>[0]) =>
          resolveOperatorSession(auth, request, async (userId) => {
            const granted =
              await accountAccessService.hasPlatformOperatorGrant(userId);
            if (!granted) {
              logger.warn(
                {
                  eventType: "auth.operator_access_denied",
                  actor: { kind: "human", id: userId },
                  realm: "platform",
                },
                "Authenticated account has no platform operator grant",
              );
            }
            return granted;
          })
      : undefined);
  if (!sessionResolver)
    throw new Error("An auth instance or session resolver is required");

  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(requestLogging(logger));
  app.use(corsForTrustedOrigins(options.trustedOrigins));

  // Better Auth reads the raw request stream, so its handler must be mounted
  // before express.json() consumes the body.
  if (auth) app.all("/api/auth/*authPath", createAuthHandler(auth));
  app.get("/api/account/auth-capabilities", (_request, response) => {
    if (!auth) return response.status(503).json({ error: "auth_unavailable" });
    return response.json(accountAuthCapabilities(auth));
  });

  app.use(
    "/webhooks/chatwoot",
    createChatwootWebhookRouter({
      store: supportEventStore,
      logger: logger.child({ component: "chatwoot-webhooks" }),
      resolveSecret: (secretRef) =>
        resolveSecret(process.env, {
          name: secretRef,
          required: false,
        })?.reveal(),
    }),
  );

  app.use(express.json({ limit: "256kb" }));

  if (auth) {
    app.use(
      "/api/account/workspace",
      createAccountWorkspaceRouter({
        auth,
        service: accountAccessService,
        trustedOrigins: options.trustedOrigins,
      }),
    );
  } else {
    app.use("/api/account/workspace", (_request, response) => {
      response.status(401).json({ error: "unauthorized" });
    });
  }

  app.use(
    "/api/account/applications",
    createAccountApplicationsRouter({
      ...(auth ? { auth } : {}),
      service: accountApplicationService,
      trustedOrigins: options.trustedOrigins,
    }),
  );
  app.use(
    "/api/account/usage",
    createAccountUsageRouter({
      ...(auth ? { auth } : {}),
      service: accountUsageService,
    }),
  );

  app.use(
    "/api/account/applications",
    createAccountRunsRouter({
      ...(auth ? { auth } : {}),
      service: accountRunService,
      trustedOrigins: options.trustedOrigins,
      logger,
    }),
  );

  app.get("/healthz", async (_request, response) => {
    await options.database.sql`SELECT 1`;
    response.json({ status: "ok" });
  });

  app.use(
    "/api",
    requireTrustedOrigin(options.trustedOrigins),
    requireOperator(sessionResolver),
  );

  const recordAudit = createAuditRecorder({
    audit: options.audit,
    logger,
    service: "lantern-server",
  });
  const eveFleetStore =
    options.eveFleetStore ?? new PostgresEveFleetStore(options.database.sql);
  const runwisp = new RunWispUnixClient({
    socketPath:
      options.runwispSocketPath ??
      process.env.LANTERN_RUNWISP_SOCKET ??
      "/run/lantern/runwisp.sock",
  });
  const eveFleet = new EveFleetService({
    store: eveFleetStore,
    runwisp,
    paths: options.eveFleetReconcilePaths ?? defaultEveFleetReconcilePaths(),
    audit: recordAudit,
    logger: logger.child({ component: "eve-fleet" }),
  });
  const evidence = new PostgresEvidenceStore(options.database.sql);
  const attributionConfidence = new AttributionConfidenceService(
    applicationStore,
    evidence,
    attributionConfidenceStore,
    recordAudit,
  );
  const learningMemory =
    options.learningMemory ?? new PostgresCompanyMemory(options.database.sql);
  const learningPromotions = new LearningPromotionService(
    applicationStore,
    learningPromotionStore,
    learningMemory,
    recordAudit,
  );
  const experimentDecisions = new ExperimentDecisionService(
    experimentDecisionStore,
    lifecycleMeasurementStore,
    lifecycleStore,
    recordAudit,
    options.experimentDecisionMaxAgeHours ??
      experimentDecisionMaxAgeHoursFromEnv(
        process.env.LANTERN_EXPERIMENT_DECISION_MAX_AGE_HOURS,
      ),
  );
  const productRoadmapDecisions = new ProductRoadmapDecisionService(
    productRoadmapDecisionStore,
    applicationStore,
    recordAudit,
  );
  const productGoalCommitments = new ProductGoalCommitmentService(
    productGoalCommitmentStore,
    applicationStore,
    recordAudit,
  );
  const posthogContractSchedules = new PosthogContractScheduleService(
    options.database.sql,
    recordAudit,
  );
  const repositoryCiEvidenceStore = new PostgresRepositoryCiEvidenceStore(
    options.database.sql,
  );
  const repositoryBindings = new RepositoryBindingCommandService(
    applicationStore,
    // Always transaction-bound: an injected pool-backed store would take a
    // second pool connection inside the mutation transaction.
    (transaction) => new PostgresIntegrationConnectionStore(transaction),
    repositoryCiEvidenceStore,
    recordAudit,
  );
  const codingSandboxJobs = new CodingSandboxJobService(
    applicationStore,
    repositoryCiEvidenceStore,
    new PostgresCodingSandboxStore(options.database.sql),
    recordAudit,
  );
  const collectionQueues = options.runControl
    ? new CollectionQueueService(
        applicationStore,
        integrationConnectionStore,
        options.runControl,
        recordAudit,
        repositoryCiEvidenceStore,
        supportEventStore,
      )
    : undefined;
  const paidMedia = new PaidMediaReconciliationService(
    applicationStore,
    integrationConnectionStore,
    paidMediaReconciliationStore,
    recordAudit,
    options.runControl,
  );
  const externalActionProposals = new ExternalActionProposalService(
    applicationStore,
    externalActionStore,
    recordAudit,
    integrationConnectionStore,
    storeListingStore,
    socialExportStore,
    socialPublisherReservationStore,
    payloadDraftService,
    payloadPublicationService,
    releaseArtifactStore,
    lifecycleDeliveryStore,
    evidence,
    campaignStore,
  );
  const githubIssueProposals = new GitHubIssueProposalService(
    options.githubIssueIntentStore ??
      new PostgresGitHubIssueIntentStore(options.database.sql),
    recordAudit,
  );
  const applicationCommands = new ApplicationCommandService(
    applicationStore,
    recordAudit,
    options.operatorCompanyId ?? "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  );
  const approvalCommands = new ApprovalCommandService(
    applicationStore,
    assetApprovalStore,
    externalActionStore,
    recordAudit,
    assetReviewStore,
    options.runControl,
    lifecycleDeliveryStore,
  );
  const campaignCommands = new CampaignCommandService(
    recordAudit,
    campaignStore,
  );
  const googlePlayReleaseLifecycleCommands =
    new GooglePlayReleaseLifecycleCommandService(
      applicationStore,
      recordAudit,
      externalActionStore,
      options.runControl,
    );
  const integrationConnectionCommands = new IntegrationConnectionCommandService(
    recordAudit,
    integrationConnectionStore,
    options.runControl,
    supportEventStore,
  );
  const lifecycleOpsCommands = new LifecycleOpsCommandService(
    applicationStore,
    recordAudit,
    integrationConnectionStore,
    evidence,
    evidence,
    lifecycleMeasurementStore,
  );
  const opportunityPlanningCommands = new OpportunityPlanningCommandService(
    recordAudit,
    opportunityPlanningStore,
  );
  const supportProductSignals = new SupportProductSignalService(
    applicationStore,
    new PostgresSupportProductSignalStore(options.database.sql),
    recordAudit,
  );
  const growthBookExperiments = new GrowthBookExperimentProposalService({
    audit: recordAudit,
    evidence,
    externalActions: externalActionStore,
    loadApplication: async (applicationId) => {
      const companyId = await applicationStore.companyId(
        applicationId as never,
      );
      const rows = await options.database.sql<
        Array<{ status: string; external_actions_enabled: boolean }>
      >`
        SELECT app.status, controls.external_actions_enabled
          FROM applications app
          JOIN application_controls controls ON controls.application_id = app.id
         WHERE app.id = ${applicationId}
         LIMIT 1
      `;
      const row = rows[0];
      if (!row || !companyId) return null;
      return {
        companyId,
        externalActionsEnabled: row.external_actions_enabled,
        status: row.status,
      };
    },
    loadConnection: async (applicationId, connectionId) => {
      const connection = await integrationConnectionStore.get(
        applicationId,
        connectionId,
      );
      if (!connection?.applicationId) return null;
      return {
        accountIdentity: connection.accountIdentity,
        applicationId: connection.applicationId,
        capabilities: connection.capabilities,
        companyId: connection.companyId,
        enabled: connection.enabled,
        healthStatus: connection.health.status,
        id: connection.id,
        provider: connection.provider,
      };
    },
    loadDecision: async (applicationId, decisionId) => {
      const decision = await experimentDecisionStore.getDecision(
        applicationId,
        decisionId,
      );
      if (!decision) return null;
      return {
        action: decision.action,
        createdAt: decision.createdAt,
        experimentId: decision.experimentId,
        id: decision.id,
        measurementEvidenceId: decision.measurementEvidenceId,
        verdict: decision.verdict,
      };
    },
    canonicalExperimentExists: async (applicationId, experimentId) => {
      const rows = await options.database.sql<Array<{ exists: boolean }>>`
        SELECT EXISTS (
          SELECT 1 FROM experiments
           WHERE application_id = ${applicationId} AND id = ${experimentId}
        ) AS exists
      `;
      return rows[0]?.exists === true;
    },
    measurementPlanExists: async (applicationId, planId, primaryMetric) => {
      const rows = await options.database.sql<Array<{ plan: unknown }>>`
        SELECT plan FROM lifecycle_measurement_plans
         WHERE application_id = ${applicationId} AND id = ${planId}
         LIMIT 1
      `;
      const plan = rows[0]?.plan;
      if (!plan || typeof plan !== "object") {
        return { exists: false, primaryMetricMatches: false };
      }
      const primary = (plan as { primaryMetric?: unknown }).primaryMetric;
      const metricKey = primaryMetricKey(primary);
      return {
        exists: true,
        primaryMetricMatches: metricKey === primaryMetric,
      };
    },
    proposals: new PostgresGrowthBookExperimentStore(options.database.sql),
    readSnapshot: async (input) => {
      const connection = await integrationConnectionStore.get(
        input.applicationId,
        input.connectionId,
      );
      if (!connection?.secretRef) {
        throw new GrowthBookProposalError(
          "GrowthBook write connection has no secret reference",
          "connection_not_authorized",
        );
      }
      let credential: ReturnType<typeof parseGrowthBookWriteCredential>;
      try {
        credential = parseGrowthBookWriteCredential(
          resolveSecret(process.env, {
            maxBytes: 8_192,
            name: connection.secretRef,
          }).reveal(),
        );
      } catch (error) {
        if (
          error instanceof SecretResolutionError ||
          error instanceof GrowthBookExperimentActionError
        ) {
          throw new GrowthBookProposalError(
            "GrowthBook write credential is unavailable",
            "connection_not_authorized",
            error,
          );
        }
        throw error;
      }
      const hosts = (process.env.LANTERN_GROWTHBOOK_WRITE_ALLOWED_HOSTS ?? "")
        .split(",")
        .map((host) => host.trim().toLowerCase().replace(/\.$/, ""))
        .filter(Boolean);
      if (hosts.length === 0) {
        throw new GrowthBookProposalError(
          "GrowthBook write host allowlist is not configured",
          "connection_not_authorized",
        );
      }
      const client = new GrowthBookExperimentActions(
        credential,
        hosts,
        growthBookWriteTimeoutMsFromEnv(
          process.env.LANTERN_GROWTHBOOK_WRITE_TIMEOUT_MS,
        ),
      );
      return readGrowthBookSnapshot(client, input);
    },
  });
  const productFeedbackCommands = new ProductFeedbackCommandService(
    applicationStore,
    recordAudit,
    productFeedbackStore,
    customerVoicePrivacy,
  );
  const releaseTrainCommands = new ReleaseTrainCommandService(
    applicationStore,
    externalActionStore,
    recordAudit,
    releaseTrainStore,
    releaseArtifactStore,
    evidence,
    evidence,
  );
  const scheduleCommands = new ScheduleCommandService(
    applicationStore,
    recordAudit,
    scheduleStore,
    integrationConnectionStore,
    options.runControl,
  );
  const socialExportCommands = new SocialExportCommandService(
    recordAudit,
    socialExportStore,
  );
  const supportHumanAssist = new SupportHumanAssistCommandService(
    applicationStore,
    externalActionStore,
    recordAudit,
    integrationConnectionStore,
    supportEventStore,
    evidence,
    {
      chatwootAllowedHosts,
      chatwootTimeoutMs,
      loadSecret: (secretRef) =>
        resolveSecret(process.env, { name: secretRef }).reveal(),
    },
  );
  const platformEmergencyStop = new PostgresPlatformEmergencyStopStore(
    options.database.sql,
  );
  const capabilityAutonomy = new CapabilityAutonomyService(
    new PostgresCapabilityAutonomyStore(options.database.sql),
    recordAudit,
    () => platformEmergencyStop.isStopped(),
    () => new Date(),
    logger,
  );
  const capabilityReliability = new CapabilityReliabilityService(
    new PostgresCapabilityReliabilityStore(options.database.sql),
    capabilityAutonomy,
    recordAudit,
  );
  const externalActionAutonomy = new ExternalActionAutonomyService(
    new PostgresExternalActionStore(options.database.sql),
    socialExportStore,
    capabilityAutonomy,
    logger,
  );
  const paidMediaDrafts = new PaidMediaDraftService({
    evidence,
    drafts: new PostgresPaidMediaDraftStore(options.database.sql),
    bindings: paidMediaReconciliationStore,
    budgets: new PostgresBudgetStore(options.database.sql),
    connections: integrationConnectionStore,
    previewClientFor: (connection, provider) =>
      createPaidMediaAdportClient({
        connection,
        provider,
        environment: process.env,
        logger: logger.child({ component: "adport-preview" }),
      }),
    audit: recordAudit,
    logger: logger.child({ component: "paid-media-drafts" }),
  });
  const marketScoutingCommands = new MarketScoutingCommandService(
    applicationStore,
    integrationConnectionStore,
    new PostgresMarketScoutingStore(options.database.sql),
    scheduleCommands,
    recordAudit,
    logger.child({ component: "market-scouting" }),
    () => platformEmergencyStop.isStopped(),
    undefined,
    createPublicForumMarketScoutingSourceAuthority({
      connections: integrationConnectionStore,
      applicationCompanyId: (applicationId) =>
        applicationStore.companyId(ApplicationIdSchema.parse(applicationId)),
    }),
  );
  app.locals.marketScoutingReconcile = () =>
    marketScoutingCommands.reconcilePendingActivationIntents();
  const commands = new OperatorCommandService({
    marketScouting: marketScoutingCommands,
    playListingMetrics: createPlayListingMetricsService(
      options.database.sql,
      logger.child({ component: "play-listing-metrics" }),
    ),
    operationalAlerts: new OperationalAlertTriageService(
      new PostgresOperationalAlertTriageStore(options.database.sql),
      logger.child({ component: "operational-alert-triage" }),
    ),
    growthStages: new GrowthStageService(options.database, recordAudit),
    mastodonDispatchGaps: new MastodonDispatchGapService(
      new PostgresMastodonDispatchGapStore(options.database.sql),
      recordAudit,
    ),
    mastodonRecoveryAcceptances: new MastodonRecoveryAcceptanceService(
      new PostgresMastodonRecoveryAcceptanceStore(options.database.sql),
      integrationConnectionStore,
      recordAudit,
      logger,
    ),
    mastodonRecoveryAttributions: new MastodonRecoveryAttributionService(
      new PostgresMastodonDispatchStore(options.database.sql),
      recordAudit,
    ),
    ...(options.runControl
      ? {
          mastodonRecoveryReads: new MastodonRecoveryReadService(
            new PostgresMastodonDispatchStore(options.database.sql),
            options.runControl,
            recordAudit,
          ),
        }
      : {}),
    billedToolRecovery: new BilledToolRecoveryService(
      new PostgresBilledToolRecoveryStore(options.database.sql),
      recordAudit,
    ),
    appTweakCredits: new AppTweakCreditService(
      new PostgresAppTweakCreditStore(options.database.sql),
      recordAudit,
    ),
    applications: applicationCommands,
    approvals: approvalCommands,
    campaigns: campaignCommands,
    googlePlayReleaseLifecycle: googlePlayReleaseLifecycleCommands,
    integrationConnections: integrationConnectionCommands,
    lifecycleOps: lifecycleOpsCommands,
    opportunityPlanning: opportunityPlanningCommands,
    productFeedback: productFeedbackCommands,
    releaseTrains: releaseTrainCommands,
    schedules: scheduleCommands,
    ...(options.runControl
      ? {
          researchRuns: new OneOffResearchRunService(
            applicationStore,
            options.runControl,
            recordAudit,
          ),
        }
      : {}),
    socialExports: socialExportCommands,
    audit: recordAudit,
    ...(collectionQueues ? { collectionQueues } : {}),
    paidMedia,
    paidMediaDrafts,
    externalActionProposals,
    githubIssueProposals,
    ...(options.memoryProjectionCommands
      ? { memoryProjections: options.memoryProjectionCommands }
      : {}),
    eveFleet,
    productRoadmap: productRoadmapDecisions,
    productGoalCommitments,
    posthogContractSchedules,
    experimentDecisions,
    supportHumanAssist,
    repositoryBindings,
    codingSandboxJobs,
    capabilityReliability,
    capabilityAutonomy,
    supportProductSignals,
    externalActionAutonomy,
    growthBookExperiments,
    lifecycleRecords: new LifecycleRecordCommandService(
      lifecycleStore,
      recordAudit,
      new PostgresStoreConversionPlanStore(options.database.sql),
      new PostgresListingIntentStore(options.database.sql),
    ),
  });
  if (options.payloadCommandSecrets?.length) {
    app.use(
      "/internal/payload/commands",
      createPayloadCommandsRouter({
        secrets: options.payloadCommandSecrets,
        serviceId: options.payloadServiceId ?? "payload-cms",
        commands,
        logger,
      }),
    );
    app.use(
      "/internal/payload/agents",
      createPayloadAgentsRouter({
        secrets: options.payloadCommandSecrets,
        serviceId: options.payloadServiceId ?? "payload-cms",
        fleet: eveFleet,
        sql: options.database.sql as unknown as Parameters<
          typeof createPayloadAgentsRouter
        >[0]["sql"],
        runwisp,
        logger,
      }),
    );
  }

  if (options.openSoulSigningSecrets?.length && openSoulTaskService) {
    app.use(
      "/internal/opensoul/tasks",
      createOpenSoulTasksRouter({
        secrets: options.openSoulSigningSecrets,
        serviceId: options.openSoulServiceId ?? "opensoul",
        store: openSoulTaskStore,
        tasks: openSoulTaskService,
        logger,
      }),
    );
  }

  const eveBindings = new PostgresEveRunBindingStore(options.database.sql);
  const memory: Pick<CompanyMemory, "recall" | "retain"> & {
    recallWithDiagnostics?: (
      query: Parameters<CompanyMemory["recall"]>[0],
    ) => Promise<MeasuredMemoryRecall>;
  } = options.memory ?? new PostgresCompanyMemory(options.database.sql);
  const memoryRecallQuality = new MemoryRecallQualityService(
    options.memoryRecallQualityStore ??
      new PostgresMemoryRecallQualityStore(options.database.sql),
    logger.child({ component: "memory-recall-quality" }),
  );
  const recallWithDiagnostics = memory.recallWithDiagnostics?.bind(memory);
  const companyIdForApplication = async (applicationId: string) => {
    const rows = await options.database.sql<
      Array<{ company_id: string }>
    >`SELECT company_id FROM applications WHERE id = ${applicationId}`;
    return rows[0]?.company_id ?? null;
  };
  app.use(
    "/internal/memory",
    createMemoryRouter({
      lookupBinding: (sessionId) => eveBindings.getBySessionId(sessionId),
      companyIdForApplication,
      recall: (query) => memory.recall(query),
      ...(recallWithDiagnostics ? { recallWithDiagnostics } : {}),
      quality: memoryRecallQuality,
      requireEvidence: (applicationId, evidenceIds) =>
        evidence.requireAll(applicationId, evidenceIds),
      retain: (record) => memory.retain(record),
      logger: logger.child({ component: "memory-router" }),
    }),
  );
  const billedToolCallService =
    options.billedToolCallService ??
    new BilledToolCallService(
      new PostgresBilledToolCallStore(options.database.sql),
      budgetStore,
      integrationConnectionStore,
      options.billedToolPolicies ?? [
        {
          toolId: unifapiPublicDataTool,
          provider: unifapiProvider,
          capability: unifapiPublicDataCapability,
          grantedScope: unifapiPublicDataScope,
          maxEstimatedCostMicros: "1000000",
        },
      ],
      logger.child({ component: "billed-tool-calls" }),
    );
  app.use(
    "/internal/billed-tools",
    createBilledToolsRouter({
      sessions: {
        lookupBinding: (sessionId) => eveBindings.getBySessionId(sessionId),
        logger: logger.child({ component: "eve-session" }),
      },
      service: billedToolCallService,
    }),
  );
  const unifapiEvidenceProjector =
    options.unifapiEvidenceProjector ??
    new UnifapiSerpEvidenceProjector(
      billedToolCallService,
      new PostgresRunStore(options.database.sql),
      evidence,
      lifecycleStore,
      logger.child({ component: "unifapi-evidence" }),
      new PostgresBilledToolEvidenceStore(options.database.sql),
    );
  app.use(
    "/internal/unifapi",
    createUnifapiRouter({
      sessions: {
        lookupBinding: (sessionId) => eveBindings.getBySessionId(sessionId),
        logger: logger.child({ component: "eve-session" }),
      },
      projector: unifapiEvidenceProjector,
    }),
  );

  app.get("/api/session", (_request, response) => {
    response.json({ user: operatorFrom(response) });
  });
  app.use(
    "/api/applications",
    createApplicationsRouter(applicationStore, applicationCommands),
  );
  app.use(
    "/api/applications/:applicationId/market-scouting",
    createMarketScoutingRouter(marketScoutingCommands),
  );
  app.use(
    "/api/applications/:applicationId/integration-connections",
    createIntegrationConnectionsRouter(
      integrationConnectionStore,
      integrationConnectionCommands,
      supportEventStore,
      options.webhookPublicBaseUrl ?? "http://127.0.0.1:3210",
    ),
  );
  app.use(
    "/api/applications/:applicationId/posthog-contract-coverage",
    createPosthogContractCoverageRouter(
      new PosthogContractCoverageService(
        new PostgresPosthogContractCoverageStore(options.database.sql),
      ),
    ),
  );
  app.use(
    "/api/applications/:applicationId/social-listening",
    createSocialListeningRouter(
      new PostgresSocialListeningStore(options.database.sql),
    ),
  );
  app.use(
    "/api/applications/:applicationId/repository-ci-evidence",
    createRepositoryCiEvidenceRouter(repositoryCiEvidenceStore),
  );
  app.use(
    "/api/applications/:applicationId/coding-sandbox",
    createCodingSandboxRouter(codingSandboxJobs),
  );
  app.use(
    "/api/applications/:applicationId/support-product-signals",
    createSupportProductSignalsRouter(supportProductSignals),
  );
  app.use(
    "/api/applications/:applicationId/support-product-clusters",
    createSupportProductClustersRouter(supportProductSignals),
  );
  app.use(
    "/api/applications/:applicationId/support-investigation",
    createSupportInvestigationRouter({
      store: supportInvestigationStore,
      environment: process.env,
      chatwootAllowedHosts,
      chatwootTimeoutMs,
      trustedOrigins: options.trustedOrigins,
      logger: logger.child({ component: "support-investigation" }),
    }),
  );
  app.use(
    "/api/applications/:applicationId/schedules",
    createSchedulesRouter(scheduleStore, scheduleCommands),
  );
  app.use(
    "/api/applications/:applicationId/budget-reservations",
    createBudgetsRouter(budgetStore, recordAudit),
  );
  app.use(
    "/api/applications/:applicationId/approvals",
    createApprovalsRouter(assetApprovalStore, approvalCommands),
  );
  app.use(
    "/api/applications/:applicationId/assets",
    createAssetReviewsRouter(approvalCommands),
  );
  app.use(
    "/api/applications/:applicationId/evidence",
    createEvidenceRouter(options.database, recordAudit),
  );
  app.use(
    "/api/applications/:applicationId/attribution-confidence",
    createAttributionConfidenceRouter(attributionConfidence),
  );
  app.use(
    "/api/applications/:applicationId/capability-reliability",
    createCapabilityReliabilityRouter(capabilityReliability),
  );
  app.use(
    "/api/applications/:applicationId/capability-autonomy",
    createCapabilityAutonomyRouter(
      capabilityAutonomy,
      logger,
      externalActionAutonomy,
    ),
  );
  app.use(
    "/api/applications/:applicationId/external-action-admissions",
    createExternalActionAdmissionsRouter(
      new PostgresExternalActionAdmissionReadStore(options.database.sql),
    ),
  );
  app.use(
    "/api/applications/:applicationId/billed-tool-admissions",
    createBilledToolAdmissionsRouter(
      new PostgresBilledToolAdmissionReadStore(options.database.sql),
    ),
  );
  app.use(
    "/api/applications/:applicationId/billed-tool-recovery-queue",
    createBilledToolRecoveryQueueRouter(
      new PostgresBilledToolRecoveryQueueStore(options.database.sql),
    ),
  );
  app.use(
    "/api/applications/:applicationId/billed-tool-recovery-receipts",
    createBilledToolRecoveryHistoryRouter(
      new PostgresBilledToolRecoveryHistoryStore(options.database.sql),
    ),
  );
  app.use(
    "/api/applications/:applicationId/billed-tool-calls",
    createBilledToolDiagnosticsRouter(
      new PostgresBilledToolDiagnosticStore(options.database.sql),
    ),
  );
  app.use(
    "/api/applications/:applicationId/learning-promotions",
    createLearningPromotionsRouter(learningPromotions),
  );
  app.use(
    "/api/applications/:applicationId/product",
    createProductRoadmapDecisionsRouter(productRoadmapDecisions),
  );
  app.use(
    "/api/applications/:applicationId/product",
    createProductGoalCommitmentsRouter(productGoalCommitments),
  );
  app.use(
    "/api/applications/:applicationId/lifecycle",
    createLifecycleRouter(lifecycleStore, recordAudit),
  );
  app.use(
    "/api/applications/:applicationId/lifecycle",
    createLifecycleEngagementRouter(lifecycleOpsCommands),
  );
  app.use(
    "/api/applications/:applicationId/lifecycle",
    createLifecycleDeliveryRouter(externalActionProposals),
  );
  app.use(
    "/api/applications/:applicationId/lifecycle",
    createLifecycleMeasurementRouter(lifecycleOpsCommands),
  );
  app.use(
    "/api/applications/:applicationId/lifecycle",
    createExperimentDecisionsRouter(experimentDecisions),
  );
  app.use(
    "/api/applications/:applicationId/opportunity-planning",
    createOpportunityPlanningRouter(
      opportunityPlanningStore,
      opportunityPlanningCommands,
    ),
  );
  app.use(
    "/api/applications/:applicationId/campaigns",
    createCampaignsRouter(campaignStore, campaignCommands),
  );
  app.use(
    "/api/applications/:applicationId/paid-media/drafts",
    createPaidMediaDraftRouter(paidMediaDrafts),
  );
  app.use(
    "/api/applications/:applicationId/economics",
    createApplicationEconomicsRouter(
      options.applicationEconomics ??
        new PostgresApplicationEconomicsStore(options.database.sql),
    ),
  );
  app.use(
    "/api/applications/:applicationId/paid-media",
    createPaidMediaReconciliationRouter(paidMedia),
  );
  app.use(
    "/api/applications/:applicationId/campaigns/:campaignId/social-exports",
    createCampaignSocialExportsRouter(socialExportCommands),
  );
  app.use(
    "/api/applications/:applicationId/social-exports",
    createSocialExportPackagesRouter(socialExportStore, socialExportCommands),
  );
  app.use(
    "/api/applications/:applicationId/content-drafts",
    createContentDraftsRouter(
      payloadDraftService,
      payloadPublicationService,
      externalActionProposals,
    ),
  );
  app.use(
    "/api/applications/:applicationId/creative-variants",
    createCreativeVariantsRouter(creativeVariantStore, recordAudit),
  );
  app.use(
    "/api/applications/:applicationId/store-listings",
    createStoreListingsRouter(storeListingStore, recordAudit),
  );
  app.use(
    "/api/applications/:applicationId/release-artifacts",
    createReleaseArtifactsRouter(releaseArtifactStore, recordAudit),
  );
  app.use(
    "/api/applications/:applicationId/delivery-gate-evaluations",
    createDeliveryGatesRouter(lifecycleOpsCommands),
  );
  app.use(
    "/api/applications/:applicationId/release-trains",
    createReleaseTrainsRouter(releaseTrainCommands),
  );
  app.use(
    "/api/applications/:applicationId/external-actions",
    createExternalActionsRouter(
      externalActionStore,
      approvalCommands,
      new PayloadActionReadService(
        new PostgresExternalActionStore(options.database.sql),
        new PostgresPayloadPublicationRepository(options.database.sql),
      ),
    ),
  );
  app.use(
    "/api/applications/:applicationId/social-publications",
    createSocialPublisherRouter(externalActionStore, externalActionProposals),
  );
  if (options.runControl) {
    app.use(
      "/api/applications/:applicationId/runs",
      createRunsRouter(options.database, options.runControl, recordAudit),
    );
  }
  if (options.audit?.search) {
    app.use("/api/audit-events", createAuditEventsRouter(options.audit));
  }

  // Express identifies error middleware by its four-argument arity.
  const errorHandler: ErrorRequestHandler = (
    error,
    request,
    response,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _next,
  ) => {
    const normalized = normalizeError(error);
    const known = classifyHttpError(error);
    if (known) {
      logger.warn(
        { err: normalized, eventType: known.eventType },
        known.logMessage,
      );
      response.status(known.status).json(known.body);
      return;
    }
    logger.error(
      {
        err: normalized,
        eventType: "http.request.unhandled_error",
        method: request.method,
        path: templatedPath(request),
      },
      "Unhandled HTTP request error",
    );
    response.status(500).json({ error: "internal_error" });
  };
  app.use(errorHandler);
  return app;
}

function primaryMetricKey(primary: unknown): string | null {
  if (typeof primary === "string") return primary;
  if (!primary || typeof primary !== "object" || Array.isArray(primary)) {
    return null;
  }
  if (!("metricKey" in primary)) return null;
  return typeof primary.metricKey === "string" ? primary.metricKey : null;
}
