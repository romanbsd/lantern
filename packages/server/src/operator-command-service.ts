import {
  CompanySchemaId,
  companySchemaDocument,
  parseCompanyDefinition,
  type Evidence,
  type ExternalAction,
  type IntegrationConnection,
  type Run,
} from "@lantern/company-model";
import {
  ApprovalResolutionSchema,
  ApplicationBudgetPatchSchema,
  ApplicationControlsPatchSchema,
  ApplicationIdSchema,
  CampaignIdSchema,
  RunScheduleIdSchema,
  ApplicationLifecycleTransitionRequestSchema,
  CreateApplicationRequestSchema,
  PayloadOperatorCommandSchema,
  UpdateApplicationConfigurationRequestSchema,
  type ApplicationConfiguration,
  type ApplicationControls,
  type ApplicationLifecycleAction,
  type MoneyMicros,
  type OperatorApplication,
  type PayloadOperatorCommand,
  type IntegrationConnectionInput,
  type IntegrationConnectionPatch,
  type IntegrationConnectionEndpointInput,
  type IntegrationConnectionEndpointView,
  type Ga4CollectionInput,
  ga4Provider,
  ga4ReadOnlyScope,
  type SearchConsoleCollectionInput,
  searchConsoleProvider,
  searchConsoleReadOnlyScope,
  SearchConsoleSiteUrlSchema,
  type StoreReportCollectionInput,
  StoreReportCollectionInputSchema,
  type GooglePlayListingCollectionInput,
  GooglePlayListingCollectionInputSchema,
  type AppleStoreListingCollectionInput,
  AppleStoreListingCollectionInputSchema,
  type CustomerVoiceCollectionInput,
  CustomerVoiceCollectionInputSchema,
  type CustomerVoicePrivacyRequest,
  CustomerVoicePrivacyRequestSchema,
  customerVoiceCollectionCapability,
  type MarketClaimInput,
  MarketClaimInputSchema,
  marketClaimCapability,
  type AppTweakKeywordMetricsCollectionInput,
  AppTweakKeywordMetricsCollectionInputSchema,
  appTweakKeywordMetricsCapability,
  appTweakKeywordMetricsReadScope,
  appTweakProvider,
  type AppMarketCollectionInput,
  AppMarketCollectionInputSchema,
  type AppMarketScanPlanInput,
  AppMarketScanPlanInputSchema,
  appMarketAccountIdentity,
  appMarketAdapterRevision,
  appMarketCollectionCapability,
  appMarketProvider,
  appMarketReadScope,
  type AsoConnectInspectionInput,
  AsoConnectInspectionInputSchema,
  type AsoConnectPublicationProposalInput,
  AsoConnectPublicationActionRequestSchema,
  AsoConnectPublicationProposalInputSchema,
  asoConnectAccountIdentity,
  asoConnectAdapterRevision,
  asoConnectCapability,
  asoConnectMetadataReadScope,
  asoConnectMetadataWriteScope,
  asoConnectPublicationCapability,
  asoConnectProvider,
  asoConnectValidationScope,
  customerVoiceFeedProvider,
  customerVoiceFeedReadScope,
  chatwootConversationsReadScope,
  chatwootProvider,
  appleAnalyticsReadScope,
  appleAppMetadataReadScope,
  appleAppStoreConnectProvider,
  appleStoreListingCollectionCapability,
  googlePlayPublisherScope,
  googlePlayListingCollectionCapability,
  googlePlayMcpAdapterRevision,
  googlePlayMcpProvider,
  type GooglePlayPublicationProposalInput,
  GooglePlayPublicationActionRequestSchema,
  GooglePlayPublicationProposalInputSchema,
  googlePlayEditCommitScope,
  googlePlayListingPublicationCapability,
  googlePlayListingWriteScope,
  type SocialPublicationProposalInput,
  SocialPublicationActionRequestSchema,
  SocialPublicationProposalInputSchema,
  mastodonAccountsReadScope,
  mastodonAdapterRevision,
  mastodonPublicationCapability,
  mastodonProvider,
  mastodonStatusesReadScope,
  mastodonStatusesWriteScope,
  type GooglePlayReleaseSubmissionProposalInput,
  GooglePlayReleaseSubmissionActionRequestSchema,
  GooglePlayReleaseSubmissionProposalInputSchema,
  googlePlayBundleUploadScope,
  googlePlayReleaseSubmissionCapability,
  googlePlayTrackWriteScope,
  type GooglePlayOpenTestingProposalInput,
  GooglePlayOpenTestingActionRequestSchema,
  GooglePlayOpenTestingProposalInputSchema,
  googlePlayOpenTestingPromotionCapability,
  GooglePlayReleaseLifecycleObservationRequestSchema,
  GooglePlayReleaseLifecycleCollectionInputSchema,
  type GooglePlayReleaseLifecycleObservationRequest,
  googlePlayReleaseLifecycleCollectionCapability,
  parseGooglePlayAccountIdentity,
  parseAppleAppAccountIdentity,
  googlePlayReportingScope,
  googlePlayCloudStorageProvider,
  googlePlayCloudStorageReadScope,
  storeReportCollectionCapability,
  RunScheduleInputSchema,
  RunSchedulePatchSchema,
  type RunSchedule,
  type RunScheduleInput,
  type RunSchedulePatch,
  type ScheduleRunNowInput,
  OpportunityDispositionRequestSchema,
  OpportunityRankingEvaluationRequestSchema,
  OpportunityRankingPolicyRequestSchema,
  type OpportunityDisposition,
  type OpportunityDispositionRequest,
  type OpportunityRankingEvaluation,
  type OpportunityRankingEvaluationRequest,
  type OpportunityRankingPolicy,
  type OpportunityRankingPolicyRequest,
  AssetReviewRequestSchema,
  type AssetReview,
  type AssetReviewRequest,
  CreateCampaignRequestSchema,
  CampaignStatusRequestSchema,
  CampaignDeliverableLinkRequestSchema,
  CampaignCalendarRequestSchema,
  CreateApplicationCampaignTemplateRequestSchema,
  CreatePublicCampaignTemplateRequestSchema,
  InstantiateCampaignTemplateRequestSchema,
  type ApplicationCampaignTemplate,
  type Campaign,
  type CampaignCalendarRequest,
  type CreateCampaignRequest,
  type CreateApplicationCampaignTemplateRequest,
  type CreatePublicCampaignTemplateRequest,
  type CampaignStatusRequest,
  type CampaignDeliverableLinkRequest,
  type InstantiateCampaignTemplateRequest,
  type PublicCampaignTemplate,
  PayloadDraftMutationInputSchema,
  type PayloadDraftMutationInput,
  PayloadPublicationMutationInputSchema,
  type PayloadPublicationMutationInput,
  ProductFeedbackSubmissionInputSchema,
  ProductFeedbackTriageInputSchema,
  type ProductFeedbackSubmissionInput,
  type ProductFeedbackTriageInput,
  SocialExportPackageRequestSchema,
  SocialManualPublicationRequestSchema,
  type SocialExportPackage,
  type SocialExportPackageRevision,
  type SocialManualPublication,
  LifecycleAudienceDryRunRequestSchema,
  LifecycleAudienceDryRunEvidenceContentSchema,
  type LifecycleAudienceDryRunRequest,
  type LifecycleAudienceDryRunResult,
  type LifecycleDryRunIssue,
  lifecycleEngagementCapability,
  DeliveryGateEvaluationRequestSchema,
  DeliveryGateEvidenceContentSchema,
  EvidenceIdSchema,
  type DeliveryGateBaseline,
  type DeliveryGateEvaluationRequest,
  type DeliveryGateEvaluationResult,
} from "@lantern/contracts";
import {
  ApplicationNotFoundError,
  IntegrationConnectionNotFoundError,
  IntegrationConnectionStateError,
  type ExternalActionApproval,
  type ApplicationStore,
  type AssetApprovalStore,
  AssetReviewNotFoundError,
  AssetReviewConflictError,
  type AssetReviewStore,
  type IntegrationConnectionStore,
  type SupportEventStore,
  type SocialPublisherReservationStore,
  RunScheduleNotFoundError,
  RunScheduleStateError,
  type RunScheduleStore,
  type CustomerVoicePrivacyResult,
  type OpportunityPlanningStore,
  type CampaignStore,
  type ProductFeedbackStore,
  canonicalSha256,
  ReleaseArtifactNotFoundError,
  type ReleaseArtifactStore,
  type StoreListingStore,
  type SocialExportStore,
  deriveIdempotentEvidenceId,
  EvidenceIdempotencyConflictError,
  type PostgresEvidenceStore,
} from "@lantern/db";
import type { Approval } from "@lantern/contracts";
import type { AuditRecorder } from "@lantern/observability";
import { createHash, randomUUID } from "node:crypto";
import {
  knownCapabilities,
  marketingRolePackRegistry,
  mastodonRenderedStatusLength,
  schemaHash,
} from "@lantern/agent-runtime";
import {
  buildDeliveryGateEvidenceContent,
  buildLifecycleAudienceDryRunEvidenceContent,
  canonicalJson,
  DEFAULT_SOCIAL_PUBLISH_FREQUENCY_POLICY,
  evaluateDeliveryGate,
  evaluateLifecycleDryRun,
  evaluateReleaseCampaignReadiness,
  evaluateSocialPublishFrequency,
  finalizeLifecycleDryRunDecision,
  socialConstraintPack,
  socialScheduleBeforeDeliverableDue,
  socialScheduleOutsideCampaignWindow,
  validateScheduleInput,
} from "@lantern/core";
import {
  contentEvidenceCitations,
  evaluateContentReview,
} from "@lantern/product-policies";
import { z } from "zod";
import type { RunControl } from "./routes/runs.js";
import type {
  PayloadDraftService,
  PayloadPublicationService,
} from "@lantern/publishing";
import type { EveFleetService } from "./eve-fleet-service.js";
import {
  appMarketScanScheduleNames,
  buildAppMarketScanSchedules,
} from "./app-market-scan-plan.js";

export interface ExternalActionCommandStore {
  propose(
    action: ExternalAction,
    notBefore?: string | null,
  ): Promise<ExternalAction>;
  findByIdempotencyKey(
    applicationId: string,
    actionType: string,
    idempotencyKey: string,
  ): Promise<ExternalAction | null>;
  list(applicationId: string): Promise<readonly ExternalAction[]>;
  pendingApprovals(
    applicationId: string,
  ): Promise<readonly ExternalActionApproval[]>;
  resolve(
    applicationId: string,
    actionId: string,
    status: "approved" | "rejected",
    actorId: string,
    reason: string | null,
  ): Promise<ExternalAction>;
}

export interface MemoryProjectionCommands {
  status(applicationId: string): Promise<unknown>;
  retry(applicationId: string): Promise<unknown>;
  rebuild(applicationId: string): Promise<unknown>;
}

// Statuses an unscheduled social-publication action can still resolve
// *from* — it can be approved and published at any moment, so its
// reservation must keep blocking new proposals for the same account
// instead of aging out with the clock. Excludes the terminal statuses
// (succeeded/failed/rejected/cancelled), where the action can no longer
// publish.
const SOCIAL_PUBLISH_UNRESOLVED_STATUSES = new Set([
  "pending_approval",
  "approved",
  "executing",
  "reconciling",
]);

export interface CustomerVoicePrivacyCommands {
  requestPrivacyAction(input: {
    companyId: string;
    applicationId: string;
    request: CustomerVoicePrivacyRequest;
    requestedBy: string;
  }): Promise<CustomerVoicePrivacyResult>;
}

export class OperatorCommandService {
  constructor(
    private readonly applications: ApplicationStore,
    private readonly assetApprovals: AssetApprovalStore,
    private readonly externalActions: ExternalActionCommandStore,
    private readonly audit: AuditRecorder,
    private readonly memoryProjections?: MemoryProjectionCommands,
    private readonly integrationConnections?: IntegrationConnectionStore,
    private readonly runControl?: RunControl,
    private readonly schedules?: RunScheduleStore,
    private readonly customerVoicePrivacy?: CustomerVoicePrivacyCommands,
    private readonly opportunityPlanning?: OpportunityPlanningStore,
    private readonly assetReviews?: AssetReviewStore,
    private readonly campaigns?: CampaignStore,
    private readonly payloadDrafts?: Pick<PayloadDraftService, "propose">,
    private readonly payloadPublications?: Pick<
      PayloadPublicationService,
      "propose"
    >,
    private readonly eveFleet?: EveFleetService,
    private readonly productFeedback?: ProductFeedbackStore,
    private readonly storeListings?: Pick<
      StoreListingStore,
      "requireCurrentProposal"
    >,
    private readonly releaseArtifacts?: Pick<ReleaseArtifactStore, "get">,
    private readonly socialExports?: SocialExportStore,
    private readonly lifecycleEngagementEvidence?: Pick<
      PostgresEvidenceStore,
      "record" | "get"
    >,
    private readonly deliveryGateEvidence?: Pick<
      PostgresEvidenceStore,
      "record" | "get"
    >,
    private readonly supportEvents?: SupportEventStore,
    private readonly socialPublisherReservations?: SocialPublisherReservationStore,
  ) {}

