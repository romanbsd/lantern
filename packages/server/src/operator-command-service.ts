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
  GooglePlayReleaseLifecycleEvidenceContentSchema,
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
  LifecycleDeliveryActionRequestSchema,
  LifecycleDeliveryProposalInputSchema,
  lifecycleDeliveryCapability,
  lifecycleDeliveryOperationKey,
  lifecycleDeliveryPauseCapability,
  type LifecycleDeliveryActionRequest,
  type LifecycleDeliveryIssue,
  type LifecycleDeliveryPreview,
  type LifecycleDeliveryProposalInput,
  DeliveryGateEvaluationRequestSchema,
  DeliveryGateEvidenceContentSchema,
  EvidenceIdSchema,
  type DeliveryGateBaseline,
  type DeliveryGateEvaluationRequest,
  type DeliveryGateEvaluationResult,
  CreateReleaseTrainRequestSchema,
  ReleaseTrainCommandRequestSchema,
  ReleaseTrainEligibilitySchema,
  ReleaseTrainGuardrailSampleEvidenceContentSchema,
  ReleaseTrainIdSchema,
  ReleaseTrainObservationRequestSchema,
  RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
  ReleaseTrainRollbackAuthorizationSchema,
  RecordReleaseTrainGuardrailSampleRequestSchema,
  RecordReleaseTrainGuardrailSampleResultSchema,
  RequestReleaseTrainRollbackAuthorizationRequestSchema,
  type CreateReleaseTrainRequest,
  type RecordReleaseTrainGuardrailSampleRequest,
  type RecordReleaseTrainGuardrailSampleResult,
  type RequestReleaseTrainRollbackAuthorizationRequest,
  type RequestReleaseTrainRollbackAuthorizationResult,
  type ReleaseArtifact,
  type ReleaseTrain,
  type ReleaseTrainCommandRequest,
  type ReleaseTrainCommandResult,
  type ReleaseTrainDetail,
  type ReleaseTrainEligibility,
  type ReleaseTrainIssue,
  type ReleaseTrainObservation,
  type ReleaseTrainObservationRequest,
  type ReleaseTrainObservationResult,
  type ReleaseTrainProviderState,
  type ReleaseTrainRollbackApproval,
  type ReleaseTrainRolloutStage,
  LifecycleMeasurementEvidenceContentSchema,
  LifecycleMeasurementPlanRecordRequestSchema,
  LifecycleMeasurementPlanRecordResultSchema,
  LifecycleMeasurementPortfolioSchema,
  LifecycleMeasurementResultIngestRequestSchema,
  LIFECYCLE_MEASUREMENT_EVIDENCE_SOURCE,
  type LifecycleMeasurementPlanRecordRequest,
  type LifecycleMeasurementPlanRecordResult,
  type LifecycleMeasurementPortfolio,
  type LifecycleMeasurementResult,
  type LifecycleMeasurementResultIngestRequest,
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
  ReleaseTrainConflictError,
  ReleaseTrainNotFoundError,
  ReleaseTrainPolicyError,
  type ReleaseTrainArtifactBinding,
  type ReleaseTrainGuardrailEvidenceGuard,
  type ReleaseTrainProviderEvidenceGuard,
  type ReleaseTrainStore,
  type PostgresEvidenceStore,
  type LifecycleDeliveryStore,
  type LifecycleJourneyRevision,
  type LifecycleMeasurementStore,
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
  buildLifecycleDeliveryActionRequest,
  buildLifecycleMeasurementEvidenceContent,
  canonicalJson,
  lifecycleMeasurementPlanSha256,
  assessReleaseTrainObservation,
  DEFAULT_SOCIAL_PUBLISH_FREQUENCY_POLICY,
  DELIVERY_GATE_EVIDENCE_SOURCE,
  evaluateDeliveryGate,
  evaluateLifecycleDeliveryPreview,
  evaluateLifecycleDryRun,
  evaluateLifecycleMeasurement,
  evaluateReleaseCampaignReadiness,
  evaluateReleaseTrainEligibility,
  evaluateReleaseTrainReconciliation,
  evaluateReleaseTrainResume,
  evaluateSocialPublishFrequency,
  finalizeLifecycleDryRunDecision,
  isReleaseTrainApprovalStatus,
  isReleaseTrainDispatchedStatus,
  isReleaseTrainObservationFresh,
  RELEASE_TRAIN_GUARDRAIL_SAMPLE_SOURCE,
  RELEASE_TRAIN_PROVIDER_OBSERVATION_SOURCE,
  releaseTrainActionAllowed,
  releaseTrainFinalStageKey,
  releaseTrainProviderStateFromLifecycle,
  releaseTrainStageEnteredAt,
  releaseTrainStageKeyEnteredAt,
  releaseTrainStateEnteredAt,
  selectReleaseTrainResumeObservation,
  socialConstraintPack,
  socialScheduleBeforeDeliverableDue,
  socialScheduleOutsideCampaignWindow,
  validateScheduleInput,
  type ReleaseTrainEligibilityGate,
  type ReleaseTrainRecordedObservation,
  type LifecycleDeliveryAudienceState,
  type LifecycleDeliveryConnectionState,
  type LifecycleMeasurementJourneyState,
  type LifecycleMeasurementSourceState,
} from "@lantern/core";
import {
  contentEvidenceCitations,
  evaluateContentReview,
} from "@lantern/product-policies";
import { z } from "zod";
import type { Sql, TransactionSql } from "postgres";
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
    /**
     * Runs inside the proposal's transaction, before the row is written, so a
     * state the caller checked cannot change between its check and the
     * proposal becoming durable. Throwing refuses the proposal.
     */
    guard?: (transaction: Sql) => Promise<void>,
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
    onResolved?: (
      transaction: TransactionSql,
      action: ExternalAction,
      status: "approved" | "rejected",
    ) => Promise<void>,
  ): Promise<ExternalAction>;
}

/**
 * Namespace the plan-recording request id is derived from. It is deliberately
 * not an evidence source: a plan revision is a prediction, and predictions are
 * not evidence.
 */
