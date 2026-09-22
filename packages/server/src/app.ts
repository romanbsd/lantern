import express, {
  type ErrorRequestHandler,
  type Express,
  type RequestHandler,
} from "express";
import {
  BilledToolCallService,
  type BilledToolPolicy,
  UnifapiSerpEvidenceProjector,
} from "@lantern/agent-runtime";
import {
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
  PostgresBudgetStore,
  PostgresApplicationStore,
  PostgresAssetApprovalStore,
  PostgresAssetReviewStore,
  PostgresExternalActionStore,
  PostgresExperimentDecisionStore,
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
  PostgresMemoryRecallQualityStore,
  type AttributionConfidenceStore,
  type LearningPromotionStore,
  type MemoryRecallQualityStore,
  type SocialPublisherReservationStore,
  PostgresEveRunBindingStore,
  PostgresEvidenceStore,
  PostgresRunStore,
  PostgresSocialListeningStore,
  PostgresRepositoryCiEvidenceStore,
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
} from "@lantern/db";
import {
  PayloadDraftService,
  PayloadPublicationService,
  PostgresPayloadDraftRepository,
  PostgresPayloadPublicationRepository,
  PostgresCreativeVariantStore,
  type CreativeVariantStore,
} from "@lantern/publishing";
import { resolveSecret } from "@lantern/config";
import {
  defaultEveFleetReconcilePaths,
  RunWispUnixClient,
  type EveFleetReconcilePaths,
} from "@lantern/runwisp";
import type { AuthSession, LanternAuth } from "./auth.js";
import { createAuthHandler, resolveSession } from "./auth.js";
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
import { OperatorCommandService } from "./operator-command-service.js";
import type { ExternalActionCommandStore } from "./operator-command-service.js";
import type { MemoryProjectionCommands } from "./operator-command-service.js";
import type { CustomerVoicePrivacyCommands } from "./operator-command-service.js";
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
} from "./experiment-decision-service.js";
import { createIntegrationConnectionsRouter } from "./routes/integration-connections.js";
import { createSocialListeningRouter } from "./routes/social-listening.js";
import { createRepositoryCiEvidenceRouter } from "./routes/repository-ci-evidence.js";
import { createPosthogContractCoverageRouter } from "./routes/posthog-contract-coverage.js";
import { PosthogContractCoverageService } from "./posthog-contract-coverage-service.js";
import { createChatwootWebhookRouter } from "./routes/chatwoot-webhooks.js";
import { createSupportInvestigationRouter } from "./routes/support-investigation.js";
import { createOpenSoulTasksRouter } from "./routes/opensoul-tasks.js";
import { OpenSoulTaskService } from "./opensoul-task-service.js";
import { createSchedulesRouter } from "./routes/schedules.js";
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
import { AttributionConfidenceService } from "./attribution-confidence-service.js";
import { createLearningPromotionsRouter } from "./routes/learning-promotions.js";
import { LearningPromotionService } from "./learning-promotion-service.js";
import { MemoryRecallQualityService } from "./memory-recall-quality-service.js";
import { createMemoryRouter } from "./routes/memory.js";
import { createBilledToolsRouter } from "./routes/billed-tools.js";
import { createUnifapiRouter } from "./routes/unifapi.js";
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

