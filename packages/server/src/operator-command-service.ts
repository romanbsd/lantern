import type { PlayListingMetricsService } from "./play-listing-metrics-service.js";
import {
  PayloadOperatorCommandSchema,
  type PayloadOperatorCommand,
  type GrowthStageApprovalInput,
} from "@lantern/contracts";
import type {
  CapabilityAutonomyService,
  CapabilityReliabilityService,
  ExternalActionAutonomyService,
} from "@lantern/agent-runtime";
import type { AuditRecorder } from "@lantern/observability";
import type { CollectionQueueService } from "./collection-queue-service.js";
import type { ExternalActionProposalService } from "./external-action-proposal-service.js";
import { LifecycleDeliveryNotReadyError } from "./external-action-proposal-service.js";
import type { EveFleetService } from "./eve-fleet-service.js";
import type { ApplicationCommandService } from "./application-command-service.js";
import type { ApprovalCommandService } from "./approval-command-service.js";
import type { CampaignCommandService } from "./campaign-command-service.js";
import type { GooglePlayReleaseLifecycleCommandService } from "./google-play-release-lifecycle-command-service.js";
import type { IntegrationConnectionCommandService } from "./integration-connection-command-service.js";
import type { LifecycleOpsCommandService } from "./lifecycle-ops-command-service.js";
import type { LifecycleRecordCommandService } from "./lifecycle-record-command-service.js";
import type { OpportunityPlanningCommandService } from "./opportunity-planning-command-service.js";
import type { ProductFeedbackCommandService } from "./product-feedback-command-service.js";
import type { ProductGoalCommitmentService } from "./product-goal-commitment-service.js";
import type { ProductRoadmapDecisionService } from "./product-roadmap-decision-service.js";
import type { PosthogContractScheduleService } from "./posthog-contract-schedules.js";
import type { ReleaseTrainCommandService } from "./release-train-command-service.js";
import type { CodingSandboxJobService } from "./coding-sandbox-job-service.js";
import type { RepositoryBindingCommandService } from "./repository-binding-command-service.js";
import type { ScheduleCommandService } from "./schedule-command-service.js";
import type { OneOffResearchRunService } from "./one-off-research-run-service.js";
import type { SocialExportCommandService } from "./social-export-command-service.js";
import type { ExperimentDecisionService } from "@lantern/agent-runtime";
import type { SupportHumanAssistCommandService } from "./support-human-assist-command-service.js";
import type { SupportProductSignalService } from "./support-product-signal-service.js";
import type { GrowthBookExperimentProposalService } from "./growthbook-experiment-proposal-service.js";
import type { PaidMediaReconciliationService } from "./paid-media-reconciliation-service.js";
import type { PaidMediaDraftService } from "./paid-media-draft-service.js";
import type { MemoryProjectionCommands } from "./operator-command-types.js";
import type { BilledToolRecoveryService } from "./billed-tool-recovery-service.js";
import type { AppTweakCreditService } from "./apptweak-credit-service.js";
import type { MastodonRecoveryReadService } from "./mastodon-recovery-read-service.js";
import type { MastodonRecoveryAttributionService } from "./mastodon-recovery-attribution-service.js";
import type { MastodonRecoveryAcceptanceService } from "./mastodon-recovery-acceptance-service.js";
import type { MastodonDispatchGapService } from "./mastodon-dispatch-gap-service.js";
import type { GitHubIssueProposalService } from "./github-issue-proposal-service.js";
import type { OperationalAlertTriageService } from "./operational-alert-triage-service.js";
import type { MarketScoutingCommandService } from "./market-scouting-command-service.js";

export type { ExternalActionCommandStore } from "./operator-command-types.js";

export { LifecycleDeliveryNotReadyError };