const LIFECYCLE_MEASUREMENT_PLAN_REQUEST_NAMESPACE =
  "lifecycle.measurement.plan";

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
    private readonly lifecycleDelivery?: LifecycleDeliveryStore,
    private readonly releaseTrains?: ReleaseTrainStore,
    /**
     * Immutable records a release-train observation may cite: the adapter's
     * provider release observation and the guardrail metric samples. The
     * `record` half is the sanctioned writer of guardrail samples, which are
     * reserved to this path rather than the generic evidence endpoint.
     */
    private readonly releaseTrainEvidence?: Pick<
      PostgresEvidenceStore,
      "get" | "getNewestReleaseObservation" | "record"
    >,
    private readonly socialPublisherReservations?: SocialPublisherReservationStore,
    private readonly lifecycleMeasurement?: LifecycleMeasurementStore,
    /** Read half only: the measurement store writes its own evidence in-transaction. */
    private readonly lifecycleMeasurementEvidence?: Pick<
      PostgresEvidenceStore,
      "get"
    >,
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
        externalAccountRef: createHash("sha256")
          .update(endpoint.externalAccountId)
          .digest("hex")
          .slice(0, 12),
        externalEndpointRef: createHash("sha256")
          .update(endpoint.externalEndpointId)
          .digest("hex")
          .slice(0, 12),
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
    const existing = (await this.externalActions.list(applicationId)).find(
      (candidate) => candidate.id === actionId,
    );
    const lifecycleRequest = existing
      ? LifecycleDeliveryActionRequestSchema.safeParse(existing.request)
      : null;
    const approvedRequest = lifecycleRequest?.success
      ? lifecycleRequest.data
      : null;
    const lifecycleDeliveryStore = this.lifecycleDelivery;
    let onResolved:
      | ((
          transaction: TransactionSql,
          action: ExternalAction,
          status: "approved" | "rejected",
        ) => Promise<void>)
      | undefined;
    if (
      existing?.status === "pending_approval" &&
      (existing.capability === lifecycleDeliveryCapability ||
        existing.capability === lifecycleDeliveryPauseCapability) &&
      approvedRequest &&
      lifecycleDeliveryStore
    ) {
      const request = approvedRequest;
      const store = lifecycleDeliveryStore;
      // A rejected command frees its claim in the same transaction as the
      // resolution; approved revisions are established only after the provider
      // mutation succeeds.
      onResolved = async (transaction, resolved, status) => {
        if (status === "approved") return;
        await store.releaseCommandInTransaction(transaction, {
          applicationId,
          connectionId: request.connectionId,
          journeyKey: request.journey.journeyKey,
          revision: request.journey.revision,
          commandKind: request.kind,
          operationKey: lifecycleDeliveryOperationKey(request.command),
          idempotencyKey: resolved.idempotencyKey,
          requestSha256: resolved.requestSha256,
        });
      };
    }
    const action = await this.externalActions.resolve(
      applicationId,
      actionId,
      resolution.status,
      actorId,
      resolution.reason ?? null,
      onResolved,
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
      "lifecycle:audience_dry_run",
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
    if (connection.health.status !== "healthy") {
      issues.push({
        code: "connection.not_healthy",
        path: "journey.connectionId",
        message: `Integration connection health is ${connection.health.status}; healthy is required`,
      });
    }
    const decision = finalizeLifecycleDryRunDecision(request.dryRun, issues);

    const connectionUsable =
      connection.enabled &&
      connection.capabilities.includes(lifecycleEngagementCapability) &&
      connection.health.status === "healthy";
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
          kind: "upstream",
          source: `integration:${connection.provider}:${connection.id}`,
          observedAt: request.dryRun.observedAt,
          contentSha256: request.dryRun.sourceSha256,
          revision: String(request.journey.revision),
        },
      ],
      source: "lifecycle:audience_dry_run",
      observedAt: request.dryRun.observedAt,
      content,
      contentSha256,
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });

    const stored = await this.lifecycleEngagementEvidence.record(evidence);

    await this.audit({
      eventType: connectionUsable
        ? "lifecycle.audience_dry_run.recorded"
        : "lifecycle.audience_dry_run.blocked_recorded",
      message: connectionUsable
        ? "Lifecycle audience dry run recorded"
        : "Blocked lifecycle audience dry run recorded",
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

  /**
   * Commits one measurement plan revision before any result exists. The plan is
   * the falsifiable prediction a later result is graded against, so it is
   * recorded on its own: a result can never carry the plan that judges it, and
   * a plan declared after its own exposure window opened is refused here rather
   * than committed as a prediction nobody could have made. The store applies
   * the same clock-skew rule the evaluator applies to the persisted
   * declaration, so a revision this command accepts is one a later readout can
   * still grade.
   */
  async recordLifecycleMeasurementPlan(
    rawApplicationId: string,
    rawRequest: LifecycleMeasurementPlanRecordRequest,
    actorId: string,
  ): Promise<LifecycleMeasurementPlanRecordResult> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    await this.requireApplication(applicationId);
    const request =
      LifecycleMeasurementPlanRecordRequestSchema.parse(rawRequest);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);

    const store = this.lifecycleMeasurementStore();
    const outcome = await store.recordPlanRevision({
      applicationId,
      plan: request.plan,
      // The plan key, revision, and request are the identity of the recording;
      // a retry with the same key and content replays instead of conflicting.
      requestId: deriveIdempotentEvidenceId(
        applicationId,
        LIFECYCLE_MEASUREMENT_PLAN_REQUEST_NAMESPACE,
        request.idempotencyKey,
      ),
      planSha256: lifecycleMeasurementPlanSha256(request.plan),
      createdBy: actorId,
    });

    await this.audit({
      eventType: outcome.replayed
        ? "lifecycle.measurement_plan.replayed"
        : "lifecycle.measurement_plan.recorded",
      message: "Lifecycle measurement plan revision committed",
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        planRevisionId: outcome.revision.id,
        planKey: outcome.revision.planKey,
        revision: outcome.revision.revision,
        connectionId: outcome.revision.connectionId,
        journeyKey: outcome.revision.journeyKey,
        journeyRevision: outcome.revision.journeyRevision,
        eligiblePopulationSha256: outcome.revision.eligiblePopulationSha256,
        planSha256: outcome.revision.planSha256,
        replayed: outcome.replayed,
        // The key is caller-authored text, and an audit row is a log line: a
        // digest identifies the recording for support without putting a
        // possibly recipient-shaped string into durable operational records.
        idempotencyKeySha256: canonicalSha256(request.idempotencyKey),
      },
    });

    return LifecycleMeasurementPlanRecordResultSchema.parse({
      plan: {
        planKey: outcome.revision.planKey,
        revision: outcome.revision.revision,
        connectionId: outcome.revision.connectionId,
        journeyKey: outcome.revision.journeyKey,
        journeyRevision: outcome.revision.journeyRevision,
        eligiblePopulationSha256: outcome.revision.eligiblePopulationSha256,
        createdAt: outcome.revision.createdAt,
      },
      replayed: outcome.replayed,
    });
  }

  /**
   * Ingests one normalized provider aggregate result against an already
   * committed plan revision. The plan, the connection that owns it, and the
   * cited source evidence are resolved in this application inside the admission
   * transaction (a connection or plan from another application simply does not
   * exist here), and cited source records that do not rehydrate in this
   * application are reported to the evaluator as unresolved rather than
   * dropped.
   *
   * A replay of an already-recorded request returns the committed decision
   * before any check that reads current state, because the journey may have
   * moved since and a retry must answer what the original request answered.
   * A first-time request is evaluated inside the admission transaction, under
   * the plan's lock, so supersession, prior snapshots, journey revision, and the
   * cited evidence cannot change between the verdict and the write.
   */
  async ingestLifecycleMeasurementResult(
    rawApplicationId: string,
    rawRequest: LifecycleMeasurementResultIngestRequest,
    actorId: string,
  ): Promise<LifecycleMeasurementResult> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    await this.requireApplication(applicationId);
    const request =
      LifecycleMeasurementResultIngestRequestSchema.parse(rawRequest);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);

    const evidenceStore = this.requireLifecycleMeasurementEvidence();
    const evidenceId = deriveIdempotentEvidenceId(
      applicationId,
      LIFECYCLE_MEASUREMENT_EVIDENCE_SOURCE,
      request.idempotencyKey,
    );
    const requestDigest = canonicalSha256(request.snapshot);
    const existing = await evidenceStore.get(applicationId, evidenceId);
    if (existing) {
      return this.replayLifecycleMeasurementResult(
        existing,
        requestDigest,
        evidenceId,
      );
    }

    const store = this.lifecycleMeasurementStore();
    const stored = await store.admitEvaluatedMeasurement({
      applicationId,
      requestId: evidenceId,
      snapshot: request.snapshot,
      evaluate: (state) => {
        const planRevision = state.planRevision;
        const connection = state.connection;
        if (!connection) {
          throw new IntegrationConnectionNotFoundError(
            `Integration connection ${planRevision.connectionId} was not found for application ${applicationId}`,
          );
        }
        const decision = evaluateLifecycleMeasurement({
          plan: planRevision.plan,
          planDeclaredAt: planRevision.createdAt,
          snapshot: request.snapshot,
          connection: {
            id: connection.id,
            provider: connection.provider,
            manifestRevision: connection.manifestRevision,
            enabled: connection.enabled,
            scope: connection.scope,
            capabilities: connection.capabilities,
            grantedScopes: connection.grantedScopes,
            health: { status: connection.health.status },
          },
          journey: journeyMeasurementState(state.journeyRevision),
          latestPlanRevision: state.latestPlanRevision,
          existingSnapshots: state.existingSnapshots,
          resolvedSources: state.resolvedSources,
          evaluatedAt: new Date().toISOString(),
        });
        const content = buildLifecycleMeasurementEvidenceContent({
          planRevisionId: planRevision.id,
          planSha256: planRevision.planSha256,
          planDeclaredAt: planRevision.createdAt,
          plan: planRevision.plan,
          snapshot: request.snapshot,
          decision,
        });
        return {
          decision,
          evidence: parseCompanyDefinition<Evidence>("Evidence", {
            id: evidenceId,
            type: "evidence",
            schemaVersion: "1.0.0",
            companyId,
            applicationId,
            createdAt: new Date().toISOString(),
            createdBy: { kind: "human", id: actorId },
            traceId: request.traceId ?? randomUUID(),
            causationId: request.causationId ?? null,
            correlationId: request.correlationId ?? null,
            // The aggregate in this record is what a caller submitted, and the
            // decision over it is Lantern's own derivation from the records the
            // snapshot cites. Provenance therefore names those observations as
            // the evidence this record was derived from — one entry per cited
            // record that resolved, carrying the digest of the record itself,
            // which is what rehydrating the edge returns — rather than claiming
            // an upstream observation by the connection, which is neither what
            // this record is nor what it was written from. A citation that did
            // not resolve contributes no entry: its refusal is recorded in the
            // decision's issues instead.
            provenance: lifecycleMeasurementEvidenceProvenance(
              state.resolvedSources,
              planRevision.revision,
            ),
            source: LIFECYCLE_MEASUREMENT_EVIDENCE_SOURCE,
            observedAt: request.snapshot.observedAt,
            content,
            contentSha256: canonicalSha256(content),
            confidence: 1,
            sensitivity: "internal",
            artifactId: null,
            expiresAt: null,
          }),
        };
      },
    });

    // Only the call that wrote the snapshot records an admission. A replay of
    // one request key answers before the lock is taken, and two racing
    // identical ingests both reach this point while only one of them commits,
    // so auditing unconditionally would multiply the admission event for one
    // admitted result.
    if (stored.admitted) {
      await this.audit({
        eventType:
          stored.record.decision.decision === "inconclusive"
            ? "lifecycle.measurement_result.inconclusive"
            : "lifecycle.measurement_result_recorded",
        message: "Lifecycle holdout measurement result admitted",
        companyId,
        applicationId,
        actor: { kind: "human", id: actorId },
        metadata: {
          evidenceId: stored.record.evidenceId,
          planRevisionId: stored.record.planId,
          planKey: stored.record.planKey,
          planRevision: stored.record.planRevision,
          journeyKey: stored.record.journeyKey,
          journeyRevision: stored.record.journeyRevision,
          connectionId: stored.record.connectionId,
          provider: stored.record.provider,
          providerSnapshotId: stored.record.providerSnapshotId,
          status: stored.record.status,
          decision: stored.record.decision.decision,
          admissible: stored.record.decision.admissible,
          issueCodes: stored.record.decision.issues.map((entry) => entry.code),
          treatmentExposed: stored.record.decision.treatmentExposed,
          holdoutExposed: stored.record.decision.holdoutExposed,
        },
      });
    }

    return {
      evidenceId: stored.record.evidenceId,
      decision: stored.record.decision,
    };
  }

  /**
   * A replay may only answer the request that committed. Different content under
   * the same idempotency key is a contradiction, never a second admission.
   */
  private replayLifecycleMeasurementResult(
    existing: Evidence,
    requestDigest: string,
    evidenceId: string,
  ): LifecycleMeasurementResult {
    const existingContent = LifecycleMeasurementEvidenceContentSchema.parse(
      existing.content,
    );
    if (canonicalSha256(existingContent.snapshot) !== requestDigest) {
      throw new EvidenceIdempotencyConflictError(
        `Lifecycle measurement result ${evidenceId} already exists with different content`,
      );
    }
    return { evidenceId: existing.id, decision: existingContent.decision };
  }

  async listLifecycleMeasurements(
    rawApplicationId: string,
  ): Promise<LifecycleMeasurementPortfolio> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    await this.requireApplication(applicationId);
    const store = this.lifecycleMeasurementStore();
    const [plans, snapshots] = await Promise.all([
      store.listPlanRevisions(applicationId),
      store.listSnapshots(applicationId),
    ]);
    return LifecycleMeasurementPortfolioSchema.parse({
      plans: plans.map((plan) => ({
        planKey: plan.planKey,
        revision: plan.revision,
        connectionId: plan.connectionId,
        journeyKey: plan.journeyKey,
        journeyRevision: plan.journeyRevision,
        eligiblePopulationSha256: plan.eligiblePopulationSha256,
        createdAt: plan.createdAt,
      })),
      results: snapshots.map((snapshot) => ({
        evidenceId: snapshot.evidenceId,
        planKey: snapshot.planKey,
        planRevision: snapshot.planRevision,
        journeyKey: snapshot.journeyKey,
        journeyRevision: snapshot.journeyRevision,
        provider: snapshot.provider,
        providerSnapshotId: snapshot.providerSnapshotId,
        observedAt: snapshot.observedAt,
        status: snapshot.status,
        decision: snapshot.decision,
        createdAt: snapshot.createdAt,
      })),
    });
  }

  private lifecycleMeasurementStore(): LifecycleMeasurementStore {
    if (!this.lifecycleMeasurement) {
      throw new Error("Lifecycle measurement store is not configured");
    }
    return this.lifecycleMeasurement;
  }

  private requireLifecycleMeasurementEvidence(): Pick<
    PostgresEvidenceStore,
    "get"
  > {
    if (!this.lifecycleMeasurementEvidence) {
      throw new Error("Lifecycle measurement evidence store is not configured");
    }
    return this.lifecycleMeasurementEvidence;
  }

  private lifecycleDeliveryStore(): LifecycleDeliveryStore {
    if (!this.lifecycleDelivery) {
      throw new Error("Lifecycle delivery store is not configured");
    }
    return this.lifecycleDelivery;
  }

  private async loadLifecycleDeliveryAudience(
    applicationId: string,
    audienceEvidenceId: string,
  ): Promise<LifecycleDeliveryAudienceState | null> {
    const evidenceStore = this.lifecycleEngagementEvidence;
    if (!evidenceStore) {
      throw new Error("Lifecycle engagement evidence store is not configured");
    }
    const evidence = await evidenceStore.get(applicationId, audienceEvidenceId);
    if (!evidence) return null;
    if (evidence.source !== "lifecycle:audience_dry_run") return null;
    const content = LifecycleAudienceDryRunEvidenceContentSchema.safeParse(
      evidence.content,
    );
    if (!content.success) return null;
    return {
      evidenceId: evidence.id,
      evidenceContentSha256: evidence.contentSha256,
      providerSnapshotId: content.data.dryRun.providerSnapshotId,
      observedAt: content.data.dryRun.observedAt,
      ready: content.data.decision.ready,
      selected: content.data.decision.selected,
      journey: content.data.journey,
    };
  }

  private async evaluateLifecycleDelivery(
    application: OperatorApplication,
    input: LifecycleDeliveryProposalInput,
    evaluatedAt: string,
  ): Promise<LifecycleDeliveryPreview> {
    const applicationId = application.id;
    const connection = await this.integrationStore().get(
      applicationId,
      input.connectionId,
    );
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        `Integration connection ${input.connectionId} was not found for application ${applicationId}`,
      );
    }
    const audience =
      input.audienceEvidenceId === null
        ? null
        : await this.loadLifecycleDeliveryAudience(
            applicationId,
            input.audienceEvidenceId,
          );
    const latest = await this.lifecycleDeliveryStore().latestRevision(
      applicationId,
      input.connectionId,
      input.journey.journeyKey,
    );
    const connectionState: LifecycleDeliveryConnectionState = {
      id: connection.id,
      provider: connection.provider,
      enabled: connection.enabled,
      scope: connection.scope,
      capabilities: connection.capabilities,
      grantedScopes: connection.grantedScopes,
      manifestRevision: connection.manifestRevision,
      secretRef: connection.secretRef,
      health: { status: connection.health.status },
    };
    return evaluateLifecycleDeliveryPreview({
      journey: input.journey,
      application: {
        status: application.status,
        externalActionsEnabled: application.controls.externalActionsEnabled,
        publishingEnabled: application.controls.publishingEnabled,
      },
      connection: connectionState,
      audience,
      audienceEvidenceId: input.audienceEvidenceId,
      command: input.command,
      latestApprovedRevision: latest?.revision ?? null,
      evaluatedAt,
    });
  }

  async previewLifecycleDelivery(
    rawApplicationId: string,
    rawInput: LifecycleDeliveryProposalInput,
  ): Promise<LifecycleDeliveryPreview> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const application = await this.requireApplication(applicationId);
    const input = LifecycleDeliveryProposalInputSchema.parse(rawInput);
    return this.evaluateLifecycleDelivery(
      application,
      input,
      new Date().toISOString(),
    );
  }

  async proposeLifecycleDelivery(
    rawApplicationId: string,
    rawInput: LifecycleDeliveryProposalInput,
    actorId: string,
  ): Promise<ExternalAction> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const application = await this.requireApplication(applicationId);
    const input = LifecycleDeliveryProposalInputSchema.parse(rawInput);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);

    const preview = await this.evaluateLifecycleDelivery(
      application,
      input,
      new Date().toISOString(),
    );
    if (!preview.ready) {
      throw new LifecycleDeliveryNotReadyError(
        `Lifecycle delivery is not ready: ${preview.issues
          .map((issue) => issue.code)
          .join(", ")}`,
        preview.issues,
      );
    }
    const connection = await this.integrationStore().get(
      applicationId,
      input.connectionId,
    );
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        `Integration connection ${input.connectionId} was not found for application ${applicationId}`,
      );
    }
    const audience =
      input.command.kind === "pause_journey" ||
      input.audienceEvidenceId === null
        ? null
        : await this.loadLifecycleDeliveryAudience(
            applicationId,
            input.audienceEvidenceId,
          );
    if (input.command.kind !== "pause_journey" && !audience) {
      throw new LifecycleDeliveryNotReadyError(
        "Lifecycle delivery requires approved audience dry-run evidence",
        [
          {
            code: "audience.evidence_missing",
            path: "audienceEvidenceId",
            message: "Approved audience dry-run evidence was not found",
          },
        ],
      );
    }

    const request: LifecycleDeliveryActionRequest =
      buildLifecycleDeliveryActionRequest({
        journey: input.journey,
        audience,
        command: input.command,
      });
    const requestSha256 = canonicalSha256(request);
    const idempotencyKey = `lifecycle-delivery:${createHash("sha256")
      .update(`${connection.id}:${input.idempotencyKey}`)
      .digest("hex")
      .slice(0, 40)}`;
    const claimInput = {
      applicationId,
      connectionId: connection.id,
      journeyKey: input.journey.journeyKey,
      revision: input.journey.revision,
      commandKind: input.command.kind,
      operationKey: lifecycleDeliveryOperationKey(input.command),
      idempotencyKey,
      requestSha256,
    };

    const observedAt = new Date().toISOString();
    const action = parseCompanyDefinition<ExternalAction>("ExternalAction", {
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: observedAt,
      createdBy: { kind: "human", id: actorId },
      traceId: input.traceId ?? randomUUID(),
      causationId: input.causationId ?? null,
      correlationId: input.correlationId ?? null,
      provenance: [
        {
          kind: "human",
          source: "operator-api",
          observedAt,
          contentSha256: requestSha256,
          revision: String(input.journey.revision),
        },
      ],
      runId: null,
      capability:
        input.command.kind === "pause_journey"
          ? lifecycleDeliveryPauseCapability
          : lifecycleDeliveryCapability,
      riskClass: 3,
      status: "pending_approval",
      request,
      requestSha256,
      idempotencyKey,
      approvalId: randomUUID(),
      providerReference: null,
    });

    let claim = await this.lifecycleDeliveryStore().claimCommand(claimInput);
    if (!claim.claimed && claim.claim?.actionId) {
      const existingActions = await this.externalActions.list(applicationId);
      const prior = existingActions.find(
        (candidate) => candidate.id === claim.claim?.actionId,
      );
      // A terminal prior action (for example an ambiguous write left in
      // reconciliation) must not block a corrected submission forever.
      if (prior && ["failed", "rejected", "cancelled"].includes(prior.status)) {
        await this.lifecycleDeliveryStore().releaseCommand({
          ...claimInput,
          operationKey: claim.claim.operationKey,
          idempotencyKey: claim.claim.idempotencyKey,
          requestSha256: claim.claim.requestSha256,
        });
        claim = await this.lifecycleDeliveryStore().claimCommand(claimInput);
      }
    }
    const claimIdempotencyKey = claim.claim?.idempotencyKey ?? null;
    const claimRequestSha256 = claim.claim?.requestSha256 ?? null;
    const claimActionId = claim.claim?.actionId ?? null;
    if (!claim.claimed) {
      if (
        claimIdempotencyKey !== idempotencyKey ||
        claimRequestSha256 !== requestSha256
      ) {
        throw new IntegrationConnectionStateError(
          "This lifecycle delivery command already has an active or completed action",
        );
      }
      if (claimActionId) {
        const actions = await this.externalActions.list(applicationId);
        const found = actions.find(
          (candidate) => candidate.id === claimActionId,
        );
        if (found) return found;
      }
    }

    const stored = await this.externalActions.propose(action);
    await this.lifecycleDeliveryStore().attachCommandAction({
      ...claimInput,
      actionId: stored.id,
    });
    await this.audit({
      eventType: "lifecycle.delivery_proposed",
      message: "Lifecycle delivery command proposed",
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId: stored.id,
        approvalId: stored.approvalId,
        connectionId: connection.id,
        commandKind: input.command.kind,
        journeyKey: input.journey.journeyKey,
        revision: input.journey.revision,
        selectionPolicySha256: request.selectionPolicySha256,
        audienceEvidenceId: audience?.evidenceId ?? null,
        requestSha256: stored.requestSha256,
      },
    });
    return stored;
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
      DELIVERY_GATE_EVIDENCE_SOURCE,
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
      policy,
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
      source: DELIVERY_GATE_EVIDENCE_SOURCE,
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
    if (evidence?.source !== DELIVERY_GATE_EVIDENCE_SOURCE) {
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
    if (baselineEvidence?.source !== DELIVERY_GATE_EVIDENCE_SOURCE) {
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

  async createReleaseTrain(
    rawApplicationId: string,
    rawRequest: CreateReleaseTrainRequest,
    actorId: string,
  ): Promise<ReleaseTrainCommandResult> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    await this.requireApplication(applicationId);
    const request = CreateReleaseTrainRequestSchema.parse(rawRequest);
    // An ambiguous retry replays the committed create before any current-state
    // check: a superseded artifact or a re-bound approval would otherwise
    // reject the very create the request ID already recorded.
    const recorded = await this.releaseTrainStore().replayCreate(
      applicationId,
      request.requestId,
      canonicalSha256({ applicationId, ...request }),
    );
    // The revision the approval is validated against travels with the create,
    // so the store can refuse to pin an artifact that moved since.
    let artifactBinding: ReleaseTrainArtifactBinding | null = null;
    if (!recorded && this.releaseArtifacts) {
      const artifact = await this.releaseArtifacts.get(
        applicationId,
        request.artifactId,
      );
      // A missing artifact is reported by the store; the binding can only be
      // checked against an artifact the application actually owns.
      if (artifact) {
        await this.assertReleaseTrainApprovalBinding(
          applicationId,
          artifact,
          request,
        );
        artifactBinding = {
          revision: artifact.revision,
          sha256: artifact.sha256,
        };
      }
    }
    const result = await this.releaseTrainStore().create(
      applicationId,
      request,
      actorId,
      artifactBinding,
    );
    await this.audit({
      eventType: "release.train.created",
      message: "Release train was created",
      companyId: await this.applications.companyId(applicationId),
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        requestId: request.requestId,
        trainId: result.train.id,
        artifactId: result.train.intent.artifactId,
        campaignId: request.campaignId,
        gateEvidenceId: request.gate.evidenceId,
        externalActionId: request.externalActionId,
        replayed: result.replayed,
      },
    });
    return result;
  }

  async listReleaseTrains(
    rawApplicationId: string,
  ): Promise<readonly ReleaseTrain[]> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    await this.requireApplication(applicationId);
    return this.releaseTrainStore().list(applicationId);
  }

  async getReleaseTrain(
    rawApplicationId: string,
    rawTrainId: string,
  ): Promise<ReleaseTrainDetail | null> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    await this.requireApplication(applicationId);
    const trainId = ReleaseTrainIdSchema.parse(rawTrainId);
    return this.releaseTrainStore().detail(applicationId, trainId);
  }

  /**
   * Mints the approving external action a gated rollback needs, so the
   * transition out of `paused` has a producer instead of waiting on a hand-made
   * record. The repo models no rollback provider call yet, so the approval this
   * returns is the authorization the rollback command records in its lineage;
   * it authorizes nothing until an operator resolves it through the existing
   * external-action approval path. Every binding is taken from the train's own
   * intent, never from the caller.
   */
  async requestReleaseTrainRollbackAuthorization(
    rawApplicationId: string,
    rawTrainId: string,
    rawRequest: RequestReleaseTrainRollbackAuthorizationRequest,
    actorId: string,
  ): Promise<RequestReleaseTrainRollbackAuthorizationResult> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const trainId = ReleaseTrainIdSchema.parse(rawTrainId);
    const request =
      RequestReleaseTrainRollbackAuthorizationRequestSchema.parse(rawRequest);
    await this.requireApplication(applicationId);
    // The mint is one logical operation identified by the caller's request ID,
    // so an ambiguous retry replays the committed approval before any check
    // that reads current state: the stage it was minted for may have moved
    // since — a retry that recomputed it would be rejected as a different
    // request for a key that already committed.
    const idempotencyKey = releaseTrainRollbackIdempotencyKey(
      trainId,
      request.requestId,
    );
    // The authorization that committed is the one the stored action carries;
    // a caller cannot be handed a different one under the same action ID.
    const requireRecordedAuthorization = (candidate: ExternalAction) => {
      const authorization = ReleaseTrainRollbackAuthorizationSchema.safeParse(
        candidate.request,
      );
      if (!authorization.success) {
        throw new Error("Recorded rollback authorization is not readable");
      }
      return authorization.data;
    };
    // External-action uniqueness is scoped by (application, capability, key),
    // so another capability's action can legally carry this key. Matching on
    // the key alone would read that action as this authorization.
    const recorded = (await this.externalActions.list(applicationId)).find(
      (action) =>
        action.capability === RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY &&
        action.idempotencyKey === idempotencyKey,
    );
    if (recorded) {
      const authorization = requireRecordedAuthorization(recorded);
      if (!recorded.approvalId) {
        throw new Error("Recorded rollback authorization is not readable");
      }
      await this.audit({
        eventType: "release.train.rollback_authorization_requested",
        message: "Release train rollback authorization requested",
        companyId: await this.applications.companyId(applicationId),
        applicationId,
        actor: { kind: "human", id: actorId },
        metadata: {
          requestId: request.requestId,
          trainId,
          actionId: recorded.id,
          approvalId: recorded.approvalId,
          capability: recorded.capability,
          stageKey: authorization.stageKey,
          requestSha256: recorded.requestSha256,
          replayed: true,
        },
      });
      return {
        actionId: recorded.id,
        approvalId: recorded.approvalId,
        capability: recorded.capability,
        requestSha256: recorded.requestSha256,
        authorization,
        replayed: true,
      };
    }
    const detail = await this.releaseTrainStore().detail(
      applicationId,
      trainId,
    );
    if (!detail) {
      throw new ReleaseTrainNotFoundError("Release train was not found");
    }
    const train = detail.train;
    const { rollback } = train.intent;
    // A rollback the train did not gate must not collect an approval: minting
    // one would suggest an authorization the state machine never reads.
    if (!rollback.requiresApproval) {
      throw new ReleaseTrainPolicyError(
        "rollback_approval_not_required",
        "This train's rollback does not require an approval",
      );
    }
    // The approval authorizes the transition out of a pause, so it is minted
    // only while the train is paused: an approval granted with no rollback
    // pending would stay live until some later pause consumed it.
    if (train.state !== "paused") {
      throw new ReleaseTrainPolicyError(
        "rollback_approval_not_pending",
        "Rollback authorization can only be requested for a paused train",
      );
    }
    // The approval binds the stage being reverted, so it is only mintable while
    // the train still points at a declared stage.
    const stageKey = train.intent.rolloutStages[train.stageIndex]?.stageKey;
    if (stageKey === undefined) {
      throw new ReleaseTrainPolicyError(
        "rollback_approval_binding_mismatch",
        "Rollout stage being reverted is not part of this train's intent",
      );
    }
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);
    const authorization = ReleaseTrainRollbackAuthorizationSchema.parse({
      trainId: train.id,
      campaignId: train.intent.campaignId,
      artifactId: train.intent.artifactId,
      artifactSha256: train.intent.artifactSha256,
      stageKey,
      trainRevision: train.revision,
    });
    const requestSha256 = canonicalSha256(authorization);
    const observedAt = new Date().toISOString();
    const action = parseCompanyDefinition<ExternalAction>("ExternalAction", {
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: observedAt,
      createdBy: { kind: "human", id: actorId },
      traceId: randomUUID(),
      causationId: train.intent.externalAction.actionId,
      correlationId: train.intent.campaignId,
      provenance: [
        {
          kind: "human",
          source: "payload-dashboard",
          observedAt,
          contentSha256: requestSha256,
        },
      ],
      runId: null,
      // The approval is read as the rollback's authorization, never dispatched:
      // the runtime registers no adapter for this capability.
      capability: RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
      riskClass: 3,
      status: "pending_approval",
      request: authorization,
      requestSha256,
      idempotencyKey,
      approvalId: randomUUID(),
      providerReference: null,
    });
    // The pause this authorization names was read before this write, so the
    // write carries that read into the proposal's own transaction: a resume
    // that committed in between leaves no approval for a pause that is gone.
    const stored = await this.externalActions.propose(action, null, (tx) =>
      this.releaseTrainStore().assertPauseCurrent(
        tx,
        applicationId,
        train.id,
        train.revision,
      ),
    );
    if (!stored.approvalId) {
      throw new Error("Rollback authorization approval was not recorded");
    }
    // A racing request can win the insert after this one's lookup missed it.
    // The store then hands back that winner's row, so this mint — and its
    // audit — is the replay it actually was, and the winner's authorization is
    // the one that committed.
    const replayed = stored.id !== action.id;
    const committed = requireRecordedAuthorization(stored);
    await this.audit({
      eventType: "release.train.rollback_authorization_requested",
      message: "Release train rollback authorization requested",
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        requestId: request.requestId,
        trainId: train.id,
        actionId: stored.id,
        approvalId: stored.approvalId,
        capability: stored.capability,
        stageKey: committed.stageKey,
        requestSha256: stored.requestSha256,
        replayed,
      },
    });
    return {
      actionId: stored.id,
      approvalId: stored.approvalId,
      capability: stored.capability,
      requestSha256: stored.requestSha256,
      authorization: committed,
      replayed,
    };
  }

  async commandReleaseTrain(
    rawApplicationId: string,
    rawTrainId: string,
    rawCommand: ReleaseTrainCommandRequest,
    actorId: string,
  ): Promise<ReleaseTrainCommandResult> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const trainId = ReleaseTrainIdSchema.parse(rawTrainId);
    const command = ReleaseTrainCommandRequestSchema.parse(rawCommand);
    const application = await this.requireApplication(applicationId);
    const store = this.releaseTrainStore();
    const requestSha256 = canonicalSha256({
      applicationId,
      trainId,
      ...command,
    });
    // An ambiguous retry replays the committed result before any current-state
    // policy check, which would otherwise reject the command the retry
    // originally performed.
    const replayed = await store.replayCommand(
      applicationId,
      trainId,
      command.requestId,
      requestSha256,
      command.action,
    );
    const detail = await store.detail(applicationId, trainId);
    if (!detail) {
      throw new ReleaseTrainNotFoundError("Release train was not found");
    }
    const train = detail.train;
    const now = new Date().toISOString();
    let result: ReleaseTrainCommandResult;
    let rollbackApproval: ReleaseTrainRollbackApproval | null = null;
    if (replayed) {
      result = replayed;
      // A retry reports the authorization the original command recorded, which
      // the store wrote with the transition, rather than claiming none.
      rollbackApproval =
        detail.transitions.find(
          (transition) =>
            transition.action === command.action &&
            transition.requestId === command.requestId,
        )?.rollbackApproval ?? null;
    } else {
      // The decision below is derived from this snapshot, so the write is bound
      // to the revision the snapshot carries rather than to the precondition
      // the caller supplied. A caller that names a revision this read did not
      // observe is a conflict even when the store's own comparison would have
      // accepted it, which keeps a decision computed from an older state from
      // being committed against a newer one. A retry is answered above from the
      // ledger, because the command it retries is what last moved the train.
      if (command.expectedRevision !== train.revision) {
        throw new ReleaseTrainConflictError(
          "Release train revision changed since it was read",
        );
      }
      if (!releaseTrainActionAllowed(train.state, command.action)) {
        throw new ReleaseTrainPolicyError(
          "transition_illegal",
          `Release train cannot ${command.action} from ${train.state}`,
        );
      }
      if (command.action === "start_rollback") {
        rollbackApproval = await this.requireReleaseTrainRollbackApproval(
          applicationId,
          train,
          command.externalActionId,
        );
      }
      result = await this.dispatchReleaseTrainCommand({
        application,
        train,
        detail,
        command,
        applicationId,
        trainId,
        requestSha256,
        now,
        actorId,
        rollbackApproval,
      });
    }
    await this.audit({
      eventType: `release.train.${command.action}`,
      message: `Release train ${command.action} was recorded`,
      companyId: await this.applications.companyId(applicationId),
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        requestId: command.requestId,
        trainId,
        state: result.train.state,
        revision: result.train.revision,
        replayed: result.replayed,
        rollbackApproval,
      },
    });
    return result;
  }

  private async dispatchReleaseTrainCommand(input: {
    application: OperatorApplication;
    train: ReleaseTrain;
    detail: ReleaseTrainDetail;
    command: ReleaseTrainCommandRequest;
    applicationId: string;
    trainId: string;
    requestSha256: string;
    now: string;
    actorId: string;
    rollbackApproval: ReleaseTrainRollbackApproval | null;
  }): Promise<ReleaseTrainCommandResult> {
    const { application, train, command, applicationId, trainId } = input;
    const store = this.releaseTrainStore();
    const base = {
      applicationId,
      trainId,
      requestId: command.requestId,
      // Bound to the snapshot the decision was derived from, which the caller's
      // precondition was checked against above.
      expectedRevision: train.revision,
      requestSha256: input.requestSha256,
      stageIndex: train.stageIndex,
      actorId: input.actorId,
      // Only `start_rollback` is authorized by an approval; every other
      // transition records the absence explicitly.
      rollbackApproval: null,
      // Set by the transitions that rest on a cited provider record, so the
      // store can re-read that record before making the transition durable.
      providerEvidenceGuard: null,
      // Set by the transitions that continue a rollout on cited guardrail
      // samples, so the store re-reads them for the same reason.
      guardrailEvidenceGuards:
        [] as readonly ReleaseTrainGuardrailEvidenceGuard[],
    } as const;

    switch (command.action) {
      case "mark_eligible": {
        const eligibility = await this.evaluateReleaseTrainEligibility(
          train,
          input.now,
        );
        const toState = eligibility.eligible ? "eligible" : "draft";
        return store.applyCommand({
          ...base,
          operation: "mark_eligible",
          toState,
          reason: null,
          pauseReason: null,
          eligibility,
          recordTransition: toState !== train.state,
        });
      }
      case "start_rollout": {
        // Provider mutation for this rollout is performed by the pinned
        // external action's adapter. The state machine records intent, and only
        // advances a stage on attested provider evidence for that stage.
        if (
          application.status !== "active" ||
          !application.controls.externalActionsEnabled ||
          !application.controls.publishingEnabled
        ) {
          throw new ReleaseTrainPolicyError(
            "kill_switch_engaged",
            "Release rollout is disabled by the application kill switch",
          );
        }
        const eligibility = await this.evaluateReleaseTrainEligibility(
          train,
          input.now,
        );
        if (!eligibility.eligible) {
          throw new ReleaseTrainPolicyError(
            "eligibility_lost",
            "Release train is no longer eligible to roll out",
            eligibility.issues,
          );
        }
        return store.applyCommand({
          ...base,
          operation: "start_rollout",
          toState: "rolling_out",
          reason: null,
          pauseReason: null,
          eligibility,
          recordTransition: true,
        });
      }
      case "pause":
        return store.applyCommand({
          ...base,
          operation: "pause",
          toState: "paused",
          reason: command.reason,
          pauseReason: "operator_request",
          eligibility: null,
          recordTransition: true,
        });
      case "resume": {
        if (
          application.status !== "active" ||
          !application.controls.externalActionsEnabled ||
          !application.controls.publishingEnabled
        ) {
          throw new ReleaseTrainPolicyError(
            "kill_switch_engaged",
            "Release rollout is disabled by the application kill switch",
          );
        }
        // Evidence must cover the stage the train paused on and postdate the
        // pause; anything else cannot clear what stopped the rollout.
        const latest = selectReleaseTrainResumeObservation(
          input.detail.observations,
          {
            notBefore: releaseTrainStateEnteredAt(
              input.detail.transitions,
              "paused",
            ),
            stageKey:
              train.intent.rolloutStages[train.stageIndex]?.stageKey ?? null,
          },
        );
        const evaluation = evaluateReleaseTrainResume({
          pauseReason: train.pauseReason,
          latestObservation: latest
            ? {
                observedAt: latest.observedAt,
                providerState: latest.providerState,
                stale: !isReleaseTrainObservationFresh(
                  train.intent,
                  latest.observedAt,
                  input.now,
                ),
                attested: latest.assessment.attested,
                breaches: latest.assessment.breaches,
                unconfirmedMetrics: latest.assessment.unconfirmedMetrics,
              }
            : null,
        });
        if (!evaluation.allowed) {
          throw new ReleaseTrainPolicyError(
            evaluation.issues[0]?.code ?? "transition_illegal",
            evaluation.issues[0]?.message ?? "Release train cannot resume",
            evaluation.issues,
          );
        }
        return store.applyCommand({
          ...base,
          operation: "resume",
          toState: "rolling_out",
          reason: command.reason,
          pauseReason: null,
          eligibility: null,
          // Resuming re-enters the rollout on the strength of a recorded
          // observation, so its citation is re-checked inside the write.
          providerEvidenceGuard: releaseTrainProviderEvidenceGuard(
            latest !== null && latest.source.kind === "provider"
              ? latest.source.reference
              : null,
          ),
          // The same observation carried the guardrail samples that cleared the
          // pause, so each of them is re-checked too.
          guardrailEvidenceGuards: latest
            ? releaseTrainGuardrailEvidenceGuards(latest.metrics)
            : [],
          recordTransition: true,
        });
      }
      case "complete": {
        // Completion is the end of the rollout, so the train must already have
        // reached the final stage through its own stage advances.
        if (train.stageIndex !== train.intent.rolloutStages.length - 1) {
          throw new ReleaseTrainPolicyError(
            "completion_stage_incomplete",
            "Release train has not reached the final rollout stage",
          );
        }
        const evaluation = evaluateReleaseTrainReconciliation({
          action: "complete",
          intent: train.intent,
          observations: releaseTrainRecordedObservations(
            input.detail.observations,
          ),
          requiredStageKey: releaseTrainFinalStageKey(train.intent),
          notBefore: releaseTrainStateEnteredAt(
            input.detail.transitions,
            "rolling_out",
          ),
          now: input.now,
        });
        if (!evaluation.reconciled) {
          throw new ReleaseTrainPolicyError(
            evaluation.issues[0]?.code ?? "reconciliation_missing",
            evaluation.issues[0]?.message ??
              "Release train target was not reconciled",
            evaluation.issues,
          );
        }
        return store.applyCommand({
          ...base,
          operation: "complete",
          toState: "completed",
          reason: null,
          pauseReason: null,
          stageIndex: train.intent.rolloutStages.length - 1,
          eligibility: null,
          // The completion rests on one recorded provider observation, so the
          // store re-reads that citation rather than the decision's snapshot.
          providerEvidenceGuard: releaseTrainProviderEvidenceGuard(
            evaluation.observation?.evidenceId ?? null,
          ),
          // Completion ends the rollout, so the guardrail samples that
          // observation cited are re-read as well: a sample captured after the
          // decision — a breach included — supersedes the healthy reading the
          // completion was computed from.
          guardrailEvidenceGuards:
            evaluation.observation?.guardrailEvidenceGuards ?? [],
          recordTransition: true,
        });
      }
      case "start_rollback": {
        return store.applyCommand({
          ...base,
          operation: "start_rollback",
          toState: "rolling_back",
          reason: command.reason,
          pauseReason: null,
          eligibility: null,
          rollbackApproval: input.rollbackApproval,
          recordTransition: true,
        });
      }
      case "finish_rollback": {
        // A rollback reverts the stage it began on, so the provider must
        // confirm the revert on that stage, not on a stage reached later.
        const evaluation = evaluateReleaseTrainReconciliation({
          action: "finish_rollback",
          intent: train.intent,
          observations: releaseTrainRecordedObservations(
            input.detail.observations,
          ),
          requiredStageKey: releaseTrainStageKeyEnteredAt(
            train.intent,
            input.detail.transitions,
            "rolling_back",
          ),
          notBefore: releaseTrainStateEnteredAt(
            input.detail.transitions,
            "rolling_back",
          ),
          now: input.now,
        });
        if (!evaluation.reconciled) {
          throw new ReleaseTrainPolicyError(
            evaluation.issues[0]?.code ?? "reconciliation_missing",
            evaluation.issues[0]?.message ?? "Rollback was not reconciled",
            evaluation.issues,
          );
        }
        return store.applyCommand({
          ...base,
          operation: "finish_rollback",
          toState: "rolled_back",
          reason: null,
          pauseReason: null,
          eligibility: null,
          // The revert rests on a recorded provider observation of the reverted
          // stage, so the store re-reads that citation before it is durable.
          providerEvidenceGuard: releaseTrainProviderEvidenceGuard(
            evaluation.observation?.evidenceId ?? null,
          ),
          recordTransition: true,
        });
      }
      case "cancel":
        return store.applyCommand({
          ...base,
          operation: "cancel",
          toState: "cancelled",
          reason: command.reason,
          pauseReason: null,
          eligibility: null,
          recordTransition: true,
        });
    }
  }

  /**
   * Records one captured guardrail metric through the train's own capture
   * command. The capture is attributed to whoever reported it and to the method
   * they name, refused unless the train actually guards the metric and rolls
   * out on the track, and written under a reserved source that no other path
   * may write. It is therefore the producer of the sample a decision cites to
   * confirm a guardrail; the record says in its own provenance that a reporter
   * supplied the number rather than a pinned tool, and a breach of it stops a
   * rollout just as a measurement would.
   */
  async recordReleaseTrainGuardrailSample(
    rawApplicationId: string,
    rawTrainId: string,
    rawRequest: RecordReleaseTrainGuardrailSampleRequest,
    actorId: string,
  ): Promise<RecordReleaseTrainGuardrailSampleResult> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const trainId = ReleaseTrainIdSchema.parse(rawTrainId);
    const request =
      RecordReleaseTrainGuardrailSampleRequestSchema.parse(rawRequest);
    await this.requireApplication(applicationId);
    const store = this.releaseTrainStore();
    const train = await store.get(applicationId, trainId);
    if (!train) {
      throw new ReleaseTrainNotFoundError("Release train was not found");
    }
    const evidenceId = deriveIdempotentEvidenceId(
      applicationId,
      RELEASE_TRAIN_GUARDRAIL_SAMPLE_SOURCE,
      request.requestId,
    );
    const content = ReleaseTrainGuardrailSampleEvidenceContentSchema.parse({
      schemaVersion: "1.0.0",
      applicationId,
      trainId,
      artifactId: train.intent.artifactId,
      track: request.track,
      versionCode: request.versionCode,
      metricKey: request.metricKey,
      value: request.value,
      observedAt: request.observedAt,
      captureMethod: request.captureMethod,
      untrusted: true,
    });
    const contentSha256 = canonicalSha256(content);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);
    const now = new Date().toISOString();
    const record = parseCompanyDefinition<Evidence>("Evidence", {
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
          // A reported number is an observation by the operator who submitted
          // it, not a tool measurement. Saying so is what keeps it from ever
          // clearing the guardrail it describes.
          kind: "human",
          source: request.captureMethod,
          observedAt: request.observedAt,
          contentSha256,
          revision: null,
        },
      ],
      source: RELEASE_TRAIN_GUARDRAIL_SAMPLE_SOURCE,
      observedAt: request.observedAt,
      content,
      contentSha256,
      // A reported number is a measurement claim, not a fact: consumers require
      // a citation either way, and any sample may pause a rollout.
      confidence: 0.5,
      sensitivity: "internal",
      // The release this sample describes lives in the content, which is where
      // every reader resolves it. The record is not derived from a raw artifact,
      // and the column is a foreign key to `raw_artifacts`, not to the release
      // artifact the train pinned.
      artifactId: null,
      expiresAt: null,
    });
    // The store owns the write so the request-ID retry is serialized against
    // the record it addresses: only the call that created the sample audits it.
    const stored = await store.recordGuardrailSample({
      applicationId,
      trainId,
      evidence: record,
      metricKey: request.metricKey,
      track: request.track,
    });
    if (stored.recorded) {
      await this.audit({
        eventType: "release.train.guardrail_sample_recorded",
        message: "Guardrail sample was recorded",
        companyId,
        applicationId,
        actor: { kind: "human", id: actorId },
        metadata: {
          requestId: request.requestId,
          trainId,
          evidenceId: stored.evidence.id,
          metricKey: request.metricKey,
          track: request.track,
          versionCode: request.versionCode,
          captureMethod: request.captureMethod,
        },
      });
    }
    return RecordReleaseTrainGuardrailSampleResultSchema.parse({
      evidenceId: EvidenceIdSchema.parse(stored.evidence.id),
      trainId,
      metricKey: request.metricKey,
      recorded: stored.recorded,
    });
  }

  async recordReleaseTrainObservation(
    rawApplicationId: string,
    rawTrainId: string,
    rawRequest: ReleaseTrainObservationRequest,
    actorId: string,
  ): Promise<ReleaseTrainObservationResult> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const trainId = ReleaseTrainIdSchema.parse(rawTrainId);
    const request = ReleaseTrainObservationRequestSchema.parse(rawRequest);
    const application = await this.requireApplication(applicationId);
    const store = this.releaseTrainStore();
    // An ambiguous retry returns the recorded observation before any check that
    // reads provider state the observation itself may have moved.
    const replayed = await store.replayObservation(
      applicationId,
      trainId,
      request.requestId,
      canonicalSha256({ applicationId, trainId, ...request }),
    );
    if (replayed) return replayed;
    const detail = await store.detail(applicationId, trainId);
    if (!detail) {
      throw new ReleaseTrainNotFoundError("Release train was not found");
    }
    const train = detail.train;
    // The assessment below is derived from this snapshot, so the recorded
    // transition is bound to its revision. A caller that names another revision
    // cannot have the observation it asked for applied to a state this read did
    // not see.
    if (request.expectedRevision !== train.revision) {
      throw new ReleaseTrainConflictError(
        "Release train revision changed since it was read",
      );
    }
    const attestation = await this.releaseTrainObservationAttestation(
      applicationId,
      train,
      request,
    );
    const now = new Date().toISOString();
    const assessment = assessReleaseTrainObservation({
      intent: train.intent,
      currentStageIndex: train.stageIndex,
      observation: {
        stageKey: request.stageKey,
        providerState: attestation.providerState,
        metrics: attestation.metrics,
      },
      attested: attestation.attested,
      observedAt: attestation.observedAt,
      stageEnteredAt: releaseTrainStageEnteredAt(
        detail.transitions,
        train.stageIndex,
      ),
      now,
    });
    const issues: ReleaseTrainIssue[] = [];
    if (assessment.stale) {
      issues.push({
        code: "observation_stale",
        message: "Observation is older than the train allows",
      });
    }
    if (assessment.beforeStage) {
      issues.push({
        code: "observation_precedes_stage",
        message: "Observation was recorded before the train entered this stage",
      });
    }
    if (assessment.stageIndex === null) {
      issues.push({
        code: "observation_stage_unknown",
        message: "Observation stage does not match any rollout stage",
      });
    }

    let toState = train.state;
    let pauseReason = train.pauseReason;
    let stageIndex = train.stageIndex;
    let transition = false;
    if (train.state === "rolling_out") {
      if (assessment.pauseRequired) {
        toState = "paused";
        pauseReason = assessment.pauseReason;
        transition = true;
      } else if (assessment.advancesStage) {
        // A stage advances on the pinned release's attested provider state
        // plus evidenced guardrails. The adapter reports no rollout fraction,
        // so the planned percentage is intent, not proof; proving it needs the
        // staged-rollout adapter that this slice defers with provider mutation.
        // The switch is checked again, FOR SHARE, in the write that makes the
        // advance durable; refusing here keeps the answer at the command that
        // asked for the advance.
        if (
          application.status !== "active" ||
          !application.controls.externalActionsEnabled ||
          !application.controls.publishingEnabled
        ) {
          throw new ReleaseTrainPolicyError(
            "kill_switch_engaged",
            "Release rollout is disabled by the application kill switch",
          );
        }
        stageIndex = train.stageIndex + 1;
        transition = true;
      }
    }
    const stageAdvanced = stageIndex > train.stageIndex;

    const result = await store.recordObservation({
      applicationId,
      trainId,
      requestId: request.requestId,
      // Bound to the snapshot the assessment was derived from, which the
      // caller's precondition was checked against above.
      expectedRevision: train.revision,
      requestSha256: canonicalSha256({ applicationId, trainId, ...request }),
      observation: {
        observationId: request.observationId,
        observedAt: attestation.observedAt,
        stageKey: request.stageKey,
        source: request.source,
        providerState: attestation.providerState,
        providerReference: attestation.providerReference,
        metrics: request.metrics,
        assessment,
      },
      toState,
      stageIndex,
      pauseReason,
      transition,
      // A stage advance is decided from an attested provider record, so the
      // store re-reads that record before the advance is durable. A pause is
      // recorded without the guard: it stops the rollout either way.
      providerEvidenceGuard: stageAdvanced
        ? releaseTrainProviderEvidenceGuard(attestation.evidenceId)
        : null,
      // An advance also rests on the guardrail samples that confirmed every
      // guarded metric, so they are re-read before the advance is durable.
      guardrailEvidenceGuards: stageAdvanced
        ? releaseTrainGuardrailEvidenceGuards(attestation.metrics)
        : [],
      reason: transition
        ? (assessment.pauseReason ?? "Rollout stage advanced")
        : null,
      issues,
      actorId,
    });
    await this.audit({
      eventType: "release.train.observation_recorded",
      message: "Release train observation was recorded",
      companyId: await this.applications.companyId(applicationId),
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        requestId: request.requestId,
        trainId,
        observationId: request.observationId,
        state: result.train.state,
        revision: result.train.revision,
        revisionAtObservation: request.expectedRevision,
        providerState: attestation.providerState,
        pauseReason: result.train.pauseReason,
        stale: assessment.stale,
        attested: assessment.attested,
        replayed: result.replayed,
        ...(attestation.attested
          ? { providerEvidenceId: request.source.reference }
          : {}),
      },
    });
    return result;
  }

  /**
   * Resolves what an observation actually establishes. An operator claim is
   * preserved as stated but never attested: it can pause a rollout, never
   * advance or reconcile one. A provider observation instead cites the
   * immutable provider record the adapter wrote, and that record — not the
   * request — decides the provider state, the observation time, and the
   * provider release identity. The citation must be a current observation of
   * this train's artifact, on the track of the stage it names, at the version
   * code the pinned submission delivered, and attributable to that pinned
   * action's dispatch; the caller's own claim must agree with it. Guardrail
   * numbers carry the same rule: a sample that cites a record is decided by
   * that record, and a sample without one stays a claim.
   */
  private async releaseTrainObservationAttestation(
    applicationId: string,
    train: ReleaseTrain,
    request: ReleaseTrainObservationRequest,
  ): Promise<ReleaseTrainObservationAttestation> {
    if (request.source.kind !== "provider") {
      return {
        attested: false,
        providerState: request.providerState,
        providerReference: request.providerReference,
        observedAt: request.observedAt,
        evidenceId: null,
        metrics: request.metrics.map((sample) => ({
          metricKey: sample.metricKey,
          value: sample.value,
          evidenceObservedAt: null,
          // A claim cites no record, so there is nothing for a transition to
          // re-read and nothing that could clear a guardrail.
          evidenceId: null,
        })),
      };
    }

    const actions = await this.externalActions.list(applicationId);
    const action = this.requireReleaseTrainObservationDispatch(
      actions,
      train,
      request.source.externalActionId,
    );

    // The provider release identity comes from the pinned submission's own
    // recorded provider reference, so a citation can only describe the release
    // this train actually delivered.
    const submission = GooglePlayReleaseSubmissionActionRequestSchema.safeParse(
      action.request,
    );
    const providerPrefix = submission.success
      ? `${submission.data.packageName}:${submission.data.track}:`
      : null;
    const deliveredVersionCode =
      providerPrefix !== null &&
      action.providerReference?.startsWith(providerPrefix)
        ? action.providerReference.slice(providerPrefix.length)
        : null;
    if (deliveredVersionCode === null) {
      throw new ReleaseTrainPolicyError(
        "provider_evidence_missing",
        "Pinned submission has no recorded provider release to cite",
      );
    }

    const record = this.releaseTrainEvidence
      ? await this.releaseTrainEvidence.get(
          applicationId,
          request.source.reference,
        )
      : null;
    const content =
      record?.source === RELEASE_TRAIN_PROVIDER_OBSERVATION_SOURCE
        ? GooglePlayReleaseLifecycleEvidenceContentSchema.safeParse(
            record.content,
          )
        : null;
    if (!record || !content?.success) {
      throw new ReleaseTrainPolicyError(
        "provider_evidence_missing",
        "Provider observation does not cite a recorded provider release observation",
      );
    }

    const stage = train.intent.rolloutStages.find(
      (candidate) => candidate.stageKey === request.stageKey,
    );
    if (
      stage === undefined ||
      content.data.artifactId !== train.intent.artifactId ||
      content.data.track !== stage.track ||
      String(content.data.versionCode) !== deliveredVersionCode ||
      !content.data.currentAtCapture
    ) {
      throw new ReleaseTrainPolicyError(
        "provider_evidence_mismatch",
        "Cited provider record is not the current observation of this train's release and stage",
      );
    }

    // A poll of some other promotion of the same release reports that release's
    // state, but not that this train's approved submission produced it. The
    // record must come from a promotion performed on top of the submission the
    // train pinned, either by naming that action or by carrying its request
    // digest, and from the promotion the record itself names.
    const promotion = actions.find(
      (candidate) => candidate.id === content.data.promotionActionId,
    );
    const promotionRequest = GooglePlayOpenTestingActionRequestSchema.safeParse(
      promotion?.request,
    );
    if (
      promotion?.requestSha256 !== content.data.promotionRequestSha256 ||
      !promotionRequest.success ||
      (promotionRequest.data.sourceSubmission.actionId !==
        train.intent.externalAction.actionId &&
        promotionRequest.data.sourceSubmission.requestSha256 !==
          train.intent.externalAction.requestSha256)
    ) {
      throw new ReleaseTrainPolicyError(
        "provider_evidence_unattributed",
        "Cited provider record was not captured for this train's pinned submission",
      );
    }

    // `currentAtCapture` only says the record was newest when it was inserted.
    // A later poll can report a rejection or an absence, and that newer record
    // is the one that describes the release now.
    const newest = this.releaseTrainEvidence
      ? await this.releaseTrainEvidence.getNewestReleaseObservation(
          applicationId,
          RELEASE_TRAIN_PROVIDER_OBSERVATION_SOURCE,
          {
            artifactId: content.data.artifactId,
            track: content.data.track,
            versionCode: content.data.versionCode,
          },
        )
      : null;
    if (newest?.id !== record.id) {
      throw new ReleaseTrainPolicyError(
        "provider_evidence_superseded",
        "Cited provider record was superseded by a newer observation of this release",
      );
    }

    const providerState = releaseTrainProviderStateFromLifecycle(
      content.data.lifecycleState,
    );
    if (providerState !== request.providerState) {
      throw new ReleaseTrainPolicyError(
        "provider_state_unproven",
        "Cited provider observation does not report the claimed provider state",
      );
    }

    return {
      attested: true,
      providerState,
      providerReference: `${content.data.packageName}:${content.data.track}:${String(content.data.versionCode)}`,
      observedAt: content.data.observedAt,
      evidenceId: record.id,
      metrics: await this.releaseTrainGuardrailSamples(
        applicationId,
        train,
        request,
        stage,
        deliveredVersionCode,
      ),
    };
  }

  /**
   * Resolves each guardrail number against the immutable record it cites. A
   * cited record must belong to this application, describe this release on the
   * stage's track, and report exactly the claimed metric and value; anything
   * else is rejected rather than believed. An uncited number is preserved as a
   * claim that can pause a rollout but never confirm a guardrail.
   */
  private async releaseTrainGuardrailSamples(
    applicationId: string,
    train: ReleaseTrain,
    request: ReleaseTrainObservationRequest,
    stage: ReleaseTrainRolloutStage,
    deliveredVersionCode: string,
  ): Promise<ReleaseTrainObservationAttestation["metrics"]> {
    const samples: {
      metricKey: string;
      value: number;
      evidenceObservedAt: string | null;
      evidenceId: string | null;
    }[] = [];
    for (const sample of request.metrics) {
      if (sample.evidenceId === null) {
        samples.push({
          metricKey: sample.metricKey,
          value: sample.value,
          evidenceObservedAt: null,
          evidenceId: null,
        });
        continue;
      }
      const record = this.releaseTrainEvidence
        ? await this.releaseTrainEvidence.get(applicationId, sample.evidenceId)
        : null;
      const citedId = record?.id ?? null;
      const content =
        record?.source === RELEASE_TRAIN_GUARDRAIL_SAMPLE_SOURCE
          ? ReleaseTrainGuardrailSampleEvidenceContentSchema.safeParse(
              record.content,
            )
          : null;
      if (!record || !content?.success) {
        throw new ReleaseTrainPolicyError(
          "guardrail_evidence_missing",
          "Guardrail sample does not cite a recorded guardrail-sample observation",
        );
      }
      if (
        content.data.applicationId !== applicationId ||
        content.data.trainId !== train.id ||
        content.data.artifactId !== train.intent.artifactId ||
        content.data.track !== stage.track ||
        String(content.data.versionCode) !== deliveredVersionCode ||
        content.data.metricKey !== sample.metricKey ||
        content.data.value !== sample.value
      ) {
        throw new ReleaseTrainPolicyError(
          "guardrail_evidence_mismatch",
          "Cited guardrail sample does not report this release's metric value",
        );
      }
      samples.push({
        metricKey: sample.metricKey,
        value: sample.value,
        evidenceObservedAt: content.data.observedAt,
        evidenceId: citedId,
      });
    }
    return samples;
  }

  /**
   * A provider observation is only attributable to this train when it names the
   * action the train pinned and that action was dispatched. An action that is
   * merely approved never reached the provider, so it cannot vouch for any
   * provider state.
   */
  private requireReleaseTrainObservationDispatch(
    actions: readonly ExternalAction[],
    train: ReleaseTrain,
    externalActionId: string | null,
  ): ExternalAction {
    const action = actions.find(
      (candidate) => candidate.id === externalActionId,
    );
    if (!action) {
      throw new ReleaseTrainPolicyError(
        "external_action_missing",
        "Observation references an external action outside this application",
      );
    }
    if (action.id !== train.intent.externalAction.actionId) {
      throw new ReleaseTrainPolicyError(
        "external_action_binding_mismatch",
        "Observation is not attributable to the provider action this train pinned",
      );
    }
    if (!isReleaseTrainDispatchedStatus(action.status)) {
      throw new ReleaseTrainPolicyError(
        "external_action_not_approved",
        `Observation names an external action that is ${action.status}`,
      );
    }
    return action;
  }
  /**
   * A rollback may only be authorized by an approved action that is not the
   * release submission this train is rolling out and that names this train, its
   * campaign, its artifact revision, and the rollout stage being reverted. A
   * capability match alone is not enough: an approval minted for another train
   * of the same application must not revert this one. The repo models no
   * rollback provider call yet, so the approval returned here is what the
   * transition lineage records.
   */
  private async requireReleaseTrainRollbackApproval(
    applicationId: string,
    train: ReleaseTrain,
    externalActionId: string | null,
  ): Promise<ReleaseTrainRollbackApproval | null> {
    if (!train.intent.rollback.requiresApproval) return null;
    if (!externalActionId) {
      throw new ReleaseTrainPolicyError(
        "rollback_approval_missing",
        "Rollback requires an approving external action",
      );
    }
    const approval = (await this.externalActions.list(applicationId)).find(
      (action) => action.id === externalActionId,
    );
    if (!approval) {
      throw new ReleaseTrainPolicyError(
        "rollback_approval_missing",
        "Approving external action was not found in this application",
      );
    }
    if (
      approval.capability !== RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY
    ) {
      throw new ReleaseTrainPolicyError(
        "rollback_approval_capability_mismatch",
        "Approving external action is not a rollback authorization",
      );
    }
    if (!isReleaseTrainApprovalStatus(approval.status)) {
      throw new ReleaseTrainPolicyError(
        "rollback_approval_not_approved",
        `Approving external action is ${approval.status}`,
      );
    }
    const bindingMismatch = () =>
      new ReleaseTrainPolicyError(
        "rollback_approval_binding_mismatch",
        "Approving external action does not authorize rolling back this release",
      );
    if (approval.id === train.intent.externalAction.actionId)
      throw bindingMismatch();
    const authorization = ReleaseTrainRollbackAuthorizationSchema.safeParse(
      approval.request,
    );
    if (!authorization.success) throw bindingMismatch();
    const stageKey =
      train.intent.rolloutStages[train.stageIndex]?.stageKey ?? null;
    if (
      authorization.data.trainId !== train.id ||
      authorization.data.campaignId !== train.intent.campaignId ||
      authorization.data.artifactId !== train.intent.artifactId ||
      authorization.data.artifactSha256 !== train.intent.artifactSha256 ||
      authorization.data.stageKey !== stageKey ||
      authorization.data.trainRevision !== train.revision
    ) {
      throw bindingMismatch();
    }
    return {
      actionId: approval.id,
      capability: approval.capability,
      requestSha256: approval.requestSha256,
      authorization: authorization.data,
    };
  }

  /**
   * A train may only pin an external action that actually authorizes its own
   * provider mutation: the platform's release-submission capability, bound to
   * this artifact revision and checksum, this campaign, and the track every
   * rollout stage plans. Anything else fails closed.
   */
  private async assertReleaseTrainApprovalBinding(
    applicationId: string,
    artifact: ReleaseArtifact,
    request: CreateReleaseTrainRequest,
  ): Promise<void> {
    const action = (await this.externalActions.list(applicationId)).find(
      (candidate) => candidate.id === request.externalActionId,
    );
    if (!action) {
      throw new ReleaseTrainPolicyError(
        "external_action_missing",
        "Approving external action was not found in this application",
      );
    }
    if (
      artifact.platform !== "google_play" ||
      action.capability !== googlePlayReleaseSubmissionCapability
    ) {
      throw new ReleaseTrainPolicyError(
        "external_action_capability_mismatch",
        "Approving external action is not a release submission for this platform",
      );
    }
    const submission = GooglePlayReleaseSubmissionActionRequestSchema.safeParse(
      action.request,
    );
    // One pinned submission authorizes one track, so a train may only plan
    // stages on that track. Advancing into a track no approved action covers
    // would be a provider mutation without an authorization.
    const unauthorized =
      !submission.success ||
      submission.data.artifact.id !== artifact.id ||
      submission.data.artifact.revision !== artifact.revision ||
      submission.data.artifact.sha256 !== artifact.sha256 ||
      submission.data.artifact.campaignId !== request.campaignId ||
      submission.data.campaign.id !== request.campaignId ||
      request.rolloutStages.some(
        (stage) => stage.track !== submission.data.track,
      );
    if (unauthorized) {
      throw new ReleaseTrainPolicyError(
        "external_action_binding_mismatch",
        "Approving external action does not authorize this artifact, campaign, and track",
      );
    }
  }

  private async evaluateReleaseTrainEligibility(
    train: ReleaseTrain,
    now: string,
  ): Promise<ReleaseTrainEligibility> {
    if (!this.releaseArtifacts || !this.deliveryGateEvidence) {
      throw new Error("Release train eligibility stores are not configured");
    }
    const { intent } = train;
    const [artifact, gateEvidence, actions] = await Promise.all([
      this.releaseArtifacts.get(intent.applicationId, intent.artifactId),
      this.deliveryGateEvidence.get(
        intent.applicationId,
        intent.gate.evidenceId,
      ),
      this.externalActions.list(intent.applicationId),
    ]);
    const gate = releaseTrainGateReference(gateEvidence);
    const action =
      actions.find(
        (candidate) => candidate.id === intent.externalAction.actionId,
      ) ?? null;
    const evaluation = evaluateReleaseTrainEligibility({
      intent,
      artifact: artifact
        ? {
            id: artifact.id,
            applicationId: artifact.applicationId,
            campaignId: artifact.campaignId,
            platform: artifact.platform,
            revision: artifact.revision,
            sha256: artifact.sha256,
            status: artifact.status,
            ciCommitSha: artifact.ci.commitSha,
          }
        : null,
      gate,
      externalAction: action
        ? {
            id: action.id,
            capability: action.capability,
            requestSha256: action.requestSha256,
            status: action.status,
          }
        : null,
      now,
    });
    return ReleaseTrainEligibilitySchema.parse({
      ...evaluation,
      evaluatedAt: now,
    });
  }

  private releaseTrainStore(): ReleaseTrainStore {
    if (!this.releaseTrains) {
      throw new Error("Release train store is not configured");
    }
    return this.releaseTrains;
  }

  private requireReleaseTrainEvidence(): Pick<
    PostgresEvidenceStore,
    "get" | "getNewestReleaseObservation" | "record"
  > {
    if (!this.releaseTrainEvidence) {
      throw new Error("Release train evidence store is not configured");
    }
    return this.releaseTrainEvidence;
  }
}