  async execute(
    rawCommand: PayloadOperatorCommand,
    actorId: string,
  ): Promise<unknown> {
    const command = PayloadOperatorCommandSchema.parse(rawCommand);
    switch (command.type) {
      case "application.create":
        return this.createApplication(command.input, actorId);
      case "application.budget_limit.update":
        return this.updateBudgetLimit(
          command.applicationId,
          command.input,
          actorId,
        );
      case "application.configuration.update":
        return this.updateConfiguration(
          command.applicationId,
          command.input.configuration,
          actorId,
        );
      case "application.controls.update":
        return this.updateControls(
          command.applicationId,
          command.input,
          actorId,
        );
      case "application.lifecycle.transition":
        return this.transitionApplicationLifecycle(
          command.applicationId,
          command.input.action,
          actorId,
        );
      case "approval.resolve":
        return this.resolveAssetApproval(
          command.applicationId,
          command.approvalId,
          command.input,
          actorId,
        );
      case "external_action.resolve":
        return this.resolveExternalAction(
          command.applicationId,
          command.actionId,
          command.input,
          actorId,
        );
      case "memory.projection.status":
        return this.memoryCommand("status", command.applicationId, actorId);
      case "memory.projection.retry":
        return this.memoryCommand("retry", command.applicationId, actorId);
      case "memory.projection.rebuild":
        return this.memoryCommand("rebuild", command.applicationId, actorId);
      case "integration_connection.create":
        return this.createIntegrationConnection(
          command.applicationId,
          command.input,
          actorId,
        );
      case "integration_connection.update":
        return this.updateIntegrationConnection(
          command.applicationId,
          command.connectionId,
          command.input,
          actorId,
        );
      case "integration_connection.enabled":
        return this.setIntegrationConnectionEnabled(
          command.applicationId,
          command.connectionId,
          command.input.enabled,
          actorId,
        );
      case "integration_connection.check":
        return this.checkIntegrationConnection(
          command.applicationId,
          command.input.connectionId,
          actorId,
        );
      case "ga4_collection.queue":
        return this.queueGa4Collection(
          command.applicationId,
          command.input,
          actorId,
        );
      case "search_console_collection.queue":
        return this.queueSearchConsoleCollection(
          command.applicationId,
          command.input,
          actorId,
        );
      case "store_report_collection.queue":
        return this.queueStoreReportCollection(
          command.applicationId,
          command.input,
          actorId,
        );
      case "google_play_listing_collection.queue":
        return this.queueGooglePlayListingCollection(
          command.applicationId,
          command.input,
          actorId,
        );
      case "apple_store_listing_collection.queue":
        return this.queueAppleStoreListingCollection(
          command.applicationId,
          command.input,
          actorId,
        );
      case "customer_voice_collection.queue":
        return this.queueCustomerVoiceCollection(
          command.applicationId,
          command.input,
          actorId,
        );
      case "customer_voice.privacy_request":
        return this.applyCustomerVoicePrivacyRequest(
          command.applicationId,
          command.input,
          actorId,
        );
      case "product_feedback.submit":
        return this.submitProductFeedback(
          command.applicationId,
          command.input,
          actorId,
        );
      case "product_feedback.triage":
        return this.triageProductFeedback(
          command.applicationId,
          command.feedbackId,
          command.input,
          actorId,
        );
      case "market_claim.queue":
        return this.queueMarketClaim(
          command.applicationId,
          command.input,
          actorId,
        );
      case "apptweak_keyword_metrics_collection.queue":
        return this.queueAppTweakKeywordMetricsCollection(
          command.applicationId,
          command.input,
          actorId,
        );
      case "app_market_collection.queue":
        return this.queueAppMarketCollection(
          command.applicationId,
          command.input,
          actorId,
        );
      case "aso_connect_inspection.queue":
        return this.queueAsoConnectInspection(
          command.applicationId,
          command.input,
          actorId,
        );
      case "aso_connect_publication.propose":
        return this.proposeAsoConnectPublication(
          command.applicationId,
          command.input,
          actorId,
        );
      case "google_play_publication.propose":
        return this.proposeGooglePlayPublication(
          command.applicationId,
          command.input,
          actorId,
        );
      case "social_publication.propose":
        return this.proposeSocialPublication(
          command.applicationId,
          command.input,
          actorId,
        );
      case "google_play_release_submission.propose":
        return this.proposeGooglePlayReleaseSubmission(
          command.applicationId,
          command.input,
          actorId,
        );
      case "google_play_open_testing.propose":
        return this.proposeGooglePlayOpenTesting(
          command.applicationId,
          command.input,
          actorId,
        );
      case "google_play_release_lifecycle.observe":
        return this.observeGooglePlayReleaseLifecycle(
          command.applicationId,
          command.input,
          actorId,
        );
      case "app_market_scan_plan.install":
        return this.installAppMarketScanPlan(
          command.applicationId,
          command.input,
          actorId,
        );
      case "schedule.create":
        return this.createSchedule(
          command.applicationId,
          command.input,
          actorId,
        );
      case "opportunity_review_cadence.install":
        return this.installOpportunityReviewCadence(
          command.applicationId,
          command.input.requestId,
          actorId,
        );
      case "schedule.update":
        return this.updateSchedule(
          command.applicationId,
          command.scheduleId,
          command.input,
          command.expectedVersion,
          actorId,
        );
      case "schedule.run_now":
        return this.runScheduleNow(
          command.applicationId,
          command.scheduleId,
          command.input,
          actorId,
        );
      case "opportunity_ranking.policy.configure":
        return this.configureOpportunityRankingPolicy(
          command.applicationId,
          command.input,
          actorId,
        );
      case "opportunity.evaluate":
        return this.evaluateOpportunity(
          command.applicationId,
          command.opportunityId,
          command.input,
          actorId,
        );
      case "opportunity.disposition.record":
        return this.recordOpportunityDisposition(
          command.applicationId,
          command.opportunityId,
          command.input,
          actorId,
        );
      case "agent.update":
        return this.fleet().update(command.key, command.input, actorId);
      case "agent.enable":
        return this.fleet().setEnabled(command.key, true, actorId);
      case "agent.disable":
        return this.fleet().setEnabled(command.key, false, actorId);
      case "agent.runtime.start":
        return this.fleet().runtimeAction(command.key, "start", actorId);
      case "agent.runtime.stop":
        return this.fleet().runtimeAction(command.key, "stop", actorId);
      case "agent.runtime.restart":
        return this.fleet().runtimeAction(command.key, "restart", actorId);
      case "agent.reconcile":
        return this.fleet().reconcile(actorId);
    }
  }

  private fleet(): EveFleetService {
    if (!this.eveFleet) {
      throw new Error("Eve fleet operations are not configured on this server");
    }
    return this.eveFleet;
  }

  async configureOpportunityRankingPolicy(
    applicationId: string,
    rawInput: OpportunityRankingPolicyRequest,
    actorId: string,
  ): Promise<OpportunityRankingPolicy> {
    const input = OpportunityRankingPolicyRequestSchema.parse(rawInput);
    const policy = await this.opportunityPlanningStore().configurePolicy(
      ApplicationIdSchema.parse(applicationId),
      input.weights,
      { id: actorId, requestId: input.requestId },
    );
    await this.audit({
      eventType: "opportunity_ranking_policy.configured",
      message: "Opportunity ranking policy configured",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { requestId: input.requestId, version: policy.version },
    });
    return policy;
  }