export type OperatorCommandServices = {
  marketScouting?: Pick<
    MarketScoutingCommandService,
    "preview" | "activate" | "pause" | "status"
  >;
  playListingMetrics?: PlayListingMetricsService;
  growthStages?: {
    approve(
      applicationId: string,
      input: GrowthStageApprovalInput,
      actor: { kind: "human"; id: string },
    ): Promise<unknown>;
  };
  appTweakCredits?: AppTweakCreditService;
  operationalAlerts?: OperationalAlertTriageService;
  mastodonDispatchGaps?: MastodonDispatchGapService;
  mastodonRecoveryAcceptances?: MastodonRecoveryAcceptanceService;
  mastodonRecoveryAttributions?: MastodonRecoveryAttributionService;
  mastodonRecoveryReads?: MastodonRecoveryReadService;
  externalActionAutonomy?: Pick<ExternalActionAutonomyService, "preview">;
  billedToolRecovery?: BilledToolRecoveryService;
  capabilityAutonomy?: Pick<
    CapabilityAutonomyService,
    | "createDraft"
    | "activate"
    | "retire"
    | "setKill"
    | "preview"
    | "simulateDraft"
  >;
  applications: ApplicationCommandService;
  approvals: ApprovalCommandService;
  campaigns: CampaignCommandService;
  googlePlayReleaseLifecycle: GooglePlayReleaseLifecycleCommandService;
  integrationConnections: IntegrationConnectionCommandService;
  lifecycleOps: LifecycleOpsCommandService;
  lifecycleRecords?: LifecycleRecordCommandService;
  opportunityPlanning: OpportunityPlanningCommandService;
  productFeedback: ProductFeedbackCommandService;
  releaseTrains: ReleaseTrainCommandService;
  schedules: ScheduleCommandService;
  researchRuns?: OneOffResearchRunService;
  socialExports: SocialExportCommandService;
  audit: AuditRecorder;
  collectionQueues?: CollectionQueueService;
  externalActionProposals?: ExternalActionProposalService;
  githubIssueProposals?: Pick<GitHubIssueProposalService, "propose">;
  memoryProjections?: MemoryProjectionCommands;
  eveFleet?: EveFleetService;
  productRoadmap?: Pick<ProductRoadmapDecisionService, "createItem" | "decide">;
  productGoalCommitments?: Pick<
    ProductGoalCommitmentService,
    "createCommitment" | "createLink"
  >;
  posthogContractSchedules?: Pick<
    PosthogContractScheduleService,
    "preview" | "apply"
  >;
  experimentDecisions?: Pick<
    ExperimentDecisionService,
    "bind" | "decide" | "materialize"
  >;
  supportHumanAssist?: SupportHumanAssistCommandService;
  repositoryBindings?: RepositoryBindingCommandService;
  codingSandboxJobs?: CodingSandboxJobService;
  capabilityReliability?: Pick<
    CapabilityReliabilityService,
    "createConfig" | "recompute" | "recordDecision"
  >;
  supportProductSignals?: SupportProductSignalService;
  growthBookExperiments?: GrowthBookExperimentProposalService;
  paidMedia?: Pick<
    PaidMediaReconciliationService,
    "createBinding" | "queueCollection"
  >;
  paidMediaDrafts?: Pick<
    PaidMediaDraftService,
    | "preview"
    | "providerPreview"
    | "providerPreviewHistory"
    | "create"
    | "append"
    | "withdraw"
  >;
};

type CommandOf<T extends PayloadOperatorCommand["type"]> = Extract<
  PayloadOperatorCommand,
  { type: T }
>;

type OperatorCommandHandlerMap = {
  [K in PayloadOperatorCommand["type"]]: (
    command: CommandOf<K>,
    actorId: string,
  ) => Promise<unknown>;
};

function requireService<T>(value: T | undefined, message: string): T {
  if (!value) throw new Error(message);
  return value;
}