export class LifecycleDeliveryNotReadyError extends Error {
  override readonly name = "LifecycleDeliveryNotReadyError";

  constructor(
    message: string,
    readonly issues: readonly LifecycleDeliveryIssue[],
  ) {
    super(message);
  }
}

function missingApplication(applicationId: string): ApplicationNotFoundError {
  return new ApplicationNotFoundError(`Application ${applicationId} not found`);
}

/**
 * The measurement catalog a plan resolves against is the journey revision's
 * declared measurement, so the evaluator sees the current revision rather than
 * whatever metric key a plan asserts, and the population a plan claims is
 * bound to the audience selection the delivery port recorded for that
 * revision.
 */
function journeyMeasurementState(
  revision: LifecycleJourneyRevision | null,
): LifecycleMeasurementJourneyState | null {
  if (!revision) return null;
  return {
    revision: revision.revision,
    metricKey: revision.journey.measurement.metricKey,
    guardrailKeys: revision.journey.measurement.guardrailKeys,
    attributionWindowHours: revision.journey.measurement.attributionWindowHours,
    selectionPolicySha256: revision.selectionPolicySha256,
  };
}

/**
 * The provenance of a measurement evidence record derived from the citations it
 * graded: one `evidence` edge per cited record that resolved, named by the
 * record's own id and carrying that record's own digest. A citation repeated
 * across the snapshot is one source, not two, and the nested provider
 * observations the record attests stay inside it — an edge names the record
 * rehydrating it returns.
 */
