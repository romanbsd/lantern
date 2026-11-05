import { PlayListingCsvRuntimeError } from "@lantern/adapters";
import { PlayListingMetricsConflictError } from "./play-listing-metrics-service.js";
import { GrowthBookProposalError } from "./growthbook-experiment-proposal-service.js";
import { OneOffResearchRunStateError } from "./one-off-research-run-service.js";
import {
  CapabilityAutonomySimulationConflictError,
  ExternalActionAutonomyConflictError,
  ExternalActionAutonomyUnsupportedError,
} from "@lantern/agent-runtime";
import {
  AppTweakCreditError,
  CapabilityAutonomyAuthorityError,
  CapabilityAutonomyNotFoundError,
  CapabilityAutonomyRequestConflictError,
  CapabilityAutonomyStaleRevisionError,
  CapabilityAutonomyStaleKillControlError,
  CapabilityAutonomyTransitionError,
  GitHubIssueIntentAdmissionError,
} from "@lantern/db";
import {
  BudgetExceededError,
  InvalidExperimentTransitionError,
  InvalidApplicationLifecycleTransitionError,
  SupportProductSignalPolicyError,
} from "@lantern/core";
import {
  ApplicationConflictError,
  ApplicationHostConflictError,
  ApplicationReadinessError,
  ApplicationNotFoundError,
  AssetApprovalStateError,
  AssetApprovalPolicyError,
  AssetReviewConflictError,
  AssetReviewNotFoundError,
  ExternalActionApprovalStateError,
  ExternalActionConflictError,
  ExternalActionNotFoundError,
  IdempotencyConflictError,
  ReservationStateError,
  LifecycleConflictError,
  StoreConversionPlanError,
  ListingIntentStoreError,
  LifecycleNotFoundError,
  LifecycleReferenceError,
  IntegrationConnectionConflictError,
  IntegrationConnectionNotFoundError,
  IntegrationConnectionStateError,
  MastodonDispatchStateError,
  OpenSoulApplicationNotActiveError,
  OpenSoulBindingConflictError,
  OpenSoulTaskNotFoundError,
  OpportunityPlanningConflictError,
  OpportunityPlanningNotFoundError,
  RunScheduleConflictError,
  RunScheduleNotFoundError,
  RunScheduleStateError,
  CustomerVoiceConflictError,
  CustomerVoiceItemNotFoundError,
  CampaignConflictError,
  CampaignNotFoundError,
  CampaignReferenceError,
  StoreListingConflictError,
  StoreListingNotFoundError,
  CapabilityReliabilityNotFoundError,
  CapabilityReliabilityRefusedError,
  CapabilityReliabilityRequestConflictError,
  CapabilityReliabilityStaleConfigError,
  ProductFeedbackNotFoundError,
  ProductFeedbackConflictError,
  SupportProductSignalConflictError,
  SupportProductSignalNotFoundError,
  BilledToolCallConflictError,
  BilledToolCallNotFoundError,
  BilledToolAdmissionNotFoundError,
  ExternalActionAdmissionNotFoundError,
  BilledToolRecoveryQueueNotFoundError,
  BilledToolRecoveryHistoryNotFoundError,
  BilledToolDiagnosticNotFoundError,
  BilledToolCallStateError,
  ReleaseArtifactConflictError,
  ReleaseArtifactNotFoundError,
  ReleaseTrainConflictError,
  ReleaseTrainNotFoundError,
  ReleaseTrainPolicyError,
  SocialExportConflictError,
  SocialConstraintPackNotFoundError,
  SocialExportNotFoundError,
  SocialExportValidationError,
  EvidenceIdempotencyConflictError,
  EvidenceContentTooLargeError,
  SupportEventEndpointConflictError,
  SupportEventEndpointNotFoundError,
  SupportEventEndpointStateError,
  SupportInvestigationEndpointNotFoundError,
  SupportInvestigationEndpointStateError,
  SupportInvestigationMalformedSnapshotError,
  LifecycleDeliveryRevisionConflictError,
  LifecycleDeliveryObservationConflictError,
  LifecycleMeasurementConnectionOwnershipError,
  LifecycleMeasurementExperimentMismatchError,
  LifecycleMeasurementExperimentReferenceError,
  LifecycleMeasurementJourneyMismatchError,
  LifecycleMeasurementJourneyNotFoundError,
  LifecycleMeasurementJourneySupersededError,
  LifecycleMeasurementMetricNotCataloguedError,
  LifecycleMeasurementPlanConflictError,
  LifecycleMeasurementPlanNotFoundError,
  LifecycleMeasurementPlanPostHocError,
  LifecycleMeasurementRequestConflictError,
  LifecycleMeasurementSnapshotConflictError,
  ExperimentDecisionBindingConflictError,
  ExperimentDecisionInvariantError,
  ExperimentDecisionNotFoundError,
  ExperimentDecisionRequestConflictError,
  ExperimentDecisionSnapshotConflictError,
  GrowthBookProposalConflictError,
  AttributionConfidenceRequestConflictError,
  AttributionConfidenceSupersessionError,
  LearningPromotionActiveConflictError,
  LearningPromotionEvidenceUnavailableError,
  LearningPromotionNotFoundError,
  LearningPromotionRequestConflictError,
  RoadmapDecisionInvariantError,
  RoadmapDecisionRequestConflictError,
  RoadmapDecisionSupersessionError,
  RoadmapEvidenceNotFoundError,
  RoadmapItemNotFoundError,
  RoadmapItemRequestConflictError,
  RoadmapOpportunityNotFoundError,
  GoalNotFoundError,
  GoalTargetMetricMissingError,
  GoalCommitmentSeriesNotFoundError,
  GoalCommitmentSeriesMismatchError,
  GoalCommitmentBaselineNotFoundError,
  GoalCommitmentBaselineSeriesMismatchError,
  GoalCommitmentBaselineNotPastError,
  GoalCommitmentEvidenceNotFoundError,
  GoalCommitmentNotFoundError,
  GoalCommitmentRequestConflictError,
  GoalCommitmentSupersessionError,
  GoalCommitmentLinkRequestConflictError,
  CodingSandboxConflictError,
  CodingSandboxNotFoundError,
  RepositoryBindingConflictError,
  RepositoryBindingNotFoundError,
  PaidMediaBindingConflictError,
  PaidMediaDraftConflictError,
  PaidMediaDraftNotFoundError,
  PaidMediaDraftStaleRevisionError,
  OperationalAlertTriageConflictError,
} from "@lantern/db";
import {
  PaidMediaBindingRejectedError,
  PaidMediaCollectionRejectedError,
  PaidMediaNotFoundError,
} from "./paid-media-reconciliation-service.js";
import {
  PaidMediaDraftRejectedError,
  PaidMediaProviderPreviewUnavailableError,
} from "./paid-media-draft-service.js";
import {
  AdportError,
  ChatwootSupportActionError,
  SupportProviderError,
} from "@lantern/adapters";
import { ZodError } from "zod";
import {
  BilledToolAmbiguousError,
  BilledToolCostOverrunError,
  BilledToolPolicyError,
  RunIdempotencyConflictError,
} from "@lantern/agent-runtime";
import {
  PayloadDraftAssetNotFoundError,
  PayloadDraftStateError,
  PayloadPublicationStateError,
  CreativeVariantConflictError,
  CreativeVariantNotFoundError,
} from "@lantern/publishing";
import { CodingSandboxAdmissionError } from "./coding-sandbox-job-service.js";
import { LifecycleDeliveryNotReadyError } from "./external-action-proposal-service.js";
import {
  AttributionEvidenceInvalidError,
  AttributionSubjectNotFoundError,
} from "./attribution-confidence-service.js";
import {
  LearningPromotionCandidateNotFoundError,
  LearningPromotionSupersessionError,
} from "./learning-promotion-service.js";