function buildOperatorCommandHandlers(
  services: OperatorCommandServices,
): OperatorCommandHandlerMap {
  const playListingMetrics = () =>
    requireService(
      services.playListingMetrics,
      "Play listing CSV operations are unavailable",
    );
  const billedToolRecovery = () =>
    requireService(
      services.billedToolRecovery,
      "Billed-tool recovery is unavailable",
    );
  const operationalAlerts = () =>
    requireService(
      services.operationalAlerts,
      "Operational alert triage is unavailable",
    );
  const collectionQueues = () =>
    requireService(
      services.collectionQueues,
      "Collection queue service is unavailable",
    );
  const paidMedia = () =>
    requireService(services.paidMedia, "Paid-media operations are unavailable");
  const paidMediaDrafts = () =>
    requireService(
      services.paidMediaDrafts,
      "Paid-media drafts are unavailable",
    );
  const proposals = () =>
    requireService(
      services.externalActionProposals,
      "External action proposal service is unavailable",
    );
  const fleet = () =>
    requireService(
      services.eveFleet,
      "Eve fleet operations are not configured on this server",
    );
  const memory = () =>
    requireService(
      services.memoryProjections,
      "Memory projection operations are unavailable",
    );
  const roadmap = () =>
    requireService(services.productRoadmap, "Product roadmap is unavailable");
  const goals = () =>
    requireService(
      services.productGoalCommitments,
      "Product goal commitments are unavailable",
    );
  const posthog = () =>
    requireService(
      services.posthogContractSchedules,
      "PostHog contract scheduling is unavailable",
    );
  const experimentDecisions = () =>
    requireService(
      services.experimentDecisions,
      "Experiment decision service is unavailable",
    );
  const supportHumanAssist = () =>
    requireService(
      services.supportHumanAssist,
      "Support human-assist actions are unavailable",
    );

  const repositoryBindings = () =>
    requireService(
      services.repositoryBindings,
      "Repository binding service is unavailable",
    );
  const codingSandboxJobs = () =>
    requireService(
      services.codingSandboxJobs,
      "Coding sandbox job service is unavailable",
    );

  const reliability = () =>
    requireService(
      services.capabilityReliability,
      "Capability reliability service is unavailable",
    );
  const supportProductSignals = () =>
    requireService(
      services.supportProductSignals,
      "Support product signal service is unavailable",
    );

  const memoryCommand = async (
    operation: "status" | "retry" | "rebuild",
    applicationId: string,
    actorId: string,
  ): Promise<unknown> => {
    const result = await memory()[operation](applicationId);
    await services.audit({
      eventType: `memory.projection.${operation}`,
      message: `Memory projection ${operation} completed`,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { result },
    });
    return result;
  };

  return {
    "operational_alert.triage.read": (command) =>
      operationalAlerts().read(command.applicationId),
    "operational_alert.recovery.resolve": (command, actorId) =>
      operationalAlerts().resolve(
        command.applicationId,
        command.input,
        actorId,
      ),
    "research.run_once": (command, actorId) =>
      requireService(
        services.researchRuns,
        "One-off researcher runs are unavailable",
      ).queue(command.applicationId, command.input, command.requestId, actorId),
    "market_scouting.preview": (command) =>
      requireService(
        services.marketScouting,
        "Market scouting is unavailable",
      ).preview(command.applicationId, command.input),
    "market_scouting.status": (command) =>
      requireService(
        services.marketScouting,
        "Market scouting is unavailable",
      ).status(command.applicationId),
    "market_scouting.activate": (command, actorId) =>
      requireService(
        services.marketScouting,
        "Market scouting is unavailable",
      ).activate(command.applicationId, command.input, actorId),
    "market_scouting.pause": (command, actorId) =>
      requireService(
        services.marketScouting,
        "Market scouting is unavailable",
      ).pause(command.applicationId, command.input, actorId),
    "paid_media.draft.preview": (command) =>
      paidMediaDrafts().preview(command.applicationId, command.input),
    "paid_media.draft.provider_preview": (command, actorId) =>
      paidMediaDrafts().providerPreview(
        command.applicationId,
        command.draftId,
        command.input.expectedRevisionId,
        actorId,
      ),
    "paid_media.draft.provider_preview_history": (command) =>
      paidMediaDrafts().providerPreviewHistory(
        command.applicationId,
        command.draftId,
      ),
    "paid_media.draft.create": (command, actorId) =>
      paidMediaDrafts().create(command.applicationId, command.input, actorId),
    "paid_media.draft.revise": (command, actorId) =>
      paidMediaDrafts().append(
        command.applicationId,
        command.draftId,
        command.input,
        actorId,
      ),
    "paid_media.draft.withdraw": (command, actorId) =>
      paidMediaDrafts().withdraw(
        command.applicationId,
        command.draftId,
        command.input,
        actorId,
      ),
    "paid_media.binding.create": (command, actorId) =>
      paidMedia().createBinding(command.applicationId, command.input, actorId),
    "paid_media.collection.queue": (command, actorId) =>
      paidMedia().queueCollection(
        command.applicationId,
        command.input,
        actorId,
      ),
    "posthog_contract_schedules.preview": (command) =>
      posthog().preview(command.applicationId, command.input),
    "posthog_contract_schedules.apply": (command, actorId) =>
      posthog().apply(command.applicationId, command.input, actorId),
    "application.create": (command, actorId) =>
      services.applications.createApplication(command.input, actorId),
    "apptweak.credits.reconcile": (command, actorId) =>
      requireService(
        services.appTweakCredits,
        "AppTweak credit reconciliation is not configured",
      ).reconcile(command.applicationId, command.input, actorId),
    "application.budget_limit.update": (command, actorId) =>
      services.applications.updateBudgetLimit(
        command.applicationId,
        command.input,
        actorId,
      ),
    "application.configuration.update": (command, actorId) =>
      services.applications.updateConfiguration(
        command.applicationId,
        command.input.configuration,
        actorId,
      ),
    "application.controls.update": (command, actorId) =>
      services.applications.updateControls(
        command.applicationId,
        command.input,
        actorId,
      ),
    "application.lifecycle.transition": (command, actorId) =>
      services.applications.transitionApplicationLifecycle(
        command.applicationId,
        command.input.action,
        actorId,
      ),
    "approval.resolve": (command, actorId) =>
      services.approvals.resolveAssetApproval(
        command.applicationId,
        command.approvalId,
        command.input,
        actorId,
      ),
    "external_action.resolve": (command, actorId) =>
      services.approvals.resolveExternalAction(
        command.applicationId,
        command.actionId,
        command.input,
        actorId,
      ),
    "memory.projection.status": (command, actorId) =>
      memoryCommand("status", command.applicationId, actorId),
    "memory.projection.retry": (command, actorId) =>
      memoryCommand("retry", command.applicationId, actorId),
    "memory.projection.rebuild": (command, actorId) =>
      memoryCommand("rebuild", command.applicationId, actorId),
    "integration_connection.create": (command, actorId) =>
      services.integrationConnections.createIntegrationConnection(
        command.applicationId,
        command.input,
        actorId,
      ),
    "integration_connection.update": (command, actorId) =>
      services.integrationConnections.updateIntegrationConnection(
        command.applicationId,
        command.connectionId,
        command.input,
        actorId,
      ),
    "integration_connection.enabled": (command, actorId) =>
      services.integrationConnections.setIntegrationConnectionEnabled(
        command.applicationId,
        command.connectionId,
        command.input.enabled,
        actorId,
      ),
    "integration_connection.check": (command, actorId) =>
      services.integrationConnections.checkIntegrationConnection(
        command.applicationId,
        command.input.connectionId,
        actorId,
      ),
    "ga4_collection.queue": (command, actorId) =>
      collectionQueues().queueGa4Collection(
        command.applicationId,
        command.input,
        actorId,
        command.requestId,
      ),
    "search_console_collection.queue": (command, actorId) =>
      collectionQueues().queueSearchConsoleCollection(
        command.applicationId,
        command.input,
        actorId,
        command.requestId,
      ),
    "play_listing_csv.preview": (command) =>
      playListingMetrics().preview(command.applicationId, command.input),
    "play_listing_csv.import": (command, actorId) =>
      playListingMetrics().import(
        command.applicationId,
        command.input,
        actorId,
      ),
    "store_report_collection.queue": (command, actorId) =>
      collectionQueues().queueStoreReportCollection(
        command.applicationId,
        command.input,
        actorId,
      ),
    "google_play_listing_collection.queue": (command, actorId) =>
      collectionQueues().queueGooglePlayListingCollection(
        command.applicationId,
        command.input,
        actorId,
        command.requestId,
      ),
    "apple_store_listing_collection.queue": (command, actorId) =>
      collectionQueues().queueAppleStoreListingCollection(
        command.applicationId,
        command.input,
        actorId,
        command.requestId,
      ),
    "support_product_signal.extraction.queue": (
      command: Extract<
        PayloadOperatorCommand,
        { type: "support_product_signal.extraction.queue" }
      >,
      actorId: string,
    ) =>
      collectionQueues().queueSupportProductSignalExtraction(
        command.applicationId,
        command.input,
        actorId,
        command.requestId,
      ),
    "customer_voice_collection.queue": (command, actorId) =>
      collectionQueues().queueCustomerVoiceCollection(
        command.applicationId,
        command.input,
        actorId,
      ),
    "customer_voice.privacy_request": (command, actorId) =>
      services.productFeedback.applyCustomerVoicePrivacyRequest(
        command.applicationId,
        command.input,
        actorId,
      ),
    "product_feedback.submit": (command, actorId) =>
      services.productFeedback.submitProductFeedback(
        command.applicationId,
        command.input,
        actorId,
      ),
    "product_feedback.triage": (command, actorId) =>
      services.productFeedback.triageProductFeedback(
        command.applicationId,
        command.feedbackId,
        command.input,
        actorId,
      ),
    "market_claim.queue": (command, actorId) =>
      collectionQueues().queueMarketClaim(
        command.applicationId,
        command.input,
        actorId,
      ),
    "apptweak_keyword_metrics_collection.queue": (command, actorId) =>
      collectionQueues().queueAppTweakKeywordMetricsCollection(
        command.applicationId,
        command.input,
        actorId,
      ),
    "app_market_collection.queue": (command, actorId) =>
      collectionQueues().queueAppMarketCollection(
        command.applicationId,
        command.input,
        actorId,
      ),
    "aso_connect_inspection.queue": (command, actorId) =>
      collectionQueues().queueAsoConnectInspection(
        command.applicationId,
        command.input,
        actorId,
      ),
    "aso_connect_publication.propose": (command, actorId) =>
      proposals().proposeAsoConnectPublication(
        command.applicationId,
        command.input,
        actorId,
      ),
    "google_play_publication.propose": (command, actorId) =>
      proposals().proposeGooglePlayPublication(
        command.applicationId,
        command.input,
        actorId,
      ),
    "github_issue_create.propose": (command, actorId) =>
      requireService(
        services.githubIssueProposals,
        "GitHub issue proposal service is unavailable",
      ).propose(command.applicationId, command.input, actorId),
    "social_publication.propose": (command, actorId) =>
      proposals().proposeSocialPublication(
        command.applicationId,
        command.input,
        actorId,
      ),
    "support.human_assist.propose": (command, actorId) =>
      supportHumanAssist().propose(
        command.applicationId,
        command.input,
        actorId,
      ),
    "google_play_release_submission.propose": (command, actorId) =>
      proposals().proposeGooglePlayReleaseSubmission(
        command.applicationId,
        command.input,
        actorId,
      ),
    "google_play_open_testing.propose": (command, actorId) =>
      proposals().proposeGooglePlayOpenTesting(
        command.applicationId,
        command.input,
        actorId,
      ),
    "google_play_release_lifecycle.observe": (command, actorId) =>
      services.googlePlayReleaseLifecycle.observeGooglePlayReleaseLifecycle(
        command.applicationId,
        command.input,
        actorId,
      ),
    "app_market_scan_plan.install": (command, actorId) =>
      services.schedules.installAppMarketScanPlan(
        command.applicationId,
        command.input,
        actorId,
      ),
    "schedule.create": (command, actorId) =>
      services.schedules.createSchedule(
        command.applicationId,
        command.input,
        actorId,
      ),
    "growth_mission.start": (command, actorId) =>
      services.schedules.installGrowthMission(
        command.applicationId,
        command.input.requestId,
        actorId,
      ),
    "growth_stage.approve": (command, actorId) =>
      requireService(
        services.growthStages,
        "Growth stage approval is not configured",
      ).approve(command.applicationId, command.input, {
        kind: "human",
        id: actorId,
      }),
    "opportunity_review_cadence.install": (command, actorId) =>
      services.schedules.installOpportunityReviewCadence(
        command.applicationId,
        command.input.requestId,
        actorId,
      ),
    "schedule.update": (command, actorId) =>
      services.schedules.updateSchedule(
        command.applicationId,
        command.scheduleId,
        command.input,
        command.expectedVersion,
        actorId,
      ),
    "schedule.run_now": (command, actorId) =>
      services.schedules.runScheduleNow(
        command.applicationId,
        command.scheduleId,
        command.input,
        actorId,
      ),
    "opportunity_ranking.policy.configure": (command, actorId) =>
      services.opportunityPlanning.configureOpportunityRankingPolicy(
        command.applicationId,
        command.input,
        actorId,
      ),
    "opportunity.evaluate": (command, actorId) =>
      services.opportunityPlanning.evaluateOpportunity(
        command.applicationId,
        command.opportunityId,
        command.input,
        actorId,
      ),
    "opportunity.disposition.record": (command, actorId) =>
      services.opportunityPlanning.recordOpportunityDisposition(
        command.applicationId,
        command.opportunityId,
        command.input,
        actorId,
      ),
    "experiment.listing_intent_plan.prepare": (command, actorId) =>
      requireService(
        services.lifecycleRecords,
        "Lifecycle recording is not configured",
      ).prepareListingIntentPlan(
        command.applicationId,
        command.experimentId,
        command.input,
        actorId,
      ),
    "experiment.listing_intent_plan.bind": (command, actorId) =>
      requireService(
        services.lifecycleRecords,
        "Lifecycle recording is not configured",
      ).bindListingIntentPlan(
        command.applicationId,
        command.experimentId,
        command.input,
        actorId,
      ),
    "experiment.store_conversion_plan.bind": (command, actorId) =>
      requireService(
        services.lifecycleRecords,
        "Lifecycle recording is not configured",
      ).bindStoreConversionPlan(
        command.applicationId,
        command.experimentId,
        command.input,
        actorId,
      ),
    "experiment.measurement.bind": (command, actorId) =>
      experimentDecisions().bind(
        command.applicationId,
        command.experimentId,
        command.input,
        actorId,
      ),
    "experiment.decision.record": (command, actorId) =>
      experimentDecisions().decide(
        command.applicationId,
        command.experimentId,
        command.input,
        actorId,
      ),
    "experiment.decision.materialize": (command, actorId) =>
      experimentDecisions().materialize(
        command.applicationId,
        command.experimentId,
        command.decisionId,
        command.input,
        actorId,
      ),
    "capability_reliability.config.create": (command, actorId) =>
      reliability().createConfig(command.applicationId, command.input, {
        kind: "human",
        id: actorId,
      }),
    "billed_tool.recovery.preview": (command, actorId) =>
      billedToolRecovery().preview(
        command.applicationId,
        command.input,
        actorId,
      ),
    "social_publication.recovery.read": (command, actorId) =>
      requireService(
        services.mastodonRecoveryReads,
        "Mastodon recovery reads are unavailable",
      ).queue(command.applicationId, command.input, actorId),
    "social_publication.recovery.accept": (command, actorId) =>
      requireService(
        services.mastodonRecoveryAcceptances,
        "Mastodon recovery acceptance is unavailable",
      ).accept(command.applicationId, command.input, actorId),
    "social_publication.recovery.quarantine_gap": (command, actorId) =>
      requireService(
        services.mastodonDispatchGaps,
        "Mastodon dispatch-gap quarantine is unavailable",
      ).quarantine(command.applicationId, command.input, actorId),
    "social_publication.recovery.attribute": (command, actorId) =>
      requireService(
        services.mastodonRecoveryAttributions,
        "Mastodon recovery attribution is unavailable",
      ).record(command.applicationId, command.input, actorId),
    "billed_tool.recovery.release": (command, actorId) =>
      billedToolRecovery().release(
        command.applicationId,
        command.input,
        actorId,
      ),
    "capability_autonomy.preview": (command) =>
      requireService(
        services.capabilityAutonomy,
        "Capability autonomy is unavailable",
      ).preview(command.applicationId, command.input),
    "capability_autonomy.draft.simulate": (command, actorId) =>
      requireService(
        services.capabilityAutonomy,
        "Capability autonomy is unavailable",
      ).simulateDraft(
        command.applicationId,
        command.revisionId,
        command.input,
        { kind: "human", id: actorId },
      ),
    "capability_autonomy.draft.create": (command, actorId) =>
      requireService(
        services.capabilityAutonomy,
        "Capability autonomy is unavailable",
      ).createDraft(command.applicationId, command.input, {
        kind: "human",
        id: actorId,
      }),
    "capability_autonomy.revision.activate": (command, actorId) =>
      requireService(
        services.capabilityAutonomy,
        "Capability autonomy is unavailable",
      ).activate(command.applicationId, command.revisionId, command.input, {
        kind: "human",
        id: actorId,
      }),
    "capability_autonomy.revision.retire": (command, actorId) =>
      requireService(
        services.capabilityAutonomy,
        "Capability autonomy is unavailable",
      ).retire(command.applicationId, command.revisionId, command.input, {
        kind: "human",
        id: actorId,
      }),
    "capability_autonomy.kill.set": (command, actorId) =>
      requireService(
        services.capabilityAutonomy,
        "Capability autonomy is unavailable",
      ).setKill(command.applicationId, command.capability, command.input, {
        kind: "human",
        id: actorId,
      }),
    "capability_autonomy.external_action.preview": (command, actorId) =>
      requireService(
        services.externalActionAutonomy,
        "External-action autonomy previews are unavailable",
      ).preview(command.applicationId, command.actionId, command.input, {
        kind: "human",
        id: actorId,
      }),
    "capability_reliability.recompute": (command, actorId) =>
      reliability().recompute(command.applicationId, command.input, {
        kind: "human",
        id: actorId,
      }),
    "capability_reliability.decision.record": (command, actorId) =>
      reliability().recordDecision(command.applicationId, command.input, {
        kind: "human",
        id: actorId,
      }),
    "repository_ci.binding.create": (command, actorId) =>
      repositoryBindings().createBinding(
        command.applicationId,
        command.input,
        actorId,
      ),
    "repository_ci.binding.update": (command, actorId) =>
      repositoryBindings().updateBinding(
        command.applicationId,
        command.bindingId,
        command.input,
        actorId,
      ),
    "repository_ci.binding.enabled": (command, actorId) =>
      repositoryBindings().setBindingEnabled(
        command.applicationId,
        command.bindingId,
        command.input,
        actorId,
      ),
    "repository_ci.collection.queue": (command, actorId) =>
      collectionQueues().queueRepositoryCiCollection(
        command.applicationId,
        command.bindingId,
        command.input,
        actorId,
      ),
    "coding_sandbox.policy.create": (command, actorId) =>
      codingSandboxJobs().createPolicy(
        command.applicationId,
        command.input,
        actorId,
      ),
    "coding_sandbox.job.create": (command, actorId) =>
      codingSandboxJobs().createJob(
        command.applicationId,
        command.input,
        actorId,
      ),
    "coding_sandbox.job.cancel": (command, actorId) =>
      codingSandboxJobs().cancelJob(
        command.applicationId,
        command.jobId,
        command.input,
        actorId,
      ),
    "agent.update": (command, actorId) =>
      fleet().update(command.key, command.input, actorId),
    "agent.enable": (command, actorId) =>
      fleet().setEnabled(command.key, true, actorId),
    "agent.disable": (command, actorId) =>
      fleet().setEnabled(command.key, false, actorId),
    "agent.runtime.start": (command, actorId) =>
      fleet().runtimeAction(command.key, "start", actorId),
    "agent.runtime.stop": (command, actorId) =>
      fleet().runtimeAction(command.key, "stop", actorId),
    "agent.runtime.restart": (command, actorId) =>
      fleet().runtimeAction(command.key, "restart", actorId),
    "agent.reconcile": (_command, actorId) => fleet().reconcile(actorId),
    "product_roadmap_item.create": (command, actorId) =>
      roadmap().createItem(command.applicationId, command.input, actorId),
    "product_roadmap_decision.decide": (command, actorId) =>
      roadmap().decide(
        command.applicationId,
        command.roadmapItemId,
        command.input,
        actorId,
      ),
    "product_goal_commitment.create": (command, actorId) =>
      goals().createCommitment(command.applicationId, command.input, actorId),
    "product_roadmap_item_goal_commitment_link.create": (command, actorId) =>
      goals().createLink(
        command.applicationId,
        command.roadmapItemId,
        command.input,
        actorId,
      ),
    "support_product_signal.propose": (command, actorId) =>
      supportProductSignals().proposeSignal(
        command.applicationId,
        command.input,
        actorId,
      ),
    "support_product_signal.extract_label": (command, actorId) =>
      supportProductSignals().extractLabel(
        command.applicationId,
        command.input,
        actorId,
      ),
    "support_product_signal.disposition": (command, actorId) =>
      supportProductSignals().dispositionSignal(
        command.applicationId,
        command.signalId,
        command.input,
        actorId,
      ),
    "support_product_signal.supersede": (command, actorId) =>
      supportProductSignals().supersedeSignal(
        command.applicationId,
        command.signalId,
        command.input,
        actorId,
      ),
    "support_product_cluster.propose": (command, actorId) =>
      supportProductSignals().proposeCluster(
        command.applicationId,
        command.input,
        actorId,
      ),
    "support_product_cluster.disposition": (command, actorId) =>
      supportProductSignals().dispositionCluster(
        command.applicationId,
        command.clusterId,
        command.input,
        actorId,
      ),
    "support_product_cluster.materialize_feedback": (command, actorId) =>
      supportProductSignals().materializeCluster(
        command.applicationId,
        command.clusterId,
        command.input,
        actorId,
      ),
    "growthbook_experiment.propose": (command, actorId) =>
      requireService(
        services.growthBookExperiments,
        "GrowthBook experiment proposals are not configured",
      ).propose(command.applicationId, command.input, actorId),
    "lifecycle.opportunity.record": (command, actorId) =>
      requireService(
        services.lifecycleRecords,
        "Lifecycle recording is not configured",
      ).recordOpportunity(command.applicationId, command.input, actorId),
    "lifecycle.hypothesis.record": (command, actorId) =>
      requireService(
        services.lifecycleRecords,
        "Lifecycle recording is not configured",
      ).recordHypothesis(command.applicationId, command.input, actorId),
  };
}

/**
 * Payload command dispatcher. HTTP routes call domain services directly;
 * this class only parses PayloadOperatorCommand and dispatches.
 */
export class OperatorCommandService {
  private readonly handlers: OperatorCommandHandlerMap;

  constructor(services: OperatorCommandServices) {
    this.handlers = buildOperatorCommandHandlers(services);
  }

  async execute(
    rawCommand: PayloadOperatorCommand,
    actorId: string,
  ): Promise<unknown> {
    const command = PayloadOperatorCommandSchema.parse(rawCommand);
    const handler = this.handlers[command.type] as (
      command: PayloadOperatorCommand,
      actorId: string,
    ) => Promise<unknown>;
    return handler(command, actorId);
  }
}