function lifecycleMeasurementEvidenceProvenance(
  resolvedSources: readonly LifecycleMeasurementSourceState[],
  planRevision: number,
) {
  const byId = new Map(resolvedSources.map((source) => [source.id, source]));
  return [...byId.values()].map((source) => ({
    kind: "evidence" as const,
    source: source.id,
    observedAt: source.observedAt,
    contentSha256: source.contentSha256,
    revision: String(planRevision),
  }));
}

/**
 * Gate evidence is consumed read-only: only a parsed decision from the
 * canonical delivery-gate evidence source can authorize a train.
 */
function releaseTrainGateReference(
  evidence: Evidence | null,
): ReleaseTrainEligibilityGate | null {
  if (evidence?.source !== DELIVERY_GATE_EVIDENCE_SOURCE) {
    return null;
  }
  const parsed = DeliveryGateEvidenceContentSchema.safeParse(evidence.content);
  if (!parsed.success) return null;
  return {
    evidenceId: evidence.id,
    decisionSha256: canonicalSha256(parsed.data.decision),
    decisionStatus: parsed.data.decision.status,
    evaluatedAt: parsed.data.decision.evaluatedAt,
    expiresAt: evidence.expiresAt ?? null,
    reportCommitSha: parsed.data.report.commitSha,
  };
}