export type HttpErrorClassification = {
  status: 400 | 403 | 404 | 409 | 413 | 422 | 429 | 502 | 503;
  eventType:
    | "http.request.invalid"
    | "http.request.conflict"
    | "http.request.not_found"
    | "http.request.policy_rejected"
    | "http.request.upstream_error";
  logMessage: string;
  body: Record<string, unknown>;
};

export function classifyHttpError(
  error: unknown,
): HttpErrorClassification | null {
  if (error instanceof PlayListingCsvRuntimeError) {
    return {
      status: 503,
      eventType: "http.request.upstream_error",
      logMessage: error.message,
      body: { error: error.name, message: error.message },
    };
  }
  if (error instanceof PlayListingMetricsConflictError) {
    return {
      status: 409,
      eventType: "http.request.policy_rejected",
      logMessage: error.message,
      body: { error: error.name, message: error.message },
    };
  }
  if (error instanceof GitHubIssueIntentAdmissionError) {
    return {
      status: 409,
      eventType: "http.request.policy_rejected",
      logMessage: "GitHub issue intent admission refused",
      body: { error: "GitHubIssueIntentAdmissionRefused" },
    };
  }
  if (error instanceof AppTweakCreditError) {
    const notFound = error.resourceMissing;
    return {
      status: notFound ? 404 : 409,
      eventType: notFound
        ? "http.request.not_found"
        : "http.request.policy_rejected",
      logMessage: notFound
        ? "AppTweak credit accounting resource not found"
        : "AppTweak credit accounting refused",
      body: { error: error.code },
    };
  }
  if (error instanceof ZodError) {
    return {
      status: 400,
      eventType: "http.request.invalid",
      logMessage: "HTTP request validation failed",
      body: { error: "invalid_request", issues: error.issues },
    };
  }
  if (error instanceof PaidMediaBindingRejectedError) {
    return {
      status: 422,
      eventType: "http.request.policy_rejected",
      logMessage: "Paid-media binding rejected",
      body: { error: error.name, message: error.message },
    };
  }
  if (error instanceof CapabilityAutonomyNotFoundError)
    return {
      status: 404,
      eventType: "http.request.not_found",
      logMessage: "Capability autonomy record not found",
      body: { error: "CapabilityAutonomyNotFound" },
    };
  if (error instanceof CapabilityAutonomyRequestConflictError)
    return {
      status: 409,
      eventType: "http.request.conflict",
      logMessage: "Capability autonomy request ID conflicted",
      body: { error: "IdempotencyConflict" },
    };
  if (error instanceof CapabilityAutonomySimulationConflictError)
    return {
      status: 409,
      eventType: "http.request.conflict",
      logMessage: "Capability autonomy simulation snapshot conflicted",
      body: {
        error: "CapabilityAutonomySimulationConflict",
        reason: error.reason,
      },
    };
  if (error instanceof ExternalActionAutonomyConflictError)
    return {
      status: 409,
      eventType: "http.request.conflict",
      logMessage: "External-action preview pin conflicted",
      body: { error: "ExternalActionAutonomyConflict", reason: error.message },
    };
  if (error instanceof ExternalActionAutonomyUnsupportedError)
    return {
      status: 422,
      eventType: "http.request.policy_rejected",
      logMessage: "External-action preview profile unsupported",
      body: {
        error: "ExternalActionAutonomyUnsupported",
        reason: error.message,
      },
    };
  if (error instanceof CapabilityAutonomyStaleRevisionError)
    return {
      status: 409,
      eventType: "http.request.conflict",
      logMessage: "Capability autonomy revision changed",
      body: {
        error: "StaleActiveRevision",
        currentActiveRevisionId: error.currentActiveRevisionId,
      },
    };
  if (error instanceof CapabilityAutonomyStaleKillControlError)
    return {
      status: 409,
      eventType: "http.request.conflict",
      logMessage: "Capability autonomy pause changed",
      body: {
        error: "StaleKillControl",
        currentKillRequestId: error.currentKillRequestId,
      },
    };
  if (error instanceof CapabilityAutonomyTransitionError)
    return {
      status: 422,
      eventType: "http.request.policy_rejected",
      logMessage: "Capability autonomy transition refused",
      body: { error: "TransitionRefused", reason: error.reason },
    };
  if (error instanceof CapabilityAutonomyAuthorityError) {
    return {
      status: 403,
      eventType: "http.request.policy_rejected",
      logMessage: "Capability autonomy authority increase refused",
      body: { error: "AuthorityIncreaseForbidden", increases: error.increases },
    };
  }
  if (error instanceof PaidMediaDraftRejectedError) {
    return {
      status: 422,
      eventType: "http.request.policy_rejected",
      logMessage: "Paid-media draft rejected",
      body: {
        error: error.name,
        reasonCodes: error.simulation.reasonCodes,
        simulation: error.simulation,
      },
    };
  }
  if (error instanceof PaidMediaProviderPreviewUnavailableError) {
    return {
      status: 422,
      eventType: "http.request.policy_rejected",
      logMessage: "Paid-media provider preview unavailable",
      body: { error: error.name, reason: error.reason },
    };
  }
  if (error instanceof AdportError) {
    return {
      status: error.kind === "invalid_request" ? 422 : 502,
      eventType: "http.request.upstream_error",
      logMessage: "Adport preview failed",
      body: { error: "AdportPreviewFailed", kind: error.kind },
    };
  }
  if (
    error instanceof ApplicationConflictError ||
    error instanceof ApplicationHostConflictError ||
    error instanceof IntegrationConnectionConflictError ||
    error instanceof SupportEventEndpointConflictError ||
    error instanceof OpenSoulBindingConflictError ||
    error instanceof PaidMediaBindingConflictError ||
    error instanceof PaidMediaDraftConflictError ||
    error instanceof PaidMediaDraftStaleRevisionError
  ) {
    return knownError(
      error,
      409,
      "http.request.conflict",
      "HTTP request conflicted with current state",
    );
  }
  if (error instanceof ApplicationReadinessError) {
    return {
      status: 409,
      eventType: "http.request.policy_rejected",
      logMessage: "Application activation was rejected by readiness policy",
      body: {
        error: error.name,
        message: error.message,
        readiness: error.readiness,
      },
    };
  }
  if (error instanceof AssetApprovalPolicyError) {
    return {
      status: 409,
      eventType: "http.request.policy_rejected",
      logMessage: "Asset approval was rejected by content review policy",
      body: {
        error: error.name,
        message: error.message,
        requiredReviewers: error.requiredReviewers,
        passingReviewers: error.passingReviewers,
        policyRevision: error.policyRevision,
        modelReviewRequired: error.modelReviewRequired,
        passingModelReview: error.passingModelReview,
      },
    };
  }
  if (
    error instanceof ApplicationNotFoundError ||
    error instanceof ExternalActionNotFoundError ||
    error instanceof LifecycleNotFoundError ||
    error instanceof IntegrationConnectionNotFoundError ||
    error instanceof SupportEventEndpointNotFoundError ||
    error instanceof SupportInvestigationEndpointNotFoundError ||
    error instanceof OpenSoulTaskNotFoundError ||
    error instanceof RunScheduleNotFoundError ||
    error instanceof CustomerVoiceItemNotFoundError ||
    error instanceof OpportunityPlanningNotFoundError ||
    error instanceof AssetReviewNotFoundError ||
    error instanceof CampaignNotFoundError ||
    error instanceof PayloadDraftAssetNotFoundError ||
    error instanceof CreativeVariantNotFoundError ||
    error instanceof StoreListingNotFoundError ||
    error instanceof CapabilityReliabilityNotFoundError ||
    error instanceof ProductFeedbackNotFoundError ||
    error instanceof SupportProductSignalNotFoundError ||
    error instanceof BilledToolCallNotFoundError ||
    error instanceof BilledToolAdmissionNotFoundError ||
    error instanceof ExternalActionAdmissionNotFoundError ||
    error instanceof BilledToolRecoveryQueueNotFoundError ||
    error instanceof BilledToolRecoveryHistoryNotFoundError ||
    error instanceof BilledToolDiagnosticNotFoundError ||
    error instanceof ReleaseArtifactNotFoundError ||
    error instanceof ReleaseTrainNotFoundError ||
    error instanceof LifecycleMeasurementPlanNotFoundError ||
    error instanceof ExperimentDecisionNotFoundError ||
    error instanceof LifecycleMeasurementJourneyNotFoundError ||
    error instanceof SocialExportNotFoundError ||
    error instanceof AttributionSubjectNotFoundError ||
    error instanceof LearningPromotionNotFoundError ||
    error instanceof LearningPromotionCandidateNotFoundError ||
    error instanceof RoadmapItemNotFoundError ||
    error instanceof RoadmapEvidenceNotFoundError ||
    error instanceof RoadmapOpportunityNotFoundError ||
    error instanceof GoalNotFoundError ||
    error instanceof GoalCommitmentSeriesNotFoundError ||
    error instanceof GoalCommitmentBaselineNotFoundError ||
    error instanceof GoalCommitmentEvidenceNotFoundError ||
    error instanceof GoalCommitmentNotFoundError ||
    error instanceof RepositoryBindingNotFoundError ||
    error instanceof CodingSandboxNotFoundError ||
    error instanceof PaidMediaNotFoundError ||
    error instanceof PaidMediaDraftNotFoundError
  ) {
    return knownError(
      error,
      404,
      "http.request.not_found",
      "HTTP resource was not found",
    );
  }
  if (
    error instanceof BudgetExceededError ||
    error instanceof IdempotencyConflictError ||
    error instanceof ReservationStateError ||
    error instanceof ExternalActionConflictError ||
    error instanceof ExternalActionApprovalStateError ||
    error instanceof AssetApprovalStateError ||
    error instanceof LifecycleConflictError ||
    error instanceof StoreConversionPlanError ||
    error instanceof ListingIntentStoreError ||
    error instanceof LifecycleReferenceError ||
    error instanceof InvalidExperimentTransitionError ||
    error instanceof InvalidApplicationLifecycleTransitionError ||
    error instanceof IntegrationConnectionStateError ||
    error instanceof MastodonDispatchStateError ||
    error instanceof PaidMediaCollectionRejectedError ||
    error instanceof SupportEventEndpointStateError ||
    error instanceof SupportInvestigationEndpointStateError ||
    error instanceof OpenSoulApplicationNotActiveError ||
    error instanceof RunScheduleConflictError ||
    error instanceof RunScheduleStateError ||
    error instanceof OneOffResearchRunStateError ||
    error instanceof RunIdempotencyConflictError ||
    error instanceof CustomerVoiceConflictError ||
    error instanceof OpportunityPlanningConflictError ||
    error instanceof AssetReviewConflictError ||
    error instanceof CampaignConflictError ||
    error instanceof CampaignReferenceError ||
    error instanceof PayloadDraftStateError ||
    error instanceof PayloadPublicationStateError ||
    error instanceof CreativeVariantConflictError ||
    error instanceof StoreListingConflictError ||
    error instanceof CapabilityReliabilityRequestConflictError ||
    error instanceof CapabilityReliabilityRefusedError ||
    error instanceof ProductFeedbackConflictError ||
    error instanceof SupportProductSignalConflictError ||
    error instanceof SupportProductSignalPolicyError ||
    error instanceof BilledToolCallConflictError ||
    error instanceof BilledToolCallStateError ||
    error instanceof BilledToolAmbiguousError ||
    error instanceof BilledToolCostOverrunError ||
    error instanceof BilledToolPolicyError ||
    error instanceof ReleaseArtifactConflictError ||
    error instanceof ReleaseTrainConflictError ||
    error instanceof SocialExportConflictError ||
    error instanceof SocialConstraintPackNotFoundError ||
    error instanceof EvidenceIdempotencyConflictError ||
    error instanceof LifecycleDeliveryRevisionConflictError ||
    error instanceof LifecycleDeliveryObservationConflictError ||
    error instanceof LifecycleMeasurementPlanConflictError ||
    error instanceof LifecycleMeasurementPlanPostHocError ||
    error instanceof LifecycleMeasurementExperimentReferenceError ||
    error instanceof LifecycleMeasurementExperimentMismatchError ||
    error instanceof LifecycleMeasurementJourneySupersededError ||
    error instanceof LifecycleMeasurementJourneyMismatchError ||
    error instanceof LifecycleMeasurementConnectionOwnershipError ||
    error instanceof LifecycleMeasurementMetricNotCataloguedError ||
    error instanceof LifecycleMeasurementSnapshotConflictError ||
    error instanceof ExperimentDecisionBindingConflictError ||
    error instanceof ExperimentDecisionInvariantError ||
    error instanceof ExperimentDecisionRequestConflictError ||
    error instanceof ExperimentDecisionSnapshotConflictError ||
    error instanceof LifecycleMeasurementRequestConflictError ||
    error instanceof AttributionConfidenceRequestConflictError ||
    error instanceof AttributionConfidenceSupersessionError ||
    error instanceof AttributionEvidenceInvalidError ||
    error instanceof LearningPromotionActiveConflictError ||
    error instanceof LearningPromotionEvidenceUnavailableError ||
    error instanceof LearningPromotionRequestConflictError ||
    error instanceof LearningPromotionSupersessionError ||
    error instanceof RoadmapItemRequestConflictError ||
    error instanceof RoadmapDecisionRequestConflictError ||
    error instanceof RoadmapDecisionSupersessionError ||
    error instanceof RoadmapDecisionInvariantError ||
    error instanceof GoalTargetMetricMissingError ||
    error instanceof GoalCommitmentSeriesMismatchError ||
    error instanceof GoalCommitmentBaselineSeriesMismatchError ||
    error instanceof GoalCommitmentBaselineNotPastError ||
    error instanceof GoalCommitmentRequestConflictError ||
    error instanceof GoalCommitmentLinkRequestConflictError ||
    error instanceof RepositoryBindingConflictError ||
    error instanceof CodingSandboxConflictError ||
    error instanceof OperationalAlertTriageConflictError
  ) {
    return knownError(
      error,
      409,
      "http.request.policy_rejected",
      "HTTP request was rejected by policy",
    );
  }
  if (error instanceof CodingSandboxAdmissionError) {
    return {
      status: 409,
      eventType: "http.request.policy_rejected",
      logMessage: "Coding job request was rejected by sandbox policy",
      body: {
        error: error.name,
        message: error.message,
        findings: error.findings,
      },
    };
  }
  if (error instanceof CapabilityReliabilityStaleConfigError) {
    return {
      status: 409,
      eventType: "http.request.policy_rejected",
      logMessage: "Reliability config was rejected as stale",
      body: {
        error: error.name,
        message: error.message,
        currentActiveConfigId: error.currentActiveConfigId,
      },
    };
  }
  if (error instanceof GoalCommitmentSupersessionError) {
    return {
      status: 409,
      eventType: "http.request.policy_rejected",
      logMessage: "Goal commitment was rejected by supersession policy",
      body: {
        error: error.name,
        message: error.message,
        reason: error.reason,
      },
    };
  }
  if (error instanceof LifecycleDeliveryNotReadyError) {
    return {
      status: 409,
      eventType: "http.request.policy_rejected",
      logMessage: "Lifecycle delivery was rejected by readiness policy",
      body: {
        error: error.name,
        message: error.message,
        issues: error.issues,
      },
    };
  }
  if (error instanceof EvidenceContentTooLargeError) {
    return {
      status: 413,
      eventType: "http.request.invalid",
      logMessage: "Evidence content exceeded the maximum stored size",
      body: { error: error.name, message: error.message },
    };
  }
  if (error instanceof ReleaseTrainPolicyError) {
    return {
      status: 409,
      eventType: "http.request.policy_rejected",
      logMessage: "HTTP request was rejected by release train policy",
      body: {
        error: error.name,
        code: error.code,
        message: error.message,
        issues: error.issues,
      },
    };
  }
  if (error instanceof SocialExportValidationError) {
    return {
      status: 409,
      eventType: "http.request.policy_rejected",
      logMessage:
        "Social export package was rejected by deterministic validation",
      body: {
        error: error.name,
        message: error.message,
        issues: error.issues,
      },
    };
  }
  if (error instanceof SupportProviderError) {
    return classifySupportProviderError(error);
  }
  if (error instanceof ChatwootSupportActionError) {
    return classifyChatwootSupportActionError(error);
  }
  if (
    error instanceof GrowthBookProposalError ||
    error instanceof GrowthBookProposalConflictError
  ) {
    return {
      status:
        error instanceof GrowthBookProposalError &&
        error.code === "decision_missing"
          ? 404
          : 409,
      eventType:
        error instanceof GrowthBookProposalError &&
        error.code === "decision_missing"
          ? "http.request.not_found"
          : "http.request.policy_rejected",
      logMessage: "GrowthBook experiment proposal was rejected",
      body: {
        error: error.name,
        message: error.message,
        code:
          error instanceof GrowthBookProposalError
            ? error.code
            : "idempotency_conflict",
      },
    };
  }
  if (error instanceof SupportInvestigationMalformedSnapshotError) {
    return {
      status: 502,
      eventType: "http.request.upstream_error",
      logMessage: "Support provider snapshot could not be projected",
      body: { error: error.name, message: error.message },
    };
  }
  return null;
}