export function createApp(options: {
  database: DatabaseClient;
  auth?: LanternAuth;
  sessionResolver?: SessionResolver;
  applicationStore?: ApplicationStore;
  assetApprovalStore?: AssetApprovalStore;
  assetReviewStore?: AssetReviewStore;
  externalActionStore?: ExternalActionCommandStore;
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
  budgetStore?: BudgetReservationStore;
  runControl?: RunControl;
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
  const sessionResolver =
    options.sessionResolver ??
    (auth
      ? (request: Parameters<RequestHandler>[0]) =>
          resolveSession(auth, request)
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
    logger.child({ component: "experiment-decisions" }),
    options.experimentDecisionMaxAgeHours ??
      experimentDecisionMaxAgeHoursFromEnv(
        process.env.LANTERN_EXPERIMENT_DECISION_MAX_AGE_HOURS,
      ),
  );
  const productRoadmapDecisions = new ProductRoadmapDecisionService(
    productRoadmapDecisionStore,
    logger.child({ component: "product-roadmap-decisions" }),
  );
  const productGoalCommitments = new ProductGoalCommitmentService(
    productGoalCommitmentStore,
    logger.child({ component: "product-goal-commitments" }),
  );
  const posthogContractSchedules = new PosthogContractScheduleService(
    options.database.sql,
    recordAudit,
    logger.child({ component: "posthog-contract-schedules" }),
  );
  const commands = new OperatorCommandService(
    applicationStore,
    assetApprovalStore,
    externalActionStore,
    recordAudit,
    options.memoryProjectionCommands,
    integrationConnectionStore,
    options.runControl,
    scheduleStore,
    customerVoicePrivacy,
    opportunityPlanningStore,
    assetReviewStore,
    campaignStore,
    payloadDraftService,
    payloadPublicationService,
    eveFleet,
    productFeedbackStore,
    storeListingStore,
    releaseArtifactStore,
    socialExportStore,
    evidence,
    evidence,
    supportEventStore,
    lifecycleDeliveryStore,
    releaseTrainStore,
    evidence,
    socialPublisherReservationStore,
    lifecycleMeasurementStore,
    productRoadmapDecisions,
    productGoalCommitments,
    posthogContractSchedules,
  );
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
    );
  app.use(
    "/internal/unifapi",
    createUnifapiRouter({
      sessions: {
        lookupBinding: (sessionId) => eveBindings.getBySessionId(sessionId),
      },
      projector: unifapiEvidenceProjector,
    }),
  );

  app.get("/api/session", (_request, response) => {
    response.json({ user: operatorFrom(response) });
  });
  app.use(
    "/api/applications",
    createApplicationsRouter(applicationStore, commands),
  );
  app.use(
    "/api/applications/:applicationId/integration-connections",
    createIntegrationConnectionsRouter(
      integrationConnectionStore,
      commands,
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
    createRepositoryCiEvidenceRouter(
      new PostgresRepositoryCiEvidenceStore(options.database.sql),
    ),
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
    createSchedulesRouter(scheduleStore, commands),
  );
  app.use(
    "/api/applications/:applicationId/budget-reservations",
    createBudgetsRouter(budgetStore, recordAudit),
  );
  app.use(
    "/api/applications/:applicationId/approvals",
    createApprovalsRouter(assetApprovalStore, commands),
  );
  app.use(
    "/api/applications/:applicationId/assets",
    createAssetReviewsRouter(commands),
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
    createLifecycleEngagementRouter(commands),
  );
  app.use(
    "/api/applications/:applicationId/lifecycle",
    createLifecycleDeliveryRouter(commands),
  );
  app.use(
    "/api/applications/:applicationId/lifecycle",
    createLifecycleMeasurementRouter(commands),
  );
  app.use(
    "/api/applications/:applicationId/lifecycle",
    createExperimentDecisionsRouter(experimentDecisions),
  );
  app.use(
    "/api/applications/:applicationId/opportunity-planning",
    createOpportunityPlanningRouter(opportunityPlanningStore, commands),
  );
  app.use(
    "/api/applications/:applicationId/campaigns",
    createCampaignsRouter(campaignStore, commands),
  );
  app.use(
    "/api/applications/:applicationId/campaigns/:campaignId/social-exports",
    createCampaignSocialExportsRouter(commands),
  );
  app.use(
    "/api/applications/:applicationId/social-exports",
    createSocialExportPackagesRouter(socialExportStore, commands),
  );
  app.use(
    "/api/applications/:applicationId/content-drafts",
    createContentDraftsRouter(
      payloadDraftService,
      payloadPublicationService,
      commands,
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
    createDeliveryGatesRouter(commands),
  );
  app.use(
    "/api/applications/:applicationId/release-trains",
    createReleaseTrainsRouter(commands),
  );
  app.use(
    "/api/applications/:applicationId/external-actions",
    createExternalActionsRouter(externalActionStore, commands),
  );
  app.use(
    "/api/applications/:applicationId/social-publications",
    createSocialPublisherRouter(externalActionStore, commands),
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