/**
 * Reconciliation reads the attestation recorded with each observation rather
 * than re-deriving it, so a stored decision cannot be reinterpreted later.
 */
function releaseTrainRecordedObservations(
  observations: readonly ReleaseTrainObservation[],
): ReleaseTrainRecordedObservation[] {
  return observations.map((observation) => ({
    observedAt: observation.observedAt,
    stageKey: observation.stageKey,
    providerState: observation.providerState,
    attested: observation.assessment.attested,
    evidenceId:
      observation.source.kind === "provider"
        ? observation.source.reference
        : null,
    guardrailEvidenceGuards: observation.metrics.flatMap((sample) =>
      typeof sample.evidenceId === "string"
        ? [{ metricKey: sample.metricKey, evidenceId: sample.evidenceId }]
        : [],
    ),
  }));
}

/**
 * One rollback-authorization mint per train and caller request ID. The key is
 * what a retry looks the committed approval up by, instead of re-deriving a
 * stage-bound request the store would reject as a different one. The caller's
 * request ID is hashed rather than embedded: it may run to the full
 * `IdempotencyKey` length, and the composed key must still fit the
 * external-action key limit for every request the contract accepts.
 */
function releaseTrainRollbackIdempotencyKey(
  trainId: string,
  requestId: string,
): string {
  return `release-train-rollback:${trainId}:${canonicalSha256(requestId)}`;
}