function classifySupportProviderError(
  error: SupportProviderError,
): HttpErrorClassification {
  const body = { error: error.name, message: error.message };
  switch (error.reasonCode) {
    case "not_found":
      return knownError(
        error,
        404,
        "http.request.not_found",
        "HTTP resource was not found",
      );
    case "rate_limit":
      return {
        status: 429,
        eventType: "http.request.upstream_error",
        logMessage: "Support provider rate limited the investigation request",
        body,
      };
    case "outage":
      return {
        status: 503,
        eventType: "http.request.upstream_error",
        logMessage: "Support provider was unavailable",
        body,
      };
    case "authentication":
    case "authorization_scope":
    case "malformed":
    case "cardinality":
      return {
        status: 502,
        eventType: "http.request.upstream_error",
        logMessage: "Support provider request failed",
        body,
      };
  }
}

function classifyChatwootSupportActionError(
  error: ChatwootSupportActionError,
): HttpErrorClassification {
  const body = { error: error.name, message: error.message, code: error.code };
  switch (error.code) {
    case "not_found":
      return knownError(
        error,
        404,
        "http.request.not_found",
        "HTTP resource was not found",
      );
    case "rate_limit":
      return {
        status: 429,
        eventType: "http.request.upstream_error",
        logMessage: "Chatwoot rate limited the human-assist preflight",
        body,
      };
    case "outage":
      return {
        status: 503,
        eventType: "http.request.upstream_error",
        logMessage: "Chatwoot was unavailable for the human-assist preflight",
        body,
      };
    case "inbox_mismatch":
    case "provider_state_mismatch":
      return knownError(
        error,
        409,
        "http.request.conflict",
        "Chatwoot human-assist preflight did not match the bound inbox",
      );
    case "authentication":
    case "authorization_scope":
    case "malformed":
      return {
        status: 502,
        eventType: "http.request.upstream_error",
        logMessage: "Chatwoot human-assist preflight failed",
        body,
      };
  }
}

function knownError(
  error: Error,
  status: 404 | 409,
  eventType: HttpErrorClassification["eventType"],
  logMessage: string,
): HttpErrorClassification {
  return {
    status,
    eventType,
    logMessage,
    body: { error: error.name, message: error.message },
  };
}