  async evaluateOpportunity(
    applicationId: string,
    opportunityId: string,
    rawInput: OpportunityRankingEvaluationRequest,
    actorId: string,
  ): Promise<OpportunityRankingEvaluation> {
    const { requestId, ...assessment } =
      OpportunityRankingEvaluationRequestSchema.parse(rawInput);
    const evaluation = await this.opportunityPlanningStore().evaluate(
      ApplicationIdSchema.parse(applicationId),
      opportunityId,
      assessment,
      { id: actorId, requestId },
    );
    await this.audit({
      eventType: "opportunity.ranked",
      message: "Opportunity ranked",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        evidenceIds: evaluation.evidenceIds,
        evaluationId: evaluation.id,
        opportunityId,
        policyVersion: evaluation.policyVersion,
        requestId,
        score: evaluation.score,
      },
    });
    return evaluation;
  }

  async recordOpportunityDisposition(
    applicationId: string,
    opportunityId: string,
    rawInput: OpportunityDispositionRequest,
    actorId: string,
  ): Promise<OpportunityDisposition> {
    const input = OpportunityDispositionRequestSchema.parse(rawInput);
    const disposition = await this.opportunityPlanningStore().recordDisposition(
      ApplicationIdSchema.parse(applicationId),
      opportunityId,
      input.status,
      input.reason,
      { id: actorId, requestId: input.requestId },
    );
    await this.audit({
      eventType: "opportunity.disposition_recorded",
      message: "Opportunity disposition recorded",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        dispositionId: disposition.id,
        opportunityId,
        requestId: input.requestId,
        status: disposition.status,
      },
    });
    return disposition;
  }

  async createCampaign(
    applicationId: string,
    rawInput: CreateCampaignRequest,
    actorId: string,
  ): Promise<Campaign> {
    const input = CreateCampaignRequestSchema.parse(rawInput);
    const campaign = await this.campaignStore().create(
      ApplicationIdSchema.parse(applicationId),
      input,
      { id: actorId },
    );
    await this.audit({
      eventType: "campaign.created",
      message: "Campaign plan created",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        campaignId: campaign.id,
        deliverableCount: campaign.deliverables.length,
        requestId: input.requestId,
      },
    });
    return campaign;
  }

  async transitionCampaign(
    applicationId: string,
    campaignId: string,
    rawInput: CampaignStatusRequest,
    actorId: string,
  ): Promise<Campaign> {
    const input = CampaignStatusRequestSchema.parse(rawInput);
    const campaign = await this.campaignStore().transition(
      ApplicationIdSchema.parse(applicationId),
      campaignId,
      input,
      { id: actorId },
    );
    await this.audit({
      eventType: "campaign.status_changed",
      message: "Campaign status changed",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        campaignId,
        requestId: input.requestId,
        status: campaign.status,
        version: campaign.version,
      },
    });
    return campaign;
  }

  async linkCampaignDeliverable(
    applicationId: string,
    campaignId: string,
    deliverableId: string,
    rawInput: CampaignDeliverableLinkRequest,
    actorId: string,
  ): Promise<Campaign> {
    const input = CampaignDeliverableLinkRequestSchema.parse(rawInput);
    const campaign = await this.campaignStore().linkDeliverable(
      ApplicationIdSchema.parse(applicationId),
      campaignId,
      deliverableId,
      input,
      { id: actorId },
    );
    const deliverable = campaign.deliverables.find(
      (item) => item.id === deliverableId,
    );
    await this.audit({
      eventType: "campaign.deliverable_linked",
      message: "Campaign deliverable provenance links changed",
      applicationId,
      runId: input.runId,
      actor: { kind: "human", id: actorId },
      metadata: {
        assetId: input.assetId,
        campaignId,
        deliverableId,
        readiness: deliverable?.readiness.state,
        requestId: input.requestId,
      },
    });
    return campaign;
  }

  async createPublicCampaignTemplate(
    applicationId: string,
    rawInput: CreatePublicCampaignTemplateRequest,
    actorId: string,
  ): Promise<PublicCampaignTemplate> {
    const input = CreatePublicCampaignTemplateRequestSchema.parse(rawInput);
    const template = await this.campaignStore().createPublicTemplate(
      ApplicationIdSchema.parse(applicationId),
      input,
      { id: actorId },
    );
    await this.audit({
      eventType: "campaign_template.public_created",
      message: "Public placeholder-only campaign template created",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { requestId: input.requestId, templateId: template.id },
    });
    return template;
  }

  async createApplicationCampaignTemplate(
    applicationId: string,
    rawInput: CreateApplicationCampaignTemplateRequest,
    actorId: string,
  ): Promise<ApplicationCampaignTemplate> {
    const input =
      CreateApplicationCampaignTemplateRequestSchema.parse(rawInput);
    const template = await this.campaignStore().createApplicationTemplate(
      ApplicationIdSchema.parse(applicationId),
      input,
      { id: actorId },
    );
    await this.audit({
      eventType: "campaign_template.application_created",
      message: "Application-private campaign template created",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { requestId: input.requestId, templateId: template.id },
    });
    return template;
  }

  async instantiateCampaignTemplate(
    applicationId: string,
    rawInput: InstantiateCampaignTemplateRequest,
    actorId: string,
  ): Promise<Campaign> {
    const input = InstantiateCampaignTemplateRequestSchema.parse(rawInput);
    const campaign = await this.campaignStore().instantiate(
      ApplicationIdSchema.parse(applicationId),
      input,
      { id: actorId },
    );
    await this.audit({
      eventType: "campaign.instantiated",
      message: "Campaign instantiated from a reusable template",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        campaignId: campaign.id,
        requestId: input.requestId,
        templateId: input.templateId,
        templateScope: input.scope,
      },
    });
    return campaign;
  }

  async updateCampaignCalendar(
    applicationId: string,
    campaignId: string,
    rawInput: CampaignCalendarRequest,
    actorId: string,
  ): Promise<Campaign> {
    const input = CampaignCalendarRequestSchema.parse(rawInput);
    const campaign = await this.campaignStore().updateCalendar(
      ApplicationIdSchema.parse(applicationId),
      campaignId,
      input,
      { id: actorId },
    );
    await this.audit({
      eventType: "campaign.calendar_changed",
      message: "Campaign calendar changed atomically",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        campaignId,
        deliverableIds: input.deliverables.map((item) => item.id),
        requestId: input.requestId,
      },
    });
    return campaign;
  }

  async proposePayloadDraft(
    rawApplicationId: string,
    rawMutation: PayloadDraftMutationInput,
    actorId: string,
  ): Promise<ExternalAction> {
    if (!this.payloadDrafts)
      throw new Error("Payload content drafts are unavailable");
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const mutation = PayloadDraftMutationInputSchema.parse(rawMutation);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);
    const application = (await this.applications.list()).find(
      (candidate) => candidate.id === applicationId,
    );
    if (!application) throw missingApplication(applicationId);
    const action = await this.payloadDrafts.propose({
      companyId,
      applicationId,
      applicationSlug: application.slug,
      mutation,
      actorId,
    });
    await this.audit({
      eventType: "payload.content_draft.proposed",
      message: `Payload content draft ${mutation.operation} proposed`,
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId: action.id,
        approvalId: action.approvalId,
        assetId: mutation.assetId,
        operation: mutation.operation,
        requestSha256: action.requestSha256,
      },
    });
    return action;
  }

  async proposePayloadPublication(
    rawApplicationId: string,
    rawMutation: PayloadPublicationMutationInput,
    actorId: string,
  ): Promise<ExternalAction> {
    if (!this.payloadPublications)
      throw new Error("Payload publication is unavailable");
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const mutation = PayloadPublicationMutationInputSchema.parse(rawMutation);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);
    const application = (await this.applications.list()).find(
      (candidate) => candidate.id === applicationId,
    );
    if (!application) throw missingApplication(applicationId);
    const action = await this.payloadPublications.propose({
      companyId,
      applicationId,
      applicationSlug: application.slug,
      mutation,
      actorId,
    });
    await this.audit({
      eventType: "payload.publication.proposed",
      message: `Payload ${mutation.operation} proposed`,
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId: action.id,
        approvalId: action.approvalId,
        assetId: mutation.assetId,
        operation: mutation.operation,
        scheduledFor: mutation.scheduledFor,
        compensatesActionId: mutation.compensatesActionId,
        requestSha256: action.requestSha256,
      },
    });
    return action;
  }

  async createSchedule(
    applicationId: string,
    rawInput: RunScheduleInput,
    actorId: string,
  ): Promise<RunSchedule> {
    const scopedApplicationId = ApplicationIdSchema.parse(applicationId);
    await this.requireApplication(scopedApplicationId);
    const companyId =
      await this.scheduleStore().applicationCompanyId(scopedApplicationId);
    if (!companyId) throw missingApplication(scopedApplicationId);
    const input = RunScheduleInputSchema.parse(rawInput);
    assertKnownCapability(input.template.capability);
    const id = RunScheduleIdSchema.parse(randomUUID());
    const now = new Date();
    const next = validateScheduleInput(input, id, now);
    const schedule = await this.scheduleStore().create({
      ...input,
      id,
      companyId,
      applicationId: scopedApplicationId,
      version: 1,
      nextScheduledAt: next.scheduledAt,
      nextRunAt: next.dueAt,
      lastScheduledAt: null,
      lastRunId: null,
      skippedOccurrences: 0,
      createdBy: actorId,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    await this.audit({
      eventType: "schedule.created",
      message: `Run schedule ${schedule.name} was created`,
      companyId: schedule.companyId,
      applicationId: scopedApplicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        scheduleId: schedule.id,
        capability: schedule.template.capability,
      },
    });
    return schedule;
  }

  async installOpportunityReviewCadence(
    applicationId: string,
    requestId: string,
    actorId: string,
  ): Promise<RunSchedule> {
    const application = await this.requireApplication(applicationId);
    const existing = (await this.scheduleStore().list(applicationId)).find(
      (schedule) =>
        schedule.template.capability === "marketing.opportunity_review",
    );
    if (existing) return existing;

    let schedule: RunSchedule;
    try {
      schedule = await this.createSchedule(
        applicationId,
        {
          name: "Weekly opportunity review",
          cronExpression: "0 9 * * 1",
          timezone: application.timezone,
          jitterSeconds: 900,
          misfirePolicy: "latest",
          misfireGraceSeconds: 14_400,
          maxCatchUpRuns: 1,
          enabled: true,
          template: {
            role: "marketing-director",
            capability: "marketing.opportunity_review",
            recipient: "worker",
            input: {
              objective:
                "Review current opportunities and propose evidence-backed weekly accept, reject, defer, stop, continue, and scale priorities.",
              memoryPolicy:
                "Use recalled application memory only as advisory context; authoritative current evidence wins conflicts.",
            },
            schemaRef: CompanySchemaId,
            schemaHash: schemaHash(companySchemaDocument()),
          },
        },
        actorId,
      );
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const concurrentlyCreated = (
        await this.scheduleStore().list(applicationId)
      ).find(
        (candidate) =>
          candidate.name === "Weekly opportunity review" &&
          candidate.template.capability === "marketing.opportunity_review",
      );
      if (!concurrentlyCreated) throw error;
      return concurrentlyCreated;
    }
    await this.audit({
      eventType: "opportunity_review_cadence.installed",
      message: "Weekly opportunity review cadence installed",
      companyId: schedule.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { requestId, scheduleId: schedule.id },
    });
    return schedule;
  }

  async installAppMarketScanPlan(
    rawApplicationId: string,
    rawInput: AppMarketScanPlanInput,
    actorId: string,
  ): Promise<readonly RunSchedule[]> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const application = await this.requireApplication(applicationId);
    const input = AppMarketScanPlanInputSchema.parse(rawInput);
    const connection = await this.requireAuthorizedAppMarketConnection(
      applicationId,
      input.connectionId,
    );
    const definitions = buildAppMarketScanSchedules({
      input,
      timezone: application.timezone,
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
    });
    const installed: RunSchedule[] = [];
    const existingSchedules = await this.scheduleStore().list(applicationId);

    for (const definition of definitions) {
      const existing = existingSchedules.find(
        (schedule) => schedule.name === definition.name,
      );
      if (existing) assertSameAppMarketSchedule(existing, definition);
    }

    for (const definition of definitions) {
      const existing = existingSchedules.find(
        (schedule) => schedule.name === definition.name,
      );
      if (existing) {
        installed.push(existing);
        continue;
      }
      try {
        installed.push(
          await this.createSchedule(applicationId, definition, actorId),
        );
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const concurrentlyCreated = (
          await this.scheduleStore().list(applicationId)
        ).find((schedule) => schedule.name === definition.name);
        if (!concurrentlyCreated) throw error;
        assertSameAppMarketSchedule(concurrentlyCreated, definition);
        installed.push(concurrentlyCreated);
      }
    }

    await this.audit({
      eventType: "aso.app_market.scan_plan.installed",
      message: "App-market recurring scan plan installed",
      companyId: connection.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        requestId: input.requestId,
        connectionId: input.connectionId,
        scheduleIds: installed.map((schedule) => schedule.id),
      },
    });
    return installed;
  }

  async updateSchedule(
    applicationId: string,
    scheduleId: string,
    rawPatch: RunSchedulePatch,
    expectedVersion: number,
    actorId: string,
  ): Promise<RunSchedule> {
    await this.requireApplication(applicationId);
    const current = await this.scheduleStore().get(applicationId, scheduleId);
    if (!current) throw new RunScheduleNotFoundError("Run schedule not found");
    const patch = RunSchedulePatchSchema.parse(rawPatch);
    const input = RunScheduleInputSchema.parse({
      name: patch.name ?? current.name,
      cronExpression: patch.cronExpression ?? current.cronExpression,
      timezone: patch.timezone ?? current.timezone,
      jitterSeconds: patch.jitterSeconds ?? current.jitterSeconds,
      misfirePolicy: patch.misfirePolicy ?? current.misfirePolicy,
      misfireGraceSeconds:
        patch.misfireGraceSeconds ?? current.misfireGraceSeconds,
      maxCatchUpRuns: patch.maxCatchUpRuns ?? current.maxCatchUpRuns,
      enabled: patch.enabled ?? current.enabled,
      template: patch.template ?? current.template,
    });
    assertKnownCapability(input.template.capability);
    const now = new Date();
    const next = validateScheduleInput(input, current.id, now);
    const updated = await this.scheduleStore().update(
      {
        ...current,
        ...input,
        nextScheduledAt: next.scheduledAt,
        nextRunAt: next.dueAt,
        updatedAt: now.toISOString(),
      },
      expectedVersion,
    );
    await this.audit({
      eventType: "schedule.updated",
      message: `Run schedule ${updated.name} was updated`,
      companyId: updated.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        scheduleId,
        enabled: updated.enabled,
        changedFields: Object.keys(patch).sort(),
      },
    });
    return updated;
  }

  async runScheduleNow(
    applicationId: string,
    scheduleId: string,
    input: ScheduleRunNowInput,
    actorId: string,
  ): Promise<Run> {
    if (!this.runControl) throw new Error("Scheduled runs are unavailable");
    const application = await this.requireApplication(applicationId);
    if (application.status !== "active") {
      throw new RunScheduleStateError(
        "Only active applications can run schedules",
      );
    }
    const schedule = await this.scheduleStore().get(applicationId, scheduleId);
    if (!schedule) throw new RunScheduleNotFoundError("Run schedule not found");
    if (!schedule.enabled)
      throw new RunScheduleStateError("Paused schedules cannot run");
    assertKnownCapability(schedule.template.capability);
    const requestHash = createHash("sha256")
      .update(input.requestId)
      .digest("hex");
    const run = await this.runControl.create({
      companyId: schedule.companyId,
      applicationId,
      ...schedule.template,
      idempotencyKey: `schedule:${schedule.id}:manual:${requestHash}`,
      requestedBy: { kind: "human", id: actorId },
      parentRunId: null,
      deadline: null,
    });
    await this.scheduleStore().recordManualRun(
      applicationId,
      scheduleId,
      run.id,
    );
    await this.audit({
      eventType: "schedule.run_now",
      message: `Run schedule ${schedule.name} was queued manually`,
      companyId: schedule.companyId,
      applicationId,
      runId: run.id,
      actor: { kind: "human", id: actorId },
      metadata: { scheduleId },
    });
    return run;
  }

  private scheduleStore(): RunScheduleStore {
    if (!this.schedules) throw new Error("Run schedules are unavailable");
    return this.schedules;
  }

  private opportunityPlanningStore(): OpportunityPlanningStore {
    if (!this.opportunityPlanning)
      throw new Error("Opportunity planning is unavailable");
    return this.opportunityPlanning;
  }

  private campaignStore(): CampaignStore {
    if (!this.campaigns) throw new Error("Campaign planning is not configured");
    return this.campaigns;
  }

  private async requireApplication(
    applicationId: string,
  ): Promise<OperatorApplication> {
    const application = (await this.applications.list()).find(
      (candidate) => candidate.id === applicationId,
    );
    if (!application) throw missingApplication(applicationId);
    return application;
  }

  async createIntegrationConnection(
    applicationId: string,
    input: IntegrationConnectionInput,
    actorId: string,
  ): Promise<IntegrationConnection> {
    const store = this.integrationStore();
    const connection = await store.create(applicationId, input, actorId);
    await this.audit({
      eventType: "integration.connection.created",
      message: `Integration connection ${connection.provider} was created`,
      companyId: connection.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        connectionId: connection.id,
        provider: connection.provider,
        scope: connection.scope,
        secretRef: connection.secretRef,
      },
    });
    return connection;
  }

  async updateIntegrationConnection(
    applicationId: string,
    connectionId: string,
    patch: IntegrationConnectionPatch,
    actorId: string,
  ): Promise<IntegrationConnection> {
    const connection = await this.integrationStore().update(
      applicationId,
      connectionId,
      patch,
    );
    await this.audit({
      eventType: "integration.connection.updated",
      message: `Integration connection ${connection.provider} was updated`,
      companyId: connection.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { connectionId, changedFields: Object.keys(patch).sort() },
    });
    return connection;
  }

  async setIntegrationConnectionEnabled(
    applicationId: string,
    connectionId: string,
    enabled: boolean,
    actorId: string,
  ): Promise<IntegrationConnection> {
    const connection = await this.integrationStore().setEnabled(
      applicationId,
      connectionId,
      enabled,
    );
    await this.audit({
      eventType: enabled
        ? "integration.connection.enabled"
        : "integration.connection.disabled",
      message: `Integration connection ${connection.provider} was ${enabled ? "enabled" : "disabled"}`,
      companyId: connection.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { connectionId },
    });
    return connection;
  }

  async checkIntegrationConnection(
    applicationId: string,
    connectionId: string,
    actorId: string,
  ): Promise<Run> {
    if (!this.runControl)
      throw new Error("Integration health checks are unavailable");
    const connection = await this.integrationStore().get(
      applicationId,
      connectionId,
    );
    if (!connection)
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    const run = await this.runControl.create({
      companyId: connection.companyId,
      applicationId,
      role: "integration-monitor",
      capability: "integration.health.check",
      input: { connectionId },
      recipient: "worker",
      idempotencyKey: `integration-health:${connectionId}:${randomUUID()}`,
      requestedBy: { kind: "human", id: actorId },
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
      parentRunId: null,
      deadline: null,
    });
    await this.audit({
      eventType: "integration.health.queued",
      message: `Integration health check queued for ${connection.provider}`,
      companyId: connection.companyId,
      applicationId,
      runId: run.id,
      actor: { kind: "human", id: actorId },
      metadata: { connectionId, provider: connection.provider },
    });
    return run;
  }

  async listIntegrationConnectionEndpoints(
    applicationId: string,
    connectionId: string,
  ): Promise<readonly IntegrationConnectionEndpointView[]> {
    return this.supportEventStore().listEndpoints(applicationId, connectionId);
  }

  async createIntegrationConnectionEndpoint(
    applicationId: string,
    connectionId: string,
    input: IntegrationConnectionEndpointInput,
    actorId: string,
  ): Promise<IntegrationConnectionEndpointView> {
    const endpoint = await this.supportEventStore().createEndpoint(
      applicationId,
      connectionId,
      input,
      actorId,
    );
    await this.audit({
      eventType: "integration.endpoint.created",
      message: `Integration endpoint ${endpoint.endpointKind} was created`,
      companyId: endpoint.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        connectionId,
        endpointId: endpoint.id,
        provider: endpoint.provider,
        endpointKind: endpoint.endpointKind,
        externalAccountId: endpoint.externalAccountId,
        externalEndpointId: endpoint.externalEndpointId,
        authenticationScheme: endpoint.authenticationScheme,
      },
    });
    return endpoint;
  }

  async setIntegrationConnectionEndpointEnabled(
    applicationId: string,
    connectionId: string,
    endpointId: string,
    enabled: boolean,
    actorId: string,
  ): Promise<IntegrationConnectionEndpointView> {
    const endpoint = await this.supportEventStore().setEndpointEnabled(
      applicationId,
      connectionId,
      endpointId,
      enabled,
    );
    await this.audit({
      eventType: enabled
        ? "integration.endpoint.enabled"
        : "integration.endpoint.disabled",
      message: `Integration endpoint ${endpoint.endpointKind} was ${enabled ? "enabled" : "disabled"}`,
      companyId: endpoint.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { connectionId, endpointId },
    });
    return endpoint;
  }

  async queueGa4Collection(
    applicationId: string,
    input: Ga4CollectionInput,
    actorId: string,
  ): Promise<Run> {
    if (!this.runControl)
      throw new Error("GA4 measurement collection is unavailable");
    const connection = await this.integrationStore().get(
      applicationId,
      input.connectionId,
    );
    if (!connection)
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    if (
      connection.provider !== ga4Provider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !connection.enabled ||
      !connection.capabilities.includes("measurement.collect.ga4") ||
      !connection.grantedScopes.includes(ga4ReadOnlyScope) ||
      !/^properties\/[1-9][0-9]*$/.test(connection.accountIdentity)
    )
      throw new IntegrationConnectionStateError(
        "Connection cannot collect application-scoped GA4 data",
      );
    const run = await this.runControl.create({
      companyId: connection.companyId,
      applicationId,
      role: "analytics-collector",
      capability: "measurement.collect.ga4",
      input,
      recipient: "worker",
      idempotencyKey: `ga4:${connection.id}:${input.stream}:${randomUUID()}`,
      requestedBy: { kind: "human", id: actorId },
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
      parentRunId: null,
      deadline: null,
    });
    await this.audit({
      eventType: "measurement.ga4.queued",
      message: `GA4 ${input.stream} collection queued`,
      companyId: connection.companyId,
      applicationId,
      runId: run.id,
      actor: { kind: "human", id: actorId },
      metadata: {
        connectionId: connection.id,
        property: connection.accountIdentity,
        stream: input.stream,
        metricCount: input.metrics.length,
        dimensionCount: input.dimensions.length,
      },
    });
    return run;
  }

  async queueSearchConsoleCollection(
    applicationId: string,
    input: SearchConsoleCollectionInput,
    actorId: string,
  ): Promise<Run> {
    if (!this.runControl)
      throw new Error("Search Console measurement collection is unavailable");
    const connection = await this.integrationStore().get(
      applicationId,
      input.connectionId,
    );
    if (!connection)
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    if (
      connection.provider !== searchConsoleProvider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !connection.enabled ||
      !connection.capabilities.includes("measurement.collect.search_console") ||
      !connection.grantedScopes.includes(searchConsoleReadOnlyScope) ||
      !SearchConsoleSiteUrlSchema.safeParse(connection.accountIdentity)
        .success ||
      connection.accountIdentity !== input.expectedSiteUrl
    )
      throw new IntegrationConnectionStateError(
        "Connection cannot collect application-scoped Search Console data",
      );
    const run = await this.runControl.create({
      companyId: connection.companyId,
      applicationId,
      role: "analytics-collector",
      capability: "measurement.collect.search_console",
      input,
      recipient: "worker",
      idempotencyKey: `search-console:${connection.id}:${input.stream}:${randomUUID()}`,
      requestedBy: { kind: "human", id: actorId },
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
      parentRunId: null,
      deadline: null,
    });
    await this.audit({
      eventType: "measurement.search_console.queued",
      message: `Search Console ${input.stream} collection queued`,
      companyId: connection.companyId,
      applicationId,
      runId: run.id,
      actor: { kind: "human", id: actorId },
      metadata: {
        connectionId: connection.id,
        property: connection.accountIdentity,
        stream: input.stream,
        searchType: input.searchType,
        metricCount: input.metrics.length,
        dimensionCount: input.dimensions.length,
      },
    });
    return run;
  }

  async queueStoreReportCollection(
    applicationId: string,
    rawInput: StoreReportCollectionInput,
    actorId: string,
  ): Promise<Run> {
    if (!this.runControl)
      throw new Error("Store report measurement collection is unavailable");
    const input = StoreReportCollectionInputSchema.parse(rawInput);
    const connection = await this.integrationStore().get(
      applicationId,
      input.connectionId,
    );
    if (!connection)
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    const expectedScopes =
      input.provider === appleAppStoreConnectProvider
        ? [appleAnalyticsReadScope]
        : input.provider === googlePlayCloudStorageProvider
          ? [googlePlayCloudStorageReadScope]
          : [googlePlayReportingScope, googlePlayPublisherScope];
    if (
      connection.provider !== input.provider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !connection.enabled ||
      !connection.capabilities.includes(storeReportCollectionCapability) ||
      connection.accountIdentity !== input.expectedAccountIdentity ||
      !expectedScopes.every((scope) => connection.grantedScopes.includes(scope))
    )
      throw new IntegrationConnectionStateError(
        "Connection cannot collect application-scoped store reports",
      );
    const run = await this.runControl.create({
      companyId: connection.companyId,
      applicationId,
      role: "analytics-collector",
      capability: storeReportCollectionCapability,
      input,
      recipient: "worker",
      idempotencyKey: `store-report:${connection.id}:${input.reportKind}:${randomUUID()}`,
      requestedBy: { kind: "human", id: actorId },
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
      parentRunId: null,
      deadline: null,
    });
    await this.audit({
      eventType: "measurement.store_report.queued",
      message: `${input.provider} ${input.reportKind} collection queued`,
      companyId: connection.companyId,
      applicationId,
      runId: run.id,
      actor: { kind: "human", id: actorId },
      metadata: {
        connectionId: connection.id,
        provider: input.provider,
        accountIdentity: connection.accountIdentity,
        reportKind: input.reportKind,
      },
    });
    return run;
  }

  async queueGooglePlayListingCollection(
    applicationId: string,
    rawInput: GooglePlayListingCollectionInput,
    actorId: string,
  ): Promise<Run> {
    if (!this.runControl) {
      throw new Error("Google Play listing collection is unavailable");
    }
    const input = GooglePlayListingCollectionInputSchema.parse(rawInput);
    const [application, connection] = await Promise.all([
      this.requireApplication(applicationId),
      this.integrationStore().get(applicationId, input.connectionId),
    ]);
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    }
    const { packageName } = parseGooglePlayAccountIdentity(
      input.expectedAccountIdentity,
    );
    if (
      connection.provider !== googlePlayMcpProvider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !connection.enabled ||
      !connection.capabilities.includes(
        googlePlayListingCollectionCapability,
      ) ||
      !connection.grantedScopes.includes(googlePlayPublisherScope) ||
      connection.accountIdentity !== input.expectedAccountIdentity ||
      application.configuration.stores.googlePlayPackage !== packageName ||
      !connection.secretRef
    ) {
      throw new IntegrationConnectionStateError(
        "Connection cannot collect the application-scoped Google Play listing",
      );
    }
    const run = await this.runControl.create({
      companyId: connection.companyId,
      applicationId,
      role: "aso-release-manager",
      capability: googlePlayListingCollectionCapability,
      input,
      recipient: "worker",
      idempotencyKey: `google-play-listing:${connection.id}:${randomUUID()}`,
      requestedBy: { kind: "human", id: actorId },
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
      parentRunId: null,
      deadline: null,
    });
    await this.audit({
      eventType: "store_listing.google_play.queued",
      message: "Google Play listing collection queued",
      companyId: connection.companyId,
      applicationId,
      runId: run.id,
      actor: { kind: "human", id: actorId },
      metadata: {
        connectionId: connection.id,
        accountIdentity: connection.accountIdentity,
        manifestRevision: connection.manifestRevision,
      },
    });
    return run;
  }

  async queueAppleStoreListingCollection(
    applicationId: string,
    rawInput: AppleStoreListingCollectionInput,
    actorId: string,
  ): Promise<Run> {
    if (!this.runControl)
      throw new Error("App Store listing collection is unavailable");
    const input = AppleStoreListingCollectionInputSchema.parse(rawInput);
    const [application, connection] = await Promise.all([
      this.requireApplication(applicationId),
      this.integrationStore().get(applicationId, input.connectionId),
    ]);
    if (!connection)
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    const { appId } = parseAppleAppAccountIdentity(
      input.expectedAccountIdentity,
    );
    if (
      connection.provider !== appleAppStoreConnectProvider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !connection.enabled ||
      !connection.capabilities.includes(
        appleStoreListingCollectionCapability,
      ) ||
      !connection.grantedScopes.includes(appleAppMetadataReadScope) ||
      connection.accountIdentity !== input.expectedAccountIdentity ||
      application.configuration.stores.appleAppId !== appId ||
      !connection.secretRef
    )
      throw new IntegrationConnectionStateError(
        "Connection cannot collect application-scoped App Store listing",
      );
    const run = await this.runControl.create({
      applicationId,
      companyId: connection.companyId,
      role: "aso-release-manager",
      capability: appleStoreListingCollectionCapability,
      input,
      recipient: "worker",
      idempotencyKey: `apple-store-listing:${connection.id}:${randomUUID()}`,
      requestedBy: { kind: "human", id: actorId },
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
      parentRunId: null,
      deadline: null,
    });
    await this.audit({
      eventType: "store_listing.apple.queued",
      message: "App Store Connect listing collection queued",
      companyId: connection.companyId,
      applicationId,
      runId: run.id,
      actor: { kind: "human", id: actorId },
      metadata: {
        connectionId: connection.id,
        accountIdentity: connection.accountIdentity,
        platform: input.platform,
      },
    });
    return run;
  }

  async queueCustomerVoiceCollection(
    applicationId: string,
    rawInput: CustomerVoiceCollectionInput,
    actorId: string,
  ): Promise<Run> {
    if (!this.runControl)
      throw new Error("Customer voice collection is unavailable");
    const input = CustomerVoiceCollectionInputSchema.parse(rawInput);
    const connection = await this.integrationStore().get(
      applicationId,
      input.connectionId,
    );
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    }
    if (
      connection.provider !== input.provider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !connection.enabled ||
      !connection.capabilities.includes(customerVoiceCollectionCapability) ||
      connection.accountIdentity !== input.expectedAccountIdentity ||
      (input.provider === customerVoiceFeedProvider
        ? !connection.grantedScopes.includes(customerVoiceFeedReadScope) ||
          !connection.secretRef
        : input.provider === chatwootProvider
          ? !connection.grantedScopes.includes(
              chatwootConversationsReadScope,
            ) || !connection.secretRef
          : !connection.grantedScopes.includes(googlePlayPublisherScope))
    ) {
      throw new IntegrationConnectionStateError(
        "Connection cannot collect application-scoped customer voice",
      );
    }
    const run = await this.runControl.create({
      companyId: connection.companyId,
      applicationId,
      role: "customer-researcher",
      capability: customerVoiceCollectionCapability,
      input,
      recipient: "worker",
      idempotencyKey: `customer-voice:${connection.id}:${randomUUID()}`,
      requestedBy: { kind: "human", id: actorId },
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
      parentRunId: null,
      deadline: null,
    });
    await this.audit({
      eventType: "evidence.customer_voice.queued",
      message: `${input.provider} customer voice collection queued`,
      companyId: connection.companyId,
      applicationId,
      runId: run.id,
      actor: { kind: "human", id: actorId },
      metadata: { connectionId: connection.id, provider: input.provider },
    });
    return run;
  }

  async applyCustomerVoicePrivacyRequest(
    applicationId: string,
    rawRequest: CustomerVoicePrivacyRequest,
    actorId: string,
  ): Promise<CustomerVoicePrivacyResult> {
    if (!this.customerVoicePrivacy)
      throw new Error("Customer voice privacy actions are unavailable");
    const request = CustomerVoicePrivacyRequestSchema.parse(rawRequest);
    const scopedApplicationId = ApplicationIdSchema.parse(applicationId);
    const companyId = await this.applications.companyId(scopedApplicationId);
    if (!companyId) throw missingApplication(applicationId);
    const result = await this.customerVoicePrivacy.requestPrivacyAction({
      companyId,
      applicationId: scopedApplicationId,
      request,
      requestedBy: actorId,
    });
    await this.audit({
      eventType: "evidence.customer_voice.privacy_applied",
      message: `Customer voice ${request.action} request applied`,
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        requestId: request.requestId,
        action: request.action,
        targetEvidenceId: request.evidenceId,
        tombstoneEvidenceId: result.tombstoneEvidenceId,
        invalidatedMemoryCount: result.invalidatedMemoryCount,
      },
    });
    return result;
  }

  async submitProductFeedback(
    applicationId: string,
    rawInput: ProductFeedbackSubmissionInput,
    actorId: string,
  ) {
    if (!this.productFeedback)
      throw new Error("Product feedback intake is unavailable");
    const input = ProductFeedbackSubmissionInputSchema.parse(rawInput);
    const companyId = await this.applications.companyId(
      ApplicationIdSchema.parse(applicationId),
    );
    if (!companyId) throw missingApplication(applicationId);
    const result = await this.productFeedback.submit(
      applicationId,
      input,
      actorId,
    );
    await this.audit({
      eventType: "product_feedback.submitted",
      message: "Product feedback recorded as immutable customer-voice evidence",
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        feedbackId: result.id,
        evidenceId: result.currentEvidenceId,
        category: result.category,
        platform: result.platform,
        redactions: result.redactions,
      },
    });
    return result;
  }

  async triageProductFeedback(
    applicationId: string,
    feedbackId: string,
    rawInput: ProductFeedbackTriageInput,
    actorId: string,
  ) {
    if (!this.productFeedback)
      throw new Error("Product feedback triage is unavailable");
    const input = ProductFeedbackTriageInputSchema.parse(rawInput);
    const companyId = await this.applications.companyId(
      ApplicationIdSchema.parse(applicationId),
    );
    if (!companyId) throw missingApplication(applicationId);
    const result = await this.productFeedback.triage(
      applicationId,
      feedbackId,
      input,
      actorId,
    );
    await this.audit({
      eventType: "product_feedback.triaged",
      message: "Product feedback triage state changed",
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        feedbackId: result.id,
        status: result.status,
        priority: result.priority,
        version: result.version,
      },
    });
    return result;
  }

  async queueMarketClaim(
    rawApplicationId: string,
    rawInput: MarketClaimInput,
    actorId: string,
  ): Promise<Run> {
    if (!this.runControl)
      throw new Error("Market claim recording is unavailable");
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = MarketClaimInputSchema.parse(rawInput);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);
    const requestHash = createHash("sha256")
      .update(JSON.stringify(input))
      .digest("hex");
    const run = await this.runControl.create({
      companyId,
      applicationId,
      role: "customer-researcher",
      capability: marketClaimCapability,
      input,
      recipient: "worker",
      idempotencyKey: `market-claim:${applicationId}:${requestHash}`,
      requestedBy: { kind: "human", id: actorId },
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
      parentRunId: null,
      deadline: null,
    });
    await this.audit({
      eventType: "evidence.market_claim.queued",
      message: "Competitor source claim queued for recording",
      companyId,
      applicationId,
      runId: run.id,
      actor: { kind: "human", id: actorId },
      metadata: {
        competitorName: input.competitorName,
        sourceUrl: input.sourceUrl,
        requestHash,
      },
    });
    return run;
  }

  async queueAppTweakKeywordMetricsCollection(
    rawApplicationId: string,
    rawInput: AppTweakKeywordMetricsCollectionInput,
    actorId: string,
  ): Promise<Run> {
    if (!this.runControl)
      throw new Error("AppTweak keyword metrics collection is unavailable");
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = AppTweakKeywordMetricsCollectionInputSchema.parse(rawInput);
    const connection = await this.integrationStore().get(
      applicationId,
      input.connectionId,
    );
    if (!connection)
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    if (
      connection.provider !== appTweakProvider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !connection.enabled ||
      connection.health.status !== "healthy" ||
      !connection.secretRef ||
      connection.accountIdentity !== input.accountIdentity ||
      !connection.capabilities.includes(appTweakKeywordMetricsCapability) ||
      !connection.grantedScopes.includes(appTweakKeywordMetricsReadScope)
    ) {
      throw new IntegrationConnectionStateError(
        "Connection cannot collect application-scoped AppTweak keyword metrics",
      );
    }
    const run = await this.runControl.create({
      companyId: connection.companyId,
      applicationId,
      role: "aso-release-manager",
      capability: appTweakKeywordMetricsCapability,
      input,
      recipient: "worker",
      idempotencyKey: `apptweak-keyword-metrics:${applicationId}:${input.idempotencyKey}`,
      requestedBy: { kind: "human", id: actorId },
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
      parentRunId: null,
      deadline: null,
    });
    await this.audit({
      eventType: "aso.apptweak.keyword_metrics.queued",
      message: "AppTweak keyword metrics collection queued",
      companyId: connection.companyId,
      applicationId,
      runId: run.id,
      actor: { kind: "human", id: actorId },
      metadata: {
        connectionId: connection.id,
        accountIdentity: connection.accountIdentity,
        keywordCount: input.keywords.length,
        device: input.device,
        country: input.country,
        maxCreditCost: input.maxCreditCost,
      },
    });
    return run;
  }

  async queueAppMarketCollection(
    rawApplicationId: string,
    rawInput: AppMarketCollectionInput,
    actorId: string,
  ): Promise<Run> {
    if (!this.runControl) {
      throw new Error("App market collection unavailable");
    }
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = AppMarketCollectionInputSchema.parse(rawInput);
    const connection = await this.requireAuthorizedAppMarketConnection(
      applicationId,
      input.connectionId,
    );

    const run = await this.runControl.create({
      companyId: connection.companyId,
      applicationId,
      role: "growth-analyst",
      capability: appMarketCollectionCapability,
      input,
      recipient: "worker",
      idempotencyKey: `app-market:${applicationId}:${input.idempotencyKey}`,
      requestedBy: { kind: "human", id: actorId },
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
      parentRunId: null,
      deadline: null,
    });
    await this.audit({
      eventType: "aso.app_market.collection.queued",
      message: "Public app-market evidence collection queued",
      companyId: connection.companyId,
      applicationId,
      runId: run.id,
      actor: { kind: "human", id: actorId },
      metadata: {
        connectionId: connection.id,
        operation: input.operation.kind,
        country: input.country,
        adapterRevision: appMarketAdapterRevision,
      },
    });
    return run;
  }

  async queueAsoConnectInspection(
    rawApplicationId: string,
    rawInput: AsoConnectInspectionInput,
    actorId: string,
  ): Promise<Run> {
    if (!this.runControl) throw new Error("ASO Connect inspection unavailable");
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = AsoConnectInspectionInputSchema.parse(rawInput);
    const [application, connection] = await Promise.all([
      this.requireApplication(applicationId),
      this.integrationStore().get(applicationId, input.connectionId),
    ]);
    if (!connection)
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    const bundleId = application.configuration.packageIdentifiers.iosBundleId;
    const requiredScope =
      input.operation.kind === "validate_proposal"
        ? asoConnectValidationScope
        : asoConnectMetadataReadScope;
    if (
      !bundleId ||
      connection.provider !== asoConnectProvider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !connection.enabled ||
      connection.accountIdentity !== asoConnectAccountIdentity(bundleId) ||
      connection.manifestRevision !== asoConnectAdapterRevision ||
      !connection.capabilities.includes(asoConnectCapability) ||
      !connection.grantedScopes.includes(requiredScope) ||
      (input.operation.kind === "current_metadata" && !connection.secretRef)
    ) {
      throw new IntegrationConnectionStateError(
        "Connection cannot perform application-scoped ASO Connect inspection",
      );
    }
    const run = await this.runControl.create({
      applicationId,
      companyId: connection.companyId,
      role: "aso-release-manager",
      capability: asoConnectCapability,
      input,
      recipient: "worker",
      idempotencyKey: `aso-connect:${applicationId}:${input.idempotencyKey}`,
      requestedBy: { kind: "human", id: actorId },
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
      parentRunId: null,
      deadline: null,
    });
    await this.audit({
      eventType: "aso_connect.inspection_queued",
      message: "ASO Connect inspection queued",
      companyId: connection.companyId,
      applicationId,
      runId: run.id,
      actor: { kind: "human", id: actorId },
      metadata: {
        connectionId: connection.id,
        operation: input.operation.kind,
        accountIdentity: connection.accountIdentity,
        manifestRevision: connection.manifestRevision,
      },
    });
    return run;
  }

  async proposeAsoConnectPublication(
    rawApplicationId: string,
    rawInput: AsoConnectPublicationProposalInput,
    actorId: string,
  ): Promise<ExternalAction> {
    if (!this.storeListings) {
      throw new Error("Store listing publication is unavailable");
    }
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = AsoConnectPublicationProposalInputSchema.parse(rawInput);
    const [application, connection, proposal, companyId] = await Promise.all([
      this.requireApplication(applicationId),
      this.integrationStore().get(applicationId, input.connectionId),
      this.storeListings.requireCurrentProposal(
        applicationId,
        input.proposalId,
      ),
      this.applications.companyId(applicationId),
    ]);
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    }
    const bundleId = application.configuration.packageIdentifiers.iosBundleId;
    const appleAppId = application.configuration.stores.appleAppId;
    if (
      application.status !== "active" ||
      !application.controls.externalActionsEnabled ||
      !application.controls.publishingEnabled ||
      !bundleId ||
      !appleAppId ||
      proposal.platform !== "apple_app_store" ||
      proposal.applicationId !== applicationId ||
      proposal.externalAppId !== appleAppId ||
      canonicalSha256(proposal.targetContent) !==
        proposal.targetContentSha256 ||
      connection.provider !== asoConnectProvider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !companyId ||
      connection.companyId !== companyId ||
      !connection.enabled ||
      connection.health.status !== "healthy" ||
      !connection.secretRef ||
      connection.accountIdentity !== asoConnectAccountIdentity(bundleId) ||
      connection.manifestRevision !== asoConnectAdapterRevision ||
      !connection.capabilities.includes(asoConnectPublicationCapability) ||
      !connection.grantedScopes.includes(asoConnectValidationScope) ||
      !connection.grantedScopes.includes(asoConnectMetadataReadScope) ||
      !connection.grantedScopes.includes(asoConnectMetadataWriteScope)
    ) {
      throw new IntegrationConnectionStateError(
        "Connection cannot publish application-scoped App Store metadata",
      );
    }

    const request = AsoConnectPublicationActionRequestSchema.parse({
      connectionId: connection.id,
      bundleId,
      proposal,
      previewDiff: proposal.diff,
    });
    const requestSha256 = canonicalSha256(request);
    const now = new Date().toISOString();
    const action = parseCompanyDefinition<ExternalAction>("ExternalAction", {
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId: connection.companyId,
      applicationId,
      createdAt: now,
      createdBy: { kind: "human", id: actorId },
      traceId: randomUUID(),
      causationId: proposal.id,
      correlationId: proposal.id,
      provenance: [
        {
          kind: "human",
          source: "payload-dashboard",
          observedAt: now,
          contentSha256: requestSha256,
        },
      ],
      runId: null,
      capability: asoConnectPublicationCapability,
      riskClass: 2,
      status: "pending_approval",
      request,
      requestSha256,
      idempotencyKey: `aso-connect-publication:${connection.id}:${input.requestId}`,
      approvalId: randomUUID(),
      providerReference: null,
    });
    const stored = await this.externalActions.propose(action);
    await this.audit({
      eventType: "aso_connect.publication_proposed",
      message: "ASO Connect metadata publication proposed",
      companyId: connection.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId: stored.id,
        approvalId: stored.approvalId,
        connectionId: connection.id,
        proposalId: proposal.id,
        proposalContentSha256: proposal.targetContentSha256,
        requestSha256: stored.requestSha256,
      },
    });
    return stored;
  }

  async proposeSocialPublication(
    rawApplicationId: string,
    rawInput: SocialPublicationProposalInput,
    actorId: string,
  ): Promise<ExternalAction> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = SocialPublicationProposalInputSchema.parse(rawInput);
    const [application, connection, revision, companyId] = await Promise.all([
      this.requireApplication(applicationId),
      this.integrationStore().get(applicationId, input.connectionId),
      this.socialExportStore().getRevision(
        applicationId,
        input.packageId,
        input.revision,
      ),
      this.applications.companyId(applicationId),
    ]);
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    }

    // Hashed, not interpolated directly: SocialPublicationProposalInputSchema
    // accepts requestId up to 200 chars, but connectionId + requestId
    // concatenated can exceed the stored ExternalAction idempotencyKey's own
    // 200-char schema limit, which would wrongly reject an otherwise-valid
    // proposal. Hashing keeps the key's length fixed regardless of input size
    // while staying deterministic per (connection, requestId) pair.
    const idempotencyKey = `social-publication:${canonicalSha256({ connectionId: connection.id, requestId: input.requestId })}`;

    // Resolved from the caller-controlled connectionId + requestId alone, so
    // this lookup never depends on the connection's own mutable fields (e.g.
    // accountIdentity changing after a reconnect). A genuine retry must
    // short-circuit straight to the already-stored action before any of the
    // mutable-state gating below runs, and before a *new* request — pinned
    // to whatever the connection's accountIdentity happens to be right now —
    // gets built and handed to propose(), which would otherwise reject the
    // retry as an idempotency-key conflict instead of returning what the
    // first call already produced.
    // Only fields the caller actually controls decide whether a stored
    // action is the same logical request; accountIdentity is server-derived
    // and excluded on purpose.
    const isSameRequest = (candidate: ExternalAction): boolean => {
      const parsed = SocialPublicationActionRequestSchema.safeParse(
        candidate.request,
      );
      return (
        parsed.success &&
        parsed.data.connectionId === connection.id &&
        parsed.data.packageId === input.packageId &&
        parsed.data.revision.revision === input.revision &&
        parsed.data.scheduledAt === input.scheduledAt
      );
    };

    const existingByIdempotencyKey =
      await this.externalActions.findByIdempotencyKey(
        applicationId,
        mastodonPublicationCapability,
        idempotencyKey,
      );
    if (existingByIdempotencyKey && isSameRequest(existingByIdempotencyKey)) {
      return existingByIdempotencyKey;
    }

    const request = SocialPublicationActionRequestSchema.parse({
      connectionId: connection.id,
      accountIdentity: connection.accountIdentity,
      packageId: input.packageId,
      revision,
      revisionSha256: revision.sha256,
      scheduledAt: input.scheduledAt,
    });
    const requestSha256 = canonicalSha256(request);

    if (
      application.status !== "active" ||
      !application.controls.externalActionsEnabled ||
      !application.controls.publishingEnabled ||
      revision.applicationId !== applicationId ||
      connection.provider !== mastodonProvider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !companyId ||
      connection.companyId !== companyId ||
      !connection.enabled ||
      connection.health.status !== "healthy" ||
      connection.manifestRevision !== mastodonAdapterRevision ||
      !connection.secretRef ||
      !connection.capabilities.includes(mastodonPublicationCapability) ||
      !connection.grantedScopes.includes(mastodonAccountsReadScope) ||
      !connection.grantedScopes.includes(mastodonStatusesReadScope) ||
      !connection.grantedScopes.includes(mastodonStatusesWriteScope)
    ) {
      throw new IntegrationConnectionStateError(
        "Connection cannot publish official Mastodon posts for this application",
      );
    }
    // revision.accountRef is the operator-facing account label the package
    // was authored and approved for (surfaced in the approval preview as
    // "Account: <ref>" — see packages/core/src/social-exports.ts). Nothing
    // upstream ties that label to a specific connection, so without this
    // check any healthy Mastodon connection on the application could
    // publish a revision prepared for a different account. Pin it to the
    // connection's own operator-assigned label.
    if (
      revision.accountRef !== null &&
      revision.accountRef !== connection.displayName
    ) {
      throw new IntegrationConnectionStateError(
        "Connection account does not match the package's approved account",
      );
    }

    // revision.scheduledAt is the schedule baked into the approved package
    // content itself. If it's set, this proposal must carry that exact
    // schedule through: silently accepting a caller-omitted (null) or
    // different scheduledAt here would let the execution-time binding
    // check (which only enforces schedule drift when scheduledAt is
    // non-null) treat the publication as immediately executable, bypassing
    // the schedule the package was authored and approved against.
    if (revision.scheduledAt !== null) {
      if (input.scheduledAt !== revision.scheduledAt) {
        throw new IntegrationConnectionStateError(
          "Requested schedule does not match the package's approved schedule",
        );
      }
    } else if (input.scheduledAt !== null) {
      // The package itself was approved unscheduled, so nothing upstream
      // has checked this caller-supplied schedule against the campaign
      // window or deliverable due date the way package creation does
      // (see validateSocialExportPackage). Without this, an approved but
      // unscheduled post could be scheduled before its deliverable is due
      // or after the campaign window — the execution-time check only
      // enforces drift once a schedule already exists.
      const campaignSnapshot =
        await this.campaignStore().snapshot(applicationId);
      const campaign = campaignSnapshot.campaigns.find(
        (candidate) => candidate.id === revision.campaignId,
      );
      const deliverable = campaign?.deliverables.find(
        (candidate) => candidate.id === revision.deliverableId,
      );
      if (
        !campaign ||
        !deliverable ||
        socialScheduleOutsideCampaignWindow(input.scheduledAt, campaign) ||
        socialScheduleBeforeDeliverableDue(input.scheduledAt, deliverable)
      ) {
        throw new IntegrationConnectionStateError(
          "Requested schedule is outside the campaign window or before the deliverable is due",
        );
      }
    }

    // revision.copy alone was checked against the constraint pack's
    // maxPostLength at package-approval time (see validateSocialExportPackage
    // in social-exports.ts), but the status actually sent to Mastodon also
    // appends the destination URL (see mastodonRenderedStatusLength), which
    // counts as a fixed weight toward the limit regardless of its real
    // length. Without this, a copy near the limit with a destination attached
    // could be proposed and approved and only fail permanently once
    // execute() re-checks the exact rendered text.
    const constraintPack = socialConstraintPack(
      revision.constraintPack.key,
      revision.constraintPack.revision,
    );
    if (
      constraintPack &&
      mastodonRenderedStatusLength(revision) > constraintPack.maxPostLength
    ) {
      throw new IntegrationConnectionStateError(
        `Rendered status exceeds ${String(constraintPack.maxPostLength)} characters`,
      );
    }

    // ponytail: propose-side check is a fail-fast approximation keyed off
    // ExternalAction.createdAt/scheduledAt (the domain model has no
    // completedAt). The adapter's execute() re-checks against evidence
    // recorded for actually-published statuses and is what actually
    // enforces the policy.
    //
    // Checked and inserted under the same account-scoped advisory lock the
    // execute-time adapter takes (see withPublicationLock in
    // social-publisher-actions.ts): without it, two concurrent proposals for
    // the same account could both read the same reservations, both pass,
    // and both insert, recreating the exact collision this reservation is
    // meant to prevent. Sharing the lock key with execute-time also closes
    // the propose-vs-execute race, and — being a real Postgres advisory
    // lock, not an in-process mutex — this holds across every server/worker
    // process, not just this one.
    // Tracks whether this call's lock body actually inserted a new action
    // versus returning a concurrent winner's (see raceExisting below) — the
    // audit event below must fire only for the former, or a losing racer
    // would emit a second "publication_proposed" event for an action it
    // never created.
    // Plain object (not a bare local), matching the withPublicationLock
    // pattern in social-publisher-actions.ts: a bare `let` mutated only
    // inside the nested lock callback narrows back to its literal initial
    // value at the read below, since TS's control-flow analysis doesn't
    // follow effects across a function boundary.
    const proposalState = { isNew: false };
    const stored =
      await this.socialPublisherReservationStore().withAccountReservationLock(
        connection.companyId,
        connection.accountIdentity,
        async () => {
          // Two concurrent submissions of the same logical request can both
          // miss the pre-lock lookup above (neither has committed yet).
          // Repeat it here, now serialized by the account lock, so the
          // loser returns the winner's already-created action instead of a
          // spurious rate-limit rejection caused by seeing it as a
          // frequency-policy reservation.
          const raceExisting = await this.externalActions.findByIdempotencyKey(
            applicationId,
            mastodonPublicationCapability,
            idempotencyKey,
          );
          if (raceExisting && isSameRequest(raceExisting)) {
            return raceExisting;
          }
          proposalState.isNew = true;

          const candidateAt = input.scheduledAt ?? new Date().toISOString();
          const recentTimestamps = await this.recentSocialPublishTimestamps(
            connection.companyId,
            connection.accountIdentity,
          );
          const frequency = evaluateSocialPublishFrequency(
            recentTimestamps,
            DEFAULT_SOCIAL_PUBLISH_FREQUENCY_POLICY,
            candidateAt,
          );
          if (!frequency.allowed) {
            throw new IntegrationConnectionStateError(
              `Social publication rejected by frequency policy: ${frequency.reason}`,
            );
          }

          const now = new Date().toISOString();
          const action = parseCompanyDefinition<ExternalAction>(
            "ExternalAction",
            {
              id: randomUUID(),
              type: "external_action",
              schemaVersion: "1.0.0",
              companyId: connection.companyId,
              applicationId,
              createdAt: now,
              createdBy: { kind: "human", id: actorId },
              traceId: randomUUID(),
              causationId: null,
              correlationId: null,
              provenance: [
                {
                  kind: "human",
                  source: "payload-dashboard",
                  observedAt: now,
                  contentSha256: requestSha256,
                },
              ],
              runId: null,
              capability: mastodonPublicationCapability,
              riskClass: 2,
              status: "pending_approval",
              request,
              requestSha256,
              idempotencyKey,
              approvalId: randomUUID(),
              providerReference: null,
            },
          );
          return this.externalActions.propose(
            action,
            input.scheduledAt ?? null,
          );
        },
      );
    if (proposalState.isNew) {
      await this.audit({
        eventType: "social_publisher.publication_proposed",
        message: "Official Mastodon publication proposed",
        companyId: connection.companyId,
        applicationId,
        actor: { kind: "human", id: actorId },
        metadata: {
          actionId: stored.id,
          approvalId: stored.approvalId,
          connectionId: connection.id,
          packageId: input.packageId,
          revision: input.revision,
          revisionSha256: revision.sha256,
          requestSha256: stored.requestSha256,
        },
      });
    }
    return stored;
  }

  private async recentSocialPublishTimestamps(
    companyId: string,
    accountIdentity: string,
  ): Promise<readonly string[]> {
    const reservations =
      await this.socialPublisherReservationStore().recentReservations(
        companyId,
        accountIdentity,
      );
    const now = new Date().toISOString();
    const timestamps: string[] = [];
    for (const reservation of reservations) {
      const parsedRequest = SocialPublicationActionRequestSchema.safeParse(
        reservation.request,
      );
      if (!parsedRequest.success) continue;
      if (parsedRequest.data.scheduledAt !== null) {
        // A frozen schedule reserves its actual publish instant, not the
        // moment it was proposed: using createdAt for a scheduled action
        // would make it look many hours closer to or further from another
        // conflicting scheduled post than it really is, letting both pass
        // this check.
        timestamps.push(parsedRequest.data.scheduledAt);
      } else if (SOCIAL_PUBLISH_UNRESOLVED_STATUSES.has(reservation.status)) {
        // An unscheduled action can still be approved and published at any
        // moment while unresolved: anchoring its reservation to createdAt
        // would let it age out of minGapMs/the rolling window purely by the
        // clock ticking, letting a new proposal claim the same slot while
        // the unresolved one could still land. Pin it to "now" so it keeps
        // blocking until it actually resolves (succeeds/fails/is rejected
        // or cancelled).
        timestamps.push(now);
      } else if (
        reservation.status === "succeeded" &&
        reservation.completedAt
      ) {
        // A succeeded publish reserves its actual completion instant, not the
        // moment it was proposed: an unscheduled proposal can sit in
        // pending_approval/approved for an arbitrary time before executing
        // (approval queues, scheduler delays), so createdAt could be far
        // enough in the past to look clear of minGapMs/windowMs while the
        // real publish only just landed, letting a new proposal silently
        // violate the frequency policy it's meant to enforce.
        timestamps.push(reservation.completedAt);
      } else {
        timestamps.push(reservation.createdAt);
      }
    }
    return timestamps;
  }

  private socialPublisherReservationStore(): SocialPublisherReservationStore {
    if (!this.socialPublisherReservations) {
      throw new Error("Social publisher reservations are not configured");
    }
    return this.socialPublisherReservations;
  }

  async proposeGooglePlayPublication(
    rawApplicationId: string,
    rawInput: GooglePlayPublicationProposalInput,
    actorId: string,
  ): Promise<ExternalAction> {
    if (!this.storeListings)
      throw new Error("Store listing publication is unavailable");
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = GooglePlayPublicationProposalInputSchema.parse(rawInput);
    const [application, connection, proposal, companyId] = await Promise.all([
      this.requireApplication(applicationId),
      this.integrationStore().get(applicationId, input.connectionId),
      this.storeListings.requireCurrentProposal(
        applicationId,
        input.proposalId,
      ),
      this.applications.companyId(applicationId),
    ]);
    if (!connection)
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    const packageName =
      application.configuration.packageIdentifiers.androidPackageName;
    const connectedPackage = safeGooglePlayPackage(connection.accountIdentity);
    if (
      application.status !== "active" ||
      !application.controls.externalActionsEnabled ||
      !application.controls.publishingEnabled ||
      !packageName ||
      application.configuration.stores.googlePlayPackage !== packageName ||
      proposal.platform !== "google_play" ||
      proposal.applicationId !== applicationId ||
      proposal.externalAppId !== packageName ||
      canonicalSha256(proposal.targetContent) !==
        proposal.targetContentSha256 ||
      connection.provider !== googlePlayMcpProvider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !companyId ||
      connection.companyId !== companyId ||
      !connection.enabled ||
      connection.health.status !== "healthy" ||
      !connection.secretRef ||
      connection.manifestRevision !== googlePlayMcpAdapterRevision ||
      connectedPackage !== packageName ||
      !connection.capabilities.includes(
        googlePlayListingPublicationCapability,
      ) ||
      !connection.grantedScopes.includes(googlePlayPublisherScope) ||
      !connection.grantedScopes.includes(googlePlayListingWriteScope) ||
      !connection.grantedScopes.includes(googlePlayEditCommitScope)
    )
      throw new IntegrationConnectionStateError(
        "Connection cannot publish application-scoped Google Play metadata",
      );
    const request = GooglePlayPublicationActionRequestSchema.parse({
      connectionId: connection.id,
      packageName,
      proposal,
      previewDiff: proposal.diff,
    });
    const requestSha256 = canonicalSha256(request);
    const now = new Date().toISOString();
    const action = parseCompanyDefinition<ExternalAction>("ExternalAction", {
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId: connection.companyId,
      applicationId,
      createdAt: now,
      createdBy: { kind: "human", id: actorId },
      traceId: randomUUID(),
      causationId: proposal.id,
      correlationId: proposal.id,
      provenance: [
        {
          kind: "human",
          source: "payload-dashboard",
          observedAt: now,
          contentSha256: requestSha256,
        },
      ],
      runId: null,
      capability: googlePlayListingPublicationCapability,
      riskClass: 2,
      status: "pending_approval",
      request,
      requestSha256,
      idempotencyKey: `google-play-publication:${connection.id}:${input.requestId}`,
      approvalId: randomUUID(),
      providerReference: null,
    });
    const stored = await this.externalActions.propose(action);
    await this.audit({
      eventType: "google_play.publication_proposed",
      message: "Google Play metadata publication proposed",
      companyId: connection.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId: stored.id,
        approvalId: stored.approvalId,
        connectionId: connection.id,
        proposalId: proposal.id,
        proposalContentSha256: proposal.targetContentSha256,
        requestSha256: stored.requestSha256,
      },
    });
    return stored;
  }

  async proposeGooglePlayReleaseSubmission(
    rawApplicationId: string,
    rawInput: GooglePlayReleaseSubmissionProposalInput,
    actorId: string,
  ): Promise<ExternalAction> {
    if (!this.releaseArtifacts) {
      throw new Error("Release artifact submission is unavailable");
    }
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input =
      GooglePlayReleaseSubmissionProposalInputSchema.parse(rawInput);
    const [
      application,
      connection,
      artifact,
      campaignSnapshot,
      companyId,
      existingActions,
    ] = await Promise.all([
      this.requireApplication(applicationId),
      this.integrationStore().get(applicationId, input.connectionId),
      this.releaseArtifacts.get(applicationId, input.artifactId),
      this.campaignStore().snapshot(applicationId),
      this.applications.companyId(applicationId),
      this.externalActions.list(applicationId),
    ]);
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    }
    if (!artifact) {
      throw new ReleaseArtifactNotFoundError("Release artifact was not found");
    }
    const campaign = campaignSnapshot.campaigns.find(
      (candidate) => candidate.id === input.campaignId,
    );
    if (!campaign) {
      throw new ReleaseArtifactNotFoundError("Release campaign was not found");
    }
    const packageName =
      application.configuration.packageIdentifiers.androidPackageName;
    const connectedPackage = safeGooglePlayPackage(connection.accountIdentity);
    const artifactHost = new URL(artifact.downloadUrl).hostname.toLowerCase();
    const readiness = evaluateReleaseCampaignReadiness({
      application: {
        id: application.id,
        status: application.status,
        controls: application.controls,
        stores: application.configuration.stores,
        packageIdentifiers: application.configuration.packageIdentifiers,
      },
      campaign,
      artifact,
    });
    if (
      !readiness.submission.ready ||
      artifact.platform !== "google_play" ||
      artifact.kind !== "aab" ||
      !packageName ||
      application.configuration.stores.googlePlayPackage !== packageName ||
      !application.configuration.releaseArtifacts.allowedDownloadHosts.includes(
        artifactHost,
      ) ||
      connection.provider !== googlePlayMcpProvider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !companyId ||
      connection.companyId !== companyId ||
      !connection.enabled ||
      connection.health.status !== "healthy" ||
      !connection.secretRef ||
      connection.manifestRevision !== googlePlayMcpAdapterRevision ||
      connectedPackage !== packageName ||
      !connection.capabilities.includes(
        googlePlayReleaseSubmissionCapability,
      ) ||
      !connection.grantedScopes.includes(googlePlayPublisherScope) ||
      !connection.grantedScopes.includes(googlePlayBundleUploadScope) ||
      !connection.grantedScopes.includes(googlePlayTrackWriteScope) ||
      !connection.grantedScopes.includes(googlePlayEditCommitScope)
    ) {
      throw new IntegrationConnectionStateError(
        "Connection cannot submit this application-scoped Google Play release",
      );
    }
    const request = GooglePlayReleaseSubmissionActionRequestSchema.parse({
      connectionId: connection.id,
      packageName,
      campaign,
      campaignSha256: canonicalSha256(campaign),
      artifact,
      artifactSha256: canonicalSha256(artifact),
      readiness,
      readinessSha256: canonicalSha256(readiness),
      track: input.track,
      releaseName:
        input.releaseName ?? `${artifact.version} (${artifact.build})`,
      releaseStatus: "draft",
    });
    const requestSha256 = canonicalSha256(request);
    const idempotencyKey = `google-play-release-submission:${connection.id}:${input.requestId}`;
    const duplicate = existingActions.find((candidate) => {
      if (
        candidate.capability !== googlePlayReleaseSubmissionCapability ||
        ![
          "pending_approval",
          "approved",
          "executing",
          "succeeded",
          "reconciling",
        ].includes(candidate.status)
      ) {
        return false;
      }
      const candidateRequest =
        GooglePlayReleaseSubmissionActionRequestSchema.safeParse(
          candidate.request,
        );
      return (
        candidateRequest.success &&
        candidateRequest.data.artifact.id === artifact.id
      );
    });
    if (duplicate) {
      if (
        duplicate.idempotencyKey === idempotencyKey &&
        duplicate.requestSha256 === requestSha256
      ) {
        return duplicate;
      }
      throw new IntegrationConnectionStateError(
        "This release artifact already has an active or completed submission",
      );
    }
    const observedAt = new Date().toISOString();
    const action = parseCompanyDefinition<ExternalAction>("ExternalAction", {
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId: connection.companyId,
      applicationId,
      createdAt: observedAt,
      createdBy: { kind: "human", id: actorId },
      traceId: randomUUID(),
      causationId: artifact.id,
      correlationId: campaign.id,
      provenance: [
        {
          kind: "human",
          source: "payload-dashboard",
          observedAt,
          contentSha256: requestSha256,
        },
      ],
      runId: null,
      capability: googlePlayReleaseSubmissionCapability,
      riskClass: 3,
      status: "pending_approval",
      request,
      requestSha256,
      idempotencyKey,
      approvalId: randomUUID(),
      providerReference: null,
    });
    const stored = await this.externalActions.propose(action);
    await this.audit({
      eventType: "google_play.release_submission_proposed",
      message: "Google Play draft release submission proposed",
      companyId: connection.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId: stored.id,
        approvalId: stored.approvalId,
        connectionId: connection.id,
        campaignId: campaign.id,
        artifactId: artifact.id,
        artifactRevision: artifact.revision,
        artifactSha256: artifact.sha256,
        track: request.track,
        requestSha256: stored.requestSha256,
      },
    });
    return stored;
  }

  async proposeGooglePlayOpenTesting(
    rawApplicationId: string,
    rawInput: GooglePlayOpenTestingProposalInput,
    actorId: string,
  ): Promise<ExternalAction> {
    if (!this.releaseArtifacts) {
      throw new Error("Release artifact promotion is unavailable");
    }
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = GooglePlayOpenTestingProposalInputSchema.parse(rawInput);
    const [
      application,
      connection,
      artifact,
      campaignSnapshot,
      companyId,
      existingActions,
    ] = await Promise.all([
      this.requireApplication(applicationId),
      this.integrationStore().get(applicationId, input.connectionId),
      this.releaseArtifacts.get(applicationId, input.artifactId),
      this.campaignStore().snapshot(applicationId),
      this.applications.companyId(applicationId),
      this.externalActions.list(applicationId),
    ]);
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    }
    if (!artifact) {
      throw new ReleaseArtifactNotFoundError("Release artifact was not found");
    }
    const campaign = campaignSnapshot.campaigns.find(
      (candidate) => candidate.id === input.campaignId,
    );
    if (!campaign) {
      throw new ReleaseArtifactNotFoundError("Release campaign was not found");
    }
    const sourceSubmission = existingActions.find((candidate) => {
      if (
        candidate.capability !== googlePlayReleaseSubmissionCapability ||
        candidate.status !== "succeeded" ||
        !candidate.providerReference
      ) {
        return false;
      }
      const sourceRequest =
        GooglePlayReleaseSubmissionActionRequestSchema.safeParse(
          candidate.request,
        );
      return (
        sourceRequest.success &&
        sourceRequest.data.artifact.id === artifact.id &&
        sourceRequest.data.artifactSha256 === canonicalSha256(artifact) &&
        sourceRequest.data.connectionId === connection.id
      );
    });
    if (!sourceSubmission?.providerReference) {
      throw new IntegrationConnectionStateError(
        "A reconciled Google Play draft submission is required before promotion",
      );
    }
    const sourceRequest = GooglePlayReleaseSubmissionActionRequestSchema.parse(
      sourceSubmission.request,
    );
    const providerPrefix = `${sourceRequest.packageName}:${sourceRequest.track}:`;
    const rawVersionCode = sourceSubmission.providerReference.startsWith(
      providerPrefix,
    )
      ? sourceSubmission.providerReference.slice(providerPrefix.length)
      : "";
    const versionCode = Number(rawVersionCode);
    if (
      !Number.isSafeInteger(versionCode) ||
      versionCode <= 0 ||
      String(versionCode) !== rawVersionCode ||
      Number(artifact.build) !== versionCode
    ) {
      throw new IntegrationConnectionStateError(
        "Source submission version code does not match the approved artifact",
      );
    }

    const packageName =
      application.configuration.packageIdentifiers.androidPackageName;
    const track =
      application.configuration.stores.googlePlayOpenTestingTrack ?? null;
    const connectedPackage = safeGooglePlayPackage(connection.accountIdentity);
    const readiness = evaluateReleaseCampaignReadiness({
      application: {
        id: application.id,
        status: application.status,
        controls: application.controls,
        stores: application.configuration.stores,
        packageIdentifiers: application.configuration.packageIdentifiers,
      },
      campaign,
      artifact,
    });
    if (
      !readiness.submission.ready ||
      artifact.platform !== "google_play" ||
      artifact.kind !== "aab" ||
      !packageName ||
      !track ||
      application.configuration.stores.googlePlayPackage !== packageName ||
      connection.provider !== googlePlayMcpProvider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !companyId ||
      connection.companyId !== companyId ||
      !connection.enabled ||
      connection.health.status !== "healthy" ||
      !connection.secretRef ||
      connection.manifestRevision !== googlePlayMcpAdapterRevision ||
      connectedPackage !== packageName ||
      !connection.capabilities.includes(
        googlePlayOpenTestingPromotionCapability,
      ) ||
      !connection.grantedScopes.includes(googlePlayPublisherScope) ||
      !connection.grantedScopes.includes(googlePlayTrackWriteScope) ||
      !connection.grantedScopes.includes(googlePlayEditCommitScope)
    ) {
      throw new IntegrationConnectionStateError(
        "Connection cannot promote this application-scoped Google Play release",
      );
    }

    const request = GooglePlayOpenTestingActionRequestSchema.parse({
      connectionId: connection.id,
      packageName,
      campaign,
      campaignSha256: canonicalSha256(campaign),
      artifact,
      artifactSha256: canonicalSha256(artifact),
      readiness,
      readinessSha256: canonicalSha256(readiness),
      sourceSubmission: {
        actionId: sourceSubmission.id,
        requestSha256: sourceSubmission.requestSha256,
        providerReference: sourceSubmission.providerReference,
        track: sourceRequest.track,
        versionCode,
      },
      track,
      releaseName:
        input.releaseName ?? `${artifact.version} (${artifact.build})`,
      releaseStatus: "completed",
      releaseNotes: input.releaseNotes,
      changesInReviewBehavior: input.allowInReviewReplacement
        ? "CANCEL_IN_REVIEW_AND_SUBMIT"
        : "ERROR_IF_IN_REVIEW",
    });
    const requestSha256 = canonicalSha256(request);
    const idempotencyKey = `google-play-open-testing:${connection.id}:${input.requestId}`;
    const duplicate = existingActions.find((candidate) => {
      if (
        candidate.capability !== googlePlayOpenTestingPromotionCapability ||
        ![
          "pending_approval",
          "approved",
          "executing",
          "succeeded",
          "reconciling",
        ].includes(candidate.status)
      ) {
        return false;
      }
      const candidateRequest =
        GooglePlayOpenTestingActionRequestSchema.safeParse(candidate.request);
      return (
        candidateRequest.success &&
        candidateRequest.data.artifact.id === artifact.id
      );
    });
    if (duplicate) {
      if (
        duplicate.idempotencyKey === idempotencyKey &&
        duplicate.requestSha256 === requestSha256
      ) {
        return duplicate;
      }
      throw new IntegrationConnectionStateError(
        "This release artifact already has an active or completed open-testing promotion",
      );
    }

    const observedAt = new Date().toISOString();
    const action = parseCompanyDefinition<ExternalAction>("ExternalAction", {
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId: connection.companyId,
      applicationId,
      createdAt: observedAt,
      createdBy: { kind: "human", id: actorId },
      traceId: randomUUID(),
      causationId: sourceSubmission.id,
      correlationId: campaign.id,
      provenance: [
        {
          kind: "human",
          source: "payload-dashboard",
          observedAt,
          contentSha256: requestSha256,
        },
      ],
      runId: null,
      capability: googlePlayOpenTestingPromotionCapability,
      riskClass: 3,
      status: "pending_approval",
      request,
      requestSha256,
      idempotencyKey,
      approvalId: randomUUID(),
      providerReference: null,
    });
    const stored = await this.externalActions.propose(action);
    await this.audit({
      eventType: "google_play.open_testing_proposed",
      message: "Google Play open-testing promotion proposed",
      companyId: connection.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId: stored.id,
        approvalId: stored.approvalId,
        connectionId: connection.id,
        campaignId: campaign.id,
        artifactId: artifact.id,
        sourceSubmissionActionId: sourceSubmission.id,
        versionCode,
        track,
        changesInReviewBehavior: request.changesInReviewBehavior,
        requestSha256: stored.requestSha256,
      },
    });
    return stored;
  }

  async observeGooglePlayReleaseLifecycle(
    rawApplicationId: string,
    rawInput: GooglePlayReleaseLifecycleObservationRequest,
    actorId: string,
  ) {
    if (!this.runControl) throw new Error("Run control is unavailable");
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input =
      GooglePlayReleaseLifecycleObservationRequestSchema.parse(rawInput);
    const application = await this.requireApplication(applicationId);
    if (application.status !== "active") {
      throw new RunScheduleStateError(
        "Only active applications can observe release lifecycle",
      );
    }
    const actions = await this.externalActions.list(applicationId);
    const promotion = actions.find(
      (candidate) => candidate.id === input.promotionActionId,
    );
    const promotionRequest = GooglePlayOpenTestingActionRequestSchema.safeParse(
      promotion?.request,
    );
    if (!promotion) {
      throw new IntegrationConnectionStateError(
        "Release lifecycle requires an exact reconciled open-testing promotion",
      );
    }
    if (
      promotion.status !== "succeeded" ||
      promotion.capability !== googlePlayOpenTestingPromotionCapability ||
      promotion.requestSha256 !== input.promotionRequestSha256 ||
      !promotionRequest.success ||
      promotionRequest.data.connectionId !== input.connectionId ||
      canonicalSha256(promotionRequest.data) !== promotion.requestSha256
    ) {
      throw new IntegrationConnectionStateError(
        "Release lifecycle requires an exact reconciled open-testing promotion",
      );
    }
    const runInput = GooglePlayReleaseLifecycleCollectionInputSchema.parse({
      connectionId: input.connectionId,
      promotionActionId: input.promotionActionId,
      promotionRequestSha256: input.promotionRequestSha256,
    });
    const run = await this.runControl.create({
      companyId: promotion.companyId,
      applicationId,
      role: "aso-release-manager",
      capability: googlePlayReleaseLifecycleCollectionCapability,
      input: runInput,
      recipient: "worker",
      idempotencyKey: `google-play-lifecycle:${input.requestId}`,
      requestedBy: { kind: "human", id: actorId },
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
      parentRunId: null,
      deadline: null,
    });
    await this.audit({
      eventType: "google_play.release_lifecycle_queued",
      message: "Google Play release lifecycle observation queued",
      companyId: promotion.companyId,
      applicationId,
      runId: run.id,
      actor: { kind: "human", id: actorId },
      metadata: {
        connectionId: input.connectionId,
        promotionActionId: input.promotionActionId,
        promotionRequestSha256: input.promotionRequestSha256,
      },
    });
    return run;
  }

  private async requireAuthorizedAppMarketConnection(
    applicationId: string,
    connectionId: string,
  ): Promise<IntegrationConnection> {
    const connection = await this.integrationStore().get(
      applicationId,
      connectionId,
    );
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    }
    if (
      connection.provider !== appMarketProvider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !connection.enabled ||
      connection.health.status !== "healthy" ||
      connection.secretRef !== null ||
      connection.accountIdentity !== appMarketAccountIdentity ||
      connection.manifestRevision !== appMarketAdapterRevision ||
      !connection.capabilities.includes(appMarketCollectionCapability) ||
      !connection.grantedScopes.includes(appMarketReadScope)
    ) {
      throw new IntegrationConnectionStateError(
        "Connection cannot collect application-scoped public app-market evidence",
      );
    }
    return connection;
  }

  private integrationStore(): IntegrationConnectionStore {
    if (!this.integrationConnections)
      throw new Error("Integration connections are unavailable");
    return this.integrationConnections;
  }

  private supportEventStore(): SupportEventStore {
    if (!this.supportEvents)
      throw new Error("Support event ingestion is unavailable");
    return this.supportEvents;
  }

  private async memoryCommand(
    operation: "status" | "retry" | "rebuild",
    applicationId: string,
    actorId: string,
  ): Promise<unknown> {
    if (!this.memoryProjections)
      throw new Error("Memory projection operations are unavailable");
    const result = await this.memoryProjections[operation](applicationId);
    await this.audit({
      eventType: `memory.projection.${operation}`,
      message: `Memory projection ${operation} completed`,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { result },
    });
    return result;
  }

  async createApplication(
    rawInput: Parameters<ApplicationStore["create"]>[0],
    actorId: string,
  ): Promise<OperatorApplication> {
    const input = CreateApplicationRequestSchema.parse(rawInput);
    const application = await this.applications.create(input);
    await this.audit({
      eventType: "application.created",
      message: `Application ${application.slug} was created`,
      applicationId: application.id,
      actor: { kind: "human", id: actorId },
      metadata: { slug: application.slug, name: application.name },
    });
    return application;
  }

  async updateConfiguration(
    rawApplicationId: string,
    rawConfiguration: ApplicationConfiguration,
    actorId: string,
  ): Promise<ApplicationConfiguration> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const { configuration } = UpdateApplicationConfigurationRequestSchema.parse(
      { configuration: rawConfiguration },
    );
    const updated = await this.applications.updateConfiguration(
      applicationId,
      configuration,
    );
    if (!updated) throw missingApplication(applicationId);
    await this.audit({
      eventType: "application.configuration.updated",
      message: "Application configuration was updated",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { configuredKeys: Object.keys(configuration).sort() },
    });
    return updated;
  }

  async updateControls(
    rawApplicationId: string,
    rawPatch: Parameters<ApplicationStore["updateControls"]>[1],
    actorId: string,
  ): Promise<ApplicationControls> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const patch = ApplicationControlsPatchSchema.parse(rawPatch);
    const updated = await this.applications.updateControls(
      applicationId,
      patch,
      actorId,
    );
    if (!updated) throw missingApplication(applicationId);
    await this.audit({
      eventType: "application.controls.updated",
      message: "Application execution controls were updated",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { patch },
    });
    return updated;
  }

  async updateBudgetLimit(
    rawApplicationId: string,
    rawInput: { monthlyLimitMicros: MoneyMicros },
    actorId: string,
  ): Promise<MoneyMicros> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const { monthlyLimitMicros } = ApplicationBudgetPatchSchema.parse(rawInput);
    const updated = await this.applications.updateBudgetLimit(
      applicationId,
      monthlyLimitMicros,
    );
    if (!updated) throw missingApplication(applicationId);
    await this.audit({
      eventType: "application.budget_limit.updated",
      message: "Application monthly spending ceiling was updated",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { monthlyLimitMicros: updated },
    });
    return updated;
  }

  async transitionApplicationLifecycle(
    rawApplicationId: string,
    rawAction: ApplicationLifecycleAction,
    actorId: string,
  ): Promise<OperatorApplication> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const { action } = ApplicationLifecycleTransitionRequestSchema.parse({
      action: rawAction,
    });
    const application = await this.applications.transitionLifecycle(
      applicationId,
      action,
    );
    if (!application) throw missingApplication(applicationId);
    await this.audit({
      eventType: `application.lifecycle.${action}`,
      message: `Application lifecycle action ${action} completed`,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { action, status: application.status },
    });
    return application;
  }

  async resolveAssetApproval(
    rawApplicationId: string,
    approvalId: string,
    rawResolution: {
      status: "approved" | "rejected";
      reason?: string | null | undefined;
    },
    actorId: string,
  ): Promise<Approval> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const resolution = ApprovalResolutionSchema.parse(rawResolution);
    const resolved = await this.assetApprovals.resolve(
      applicationId,
      approvalId,
      resolution.status,
      actorId,
      resolution.reason ?? null,
    );
    await this.audit({
      eventType: `approval.${resolution.status}`,
      message: `Approval was ${resolution.status}`,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        approvalId,
        assetId: resolved.assetId,
        reason: resolution.reason ?? null,
      },
    });
    return resolved;
  }

  async resolveExternalAction(
    rawApplicationId: string,
    actionId: string,
    rawResolution: {
      status: "approved" | "rejected";
      reason?: string | null | undefined;
    },
    actorId: string,
  ): Promise<ExternalAction> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const resolution = ApprovalResolutionSchema.parse(rawResolution);
    const action = await this.externalActions.resolve(
      applicationId,
      actionId,
      resolution.status,
      actorId,
      resolution.reason ?? null,
    );
    await this.audit({
      eventType: `external_action.${resolution.status}`,
      message: `External action ${resolution.status}`,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId,
        requestSha256: action.requestSha256,
        reason: resolution.reason ?? null,
      },
    });
    return action;
  }

  async reviewAsset(
    rawApplicationId: string,
    rawAssetId: string,
    rawRequest: AssetReviewRequest,
    reviewerId: string,
  ): Promise<AssetReview> {
    if (!this.assetReviews) {
      throw new Error("Asset review store is not configured");
    }
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const assetId = z.uuid().parse(rawAssetId);
    const request = AssetReviewRequestSchema.parse(rawRequest);
    const context = await this.assetReviews.loadContext(applicationId, assetId);
    if (!context) {
      throw new AssetReviewNotFoundError(
        "Asset does not exist in the requested application",
      );
    }
    const subject = {
      channel: context.asset.channel,
      locale: request.locale,
      title: context.asset.title,
      content: context.asset.content,
      callToAction: context.asset.callToAction,
      risk: context.asset.risk,
    } as const;
    const citations = contentEvidenceCitations(subject);
    const knownEvidenceIds = await this.assetReviews.knownEvidenceIds(
      applicationId,
      citations,
    );
    const evaluation = evaluateContentReview({
      policy: context.configuration.contentReviewPolicy,
      subject,
      knownEvidenceIds,
    });
    const review = await this.assetReviews.record({
      applicationId,
      assetId,
      request,
      reviewerId,
      policy: evaluation.policy,
      policyRevision: evaluation.policyRevision,
      verdict: evaluation.verdict,
      issues: evaluation.issues,
      requiredReviewers: evaluation.requiredReviewers,
      expectedContentSha256: context.asset.contentSha256,
    });
    await this.audit({
      eventType: "asset.review.recorded",
      message: `Asset review ${review.verdict}`,
      applicationId,
      actor: { kind: "human", id: reviewerId },
      metadata: {
        assetId,
        reviewId: review.id,
        requestId: request.requestId,
        contentSha256: review.contentSha256,
        policyRevision: review.policyRevision,
        verdict: review.verdict,
        issueFingerprints: review.issues.map(({ fingerprint }) => fingerprint),
        approvalReady: review.approvalReady,
      },
    });
    return review;
  }

  async queueAssetQualityReview(
    rawApplicationId: string,
    rawAssetId: string,
    rawRequest: AssetReviewRequest,
    actorId: string,
  ): Promise<Run> {
    if (!this.assetReviews || !this.runControl) {
      throw new Error("Model asset reviews are not configured");
    }
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const assetId = z.uuid().parse(rawAssetId);
    const request = AssetReviewRequestSchema.parse(rawRequest);
    const application = await this.requireApplication(applicationId);
    if (application.status !== "active") {
      throw new AssetReviewConflictError(
        "Model content review requires an active application",
      );
    }
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);
    const context = await this.assetReviews.loadContext(applicationId, assetId);
    if (!context) {
      throw new AssetReviewNotFoundError(
        "Asset does not exist in the requested application",
      );
    }
    const subject = {
      channel: context.asset.channel,
      locale: request.locale,
      title: context.asset.title,
      content: context.asset.content,
      callToAction: context.asset.callToAction,
      risk: context.asset.risk,
    } as const;
    const citations = contentEvidenceCitations(subject);
    const knownEvidenceIds = await this.assetReviews.knownEvidenceIds(
      applicationId,
      citations,
    );
    const evaluation = evaluateContentReview({
      policy: context.configuration.contentReviewPolicy,
      subject,
      knownEvidenceIds,
    });
    if (evaluation.verdict !== "passed") {
      throw new AssetReviewConflictError(
        "Deterministic content review must pass before model critique",
      );
    }
    const modelEvidenceIds = await this.assetReviews.modelEvidenceIds(
      applicationId,
      evaluation.citedEvidenceIds,
    );
    if (evaluation.citedEvidenceIds.some((id) => !modelEvidenceIds.has(id))) {
      throw new AssetReviewConflictError(
        "Content cites evidence that is not available to the model reviewer",
      );
    }
    const role =
      marketingRolePackRegistry.requireCapability("marketing.quality");
    const run = await this.runControl.create({
      companyId,
      applicationId,
      role: role.id,
      roleRevision: role.revision,
      capability: "marketing.quality",
      input: {
        requestId: request.requestId,
        assetId,
        contentSha256: context.asset.contentSha256,
        policyRevision: evaluation.policyRevision,
        locale: request.locale,
        policy: evaluation.policy,
        asset: {
          channel: context.asset.channel,
          title: context.asset.title,
          content: context.asset.content,
          callToAction: context.asset.callToAction,
          risk: context.asset.risk,
        },
        deterministicIssues: evaluation.issues,
        evidenceIds: evaluation.citedEvidenceIds,
      },
      recipient: "worker",
      idempotencyKey: `asset-quality:${assetId}:${request.requestId}`,
      requestedBy: { kind: "human", id: actorId },
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
      parentRunId: null,
      deadline: null,
    });
    await this.audit({
      eventType: "asset.model_review.queued",
      message: "Independent model content review queued",
      companyId,
      applicationId,
      runId: run.id,
      actor: { kind: "human", id: actorId },
      metadata: {
        assetId,
        requestId: request.requestId,
        contentSha256: context.asset.contentSha256,
        policyRevision: evaluation.policyRevision,
        evidenceIds: evaluation.citedEvidenceIds,
        roleRevision: role.revision,
      },
    });
    return run;
  }

  async listSocialExportPackages(
    rawApplicationId: string,
    rawCampaignId: string,
  ): Promise<readonly SocialExportPackage[]> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const campaignId = CampaignIdSchema.parse(rawCampaignId);
    return this.socialExportStore().listByCampaign(applicationId, campaignId);
  }

  async createSocialExportPackage(
    rawApplicationId: string,
    rawRequest: unknown,
    actorId: string,
  ): Promise<SocialExportPackageRevision> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const request = SocialExportPackageRequestSchema.parse(rawRequest);
    const revision = await this.socialExportStore().create(
      applicationId,
      request,
      actorId,
    );
    await this.audit({
      eventType: "social_export.revision_created",
      message: "Social export package revision created",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        packageId: revision.packageId,
        revision: revision.revision,
        campaignId: revision.campaignId,
        deliverableId: revision.deliverableId,
        constraintPackKey: revision.constraintPack.key,
        constraintPackRevision: revision.constraintPack.revision,
        sha256: revision.sha256,
        requestId: request.requestId,
      },
    });
    return revision;
  }

  async archiveSocialPublication(
    rawApplicationId: string,
    packageId: string,
    revision: number,
    rawRequest: unknown,
    actorId: string,
  ): Promise<SocialManualPublication> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const request = SocialManualPublicationRequestSchema.parse(rawRequest);
    const publication = await this.socialExportStore().archiveManualPublication(
      applicationId,
      packageId,
      revision,
      request,
      actorId,
    );
    await this.audit({
      eventType: "social_export.manual_publication_archived",
      message: "Manual publication archived against an exact package revision",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        packageId: publication.packageId,
        revision: publication.revision,
        packageSha256: publication.packageSha256,
        evidenceId: publication.evidenceId,
        requestId: request.requestId,
      },
    });
    return publication;
  }

  private socialExportStore(): SocialExportStore {
    if (!this.socialExports) {
      throw new Error("Social export packages are unavailable");
    }
    return this.socialExports;
  }

  async evaluateLifecycleAudienceDryRun(
    rawApplicationId: string,
    rawRequest: LifecycleAudienceDryRunRequest,
    actorId: string,
  ): Promise<LifecycleAudienceDryRunResult> {
    if (!this.lifecycleEngagementEvidence) {
      throw new Error("Lifecycle engagement evidence store is not configured");
    }
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    await this.requireApplication(applicationId);
    const request = LifecycleAudienceDryRunRequestSchema.parse(rawRequest);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);

    const connection = await this.integrationStore().get(
      applicationId,
      request.journey.connectionId,
    );
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        `Integration connection ${request.journey.connectionId} was not found for application ${applicationId}`,
      );
    }

    const evidenceId = deriveIdempotentEvidenceId(
      applicationId,
      request.idempotencyKey,
    );
    const existing = await this.lifecycleEngagementEvidence.get(
      applicationId,
      evidenceId,
    );
    if (existing) {
      const existingContent =
        LifecycleAudienceDryRunEvidenceContentSchema.parse(existing.content);
      const requestDigest = canonicalSha256({
        journey: request.journey,
        dryRun: request.dryRun,
      });
      const existingDigest = canonicalSha256({
        journey: existingContent.journey,
        dryRun: existingContent.dryRun,
      });
      if (requestDigest !== existingDigest) {
        throw new EvidenceIdempotencyConflictError(
          `Lifecycle audience dry run ${evidenceId} already exists with different content`,
        );
      }
      return { evidenceId: existing.id, decision: existingContent.decision };
    }

    const evaluatedAt = new Date().toISOString();
    const baseDecision = evaluateLifecycleDryRun(
      request.journey,
      request.dryRun,
      evaluatedAt,
    );
    const issues: LifecycleDryRunIssue[] = [...baseDecision.issues];
    if (!connection.enabled) {
      issues.push({
        code: "connection.disabled",
        path: "journey.connectionId",
        message: "Integration connection is disabled",
      });
    }
    if (!connection.capabilities.includes(lifecycleEngagementCapability)) {
      issues.push({
        code: "connection.capability_missing",
        path: "journey.connectionId",
        message:
          "Integration connection lacks the lifecycle engagement capability",
      });
    }
    if (connection.health.status === "under_scoped") {
      issues.push({
        code: "connection.under_scoped",
        path: "journey.connectionId",
        message: "Integration connection is under-scoped",
      });
    }
    const decision = finalizeLifecycleDryRunDecision(request.dryRun, issues);

    const connectionUsable =
      connection.enabled &&
      connection.capabilities.includes(lifecycleEngagementCapability) &&
      connection.health.status !== "under_scoped";
    if (!connectionUsable) {
      await this.audit({
        eventType: "lifecycle.audience_dry_run.blocked",
        message: "Lifecycle audience dry run blocked by connection state",
        companyId,
        applicationId,
        actor: { kind: "human", id: actorId },
        metadata: {
          journeyKey: request.journey.journeyKey,
          revision: request.journey.revision,
          connectionId: request.journey.connectionId,
          idempotencyKey: request.idempotencyKey,
          selected: decision.selected,
          excluded: decision.excluded,
          ready: decision.ready,
        },
      });
      return { evidenceId: null, decision };
    }

    const content = buildLifecycleAudienceDryRunEvidenceContent({
      journey: request.journey,
      dryRun: request.dryRun,
      decision,
    });
    const contentSha256 = canonicalSha256(content);
    const now = new Date().toISOString();
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: now,
      createdBy: { kind: "human", id: actorId },
      traceId: request.traceId ?? randomUUID(),
      causationId: request.causationId ?? null,
      correlationId: request.correlationId ?? null,
      provenance: [
        {
          kind: "human",
          source: "operator-api",
          observedAt: now,
          contentSha256,
          revision: String(request.journey.revision),
        },
      ],
      source: "lifecycle:audience_dry_run",
      observedAt: now,
      content,
      contentSha256,
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });

    const stored = await this.lifecycleEngagementEvidence.record(evidence);

    await this.audit({
      eventType: "lifecycle.audience_dry_run.recorded",
      message: "Lifecycle audience dry run recorded",
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        journeyKey: request.journey.journeyKey,
        revision: request.journey.revision,
        connectionId: request.journey.connectionId,
        evidenceId: stored.id,
        idempotencyKey: request.idempotencyKey,
        selected: decision.selected,
        excluded: decision.excluded,
        ready: decision.ready,
      },
    });

    return { evidenceId: stored.id, decision };
  }

  async evaluateDeliveryGateReport(
    rawApplicationId: string,
    rawRequest: DeliveryGateEvaluationRequest,
    actorId: string,
  ): Promise<DeliveryGateEvaluationResult> {
    if (!this.deliveryGateEvidence) {
      throw new Error("Delivery gate evidence store is not configured");
    }
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    await this.requireApplication(applicationId);
    const { report, policy } =
      DeliveryGateEvaluationRequestSchema.parse(rawRequest);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);

    const evidenceId = deriveIdempotentEvidenceId(
      applicationId,
      report.requestId,
    );
    const existing = await this.deliveryGateEvidence.get(
      applicationId,
      evidenceId,
    );
    if (existing) {
      const existingContent = DeliveryGateEvidenceContentSchema.parse(
        existing.content,
      );
      if (
        canonicalSha256(report) !== existingContent.decision.reportDigest ||
        canonicalSha256(policy) !== existingContent.decision.policyDigest
      ) {
        throw new EvidenceIdempotencyConflictError(
          `Delivery gate evaluation ${evidenceId} already exists with different content`,
        );
      }
      return {
        evidenceId: EvidenceIdSchema.parse(existing.id),
        decision: existingContent.decision,
      };
    }

    const baseline = await this.hydrateDeliveryGateBaseline(
      applicationId,
      policy.baselineEvidenceId,
    );

    const evaluatedAt = new Date().toISOString();
    const decision = evaluateDeliveryGate(
      report,
      policy,
      baseline,
      evaluatedAt,
    );

    const content = buildDeliveryGateEvidenceContent({
      applicationId,
      requestId: report.requestId,
      report,
      baseline,
      decision,
    });
    const contentSha256 = canonicalSha256(content);
    const now = new Date().toISOString();
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: now,
      createdBy: { kind: "human", id: actorId },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [
        {
          kind: "human",
          source: "operator-api",
          observedAt: now,
          contentSha256,
          revision: String(policy.revision),
        },
      ],
      source: "engineering:delivery_gate",
      observedAt: now,
      content,
      contentSha256,
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });

    let stored: Evidence;
    try {
      stored = await this.deliveryGateEvidence.record(evidence);
    } catch (error) {
      if (!(error instanceof EvidenceIdempotencyConflictError)) throw error;
      // A concurrent identical request may have stored non-deterministic
      // fields (evaluatedAt) differently, so the store's content-digest
      // idempotency guard would not match even though the decision is
      // equivalent. Re-read and compare on the deterministic report/policy
      // digests before surfacing the conflict.
      const raced = await this.deliveryGateEvidence.get(
        applicationId,
        evidenceId,
      );
      const racedContent = raced
        ? DeliveryGateEvidenceContentSchema.safeParse(raced.content)
        : null;
      if (
        raced &&
        racedContent?.success &&
        racedContent.data.decision.reportDigest === decision.reportDigest &&
        racedContent.data.decision.policyDigest === decision.policyDigest
      ) {
        return {
          evidenceId: EvidenceIdSchema.parse(raced.id),
          decision: racedContent.data.decision,
        };
      }
      throw error;
    }

    await this.audit({
      eventType: "engineering.delivery_gate.recorded",
      message: "Delivery gate evaluation recorded",
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        requestId: report.requestId,
        commitSha: report.commitSha,
        policyKey: policy.policyKey,
        policyRevision: policy.revision,
        evidenceId: stored.id,
        status: decision.status,
      },
    });

    return { evidenceId: EvidenceIdSchema.parse(stored.id), decision };
  }

  async getDeliveryGateEvaluation(
    rawApplicationId: string,
    rawEvidenceId: string,
  ): Promise<DeliveryGateEvaluationResult | null> {
    if (!this.deliveryGateEvidence) {
      throw new Error("Delivery gate evidence store is not configured");
    }
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    await this.requireApplication(applicationId);
    const evidenceId = EvidenceIdSchema.parse(rawEvidenceId);
    const evidence = await this.deliveryGateEvidence.get(
      applicationId,
      evidenceId,
    );
    if (evidence?.source !== "engineering:delivery_gate") {
      return null;
    }
    const content = DeliveryGateEvidenceContentSchema.safeParse(
      evidence.content,
    );
    if (!content.success) return null;
    return {
      evidenceId: EvidenceIdSchema.parse(evidence.id),
      decision: content.data.decision,
    };
  }

  private async hydrateDeliveryGateBaseline(
    applicationId: string,
    baselineEvidenceId: string | null,
  ): Promise<DeliveryGateBaseline | null> {
    if (baselineEvidenceId === null) return null;
    if (!this.deliveryGateEvidence) return null;
    const baselineEvidence = await this.deliveryGateEvidence.get(
      applicationId,
      baselineEvidenceId,
    );
    if (baselineEvidence?.source !== "engineering:delivery_gate") {
      return null;
    }
    const parsed = DeliveryGateEvidenceContentSchema.safeParse(
      baselineEvidence.content,
    );
    if (!parsed.success) return null;
    return {
      evidenceId: EvidenceIdSchema.parse(baselineEvidence.id),
      contentSha256: baselineEvidence.contentSha256,
      findingFingerprints: parsed.data.findingFingerprints,
    };
  }
}

function missingApplication(applicationId: string): ApplicationNotFoundError {
  return new ApplicationNotFoundError(`Application ${applicationId} not found`);
}

function safeGooglePlayPackage(accountIdentity: string): string | null {
  try {
    return parseGooglePlayAccountIdentity(accountIdentity).packageName;
  } catch {
    return null;
  }
}

function assertKnownCapability(capability: string): void {
  z.enum(knownCapabilities).parse(capability);
}

function assertSameAppMarketSchedule(
  existing: RunSchedule,
  expected: RunScheduleInput,
): void {
  if (
    !appMarketScanScheduleNames.includes(
      existing.name as (typeof appMarketScanScheduleNames)[number],
    ) ||
    canonicalJson(existing.template) !== canonicalJson(expected.template)
  ) {
    throw new RunScheduleStateError(
      `Schedule ${existing.name} already exists with different configuration`,
    );
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}