/**
 * The guard a consequential transition hands the store so it can re-read the
 * provider record the decision cited. A decision that rested on no record — an
 * operator claim — yields no guard because there is nothing to re-derive.
 */
function releaseTrainProviderEvidenceGuard(
  evidenceId: string | null,
): ReleaseTrainProviderEvidenceGuard | null {
  return evidenceId === null
    ? null
    : { source: RELEASE_TRAIN_PROVIDER_OBSERVATION_SOURCE, evidenceId };
}

/**
 * The guardrail samples a continued rollout rests on. Only samples that cited
 * an immutable record carry a guard; a caller claim has nothing to re-read.
 */
function releaseTrainGuardrailEvidenceGuards(
  metrics: readonly {
    metricKey: string;
    evidenceId?: string | null;
  }[],
): readonly ReleaseTrainGuardrailEvidenceGuard[] {
  const guards: ReleaseTrainGuardrailEvidenceGuard[] = [];
  for (const sample of metrics) {
    if (typeof sample.evidenceId === "string") {
      guards.push({
        metricKey: sample.metricKey,
        evidenceId: sample.evidenceId,
      });
    }
  }
  return guards;
}

/** Provider truth an observation establishes, and where it was read from. */
type ReleaseTrainObservationAttestation = {
  attested: boolean;
  providerState: ReleaseTrainProviderState;
  providerReference: string | null;
  observedAt: string;
  /**
   * Immutable record the attestation was derived from, or null for an operator
   * claim. A transition taken on this attestation re-derives it from here.
   */
  evidenceId: string | null;
  metrics: readonly {
    metricKey: string;
    value: number;
    /** Capture time of the record that vouches for the sample, else null. */
    evidenceObservedAt: string | null;
    /** The record itself, so a transition can re-read what it cited. */
    evidenceId: string | null;
  }[];
};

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
