import { z } from "zod";

export const ApplicationIdSchema = z.uuid().brand<"ApplicationId">();
export type ApplicationId = z.infer<typeof ApplicationIdSchema>;

export const EvidenceIdSchema = z.uuid().brand<"EvidenceId">();
export type EvidenceId = z.infer<typeof EvidenceIdSchema>;

export const AttributionConfidenceAssessmentIdSchema = z
  .uuid()
  .brand<"AttributionConfidenceAssessmentId">();
export type AttributionConfidenceAssessmentId = z.infer<
  typeof AttributionConfidenceAssessmentIdSchema
>;

export const ObservationIdSchema = z.uuid().brand<"ObservationId">();
export type ObservationId = z.infer<typeof ObservationIdSchema>;

export const OpportunityIdSchema = z.uuid().brand<"OpportunityId">();
export type OpportunityId = z.infer<typeof OpportunityIdSchema>;

export const HypothesisIdSchema = z.uuid().brand<"HypothesisId">();
export type HypothesisId = z.infer<typeof HypothesisIdSchema>;

export const ExperimentIdSchema = z.uuid().brand<"ExperimentId">();
export type ExperimentId = z.infer<typeof ExperimentIdSchema>;

export const AssetIdSchema = z.uuid().brand<"AssetId">();
export type AssetId = z.infer<typeof AssetIdSchema>;

export const CampaignIdSchema = z.uuid().brand<"CampaignId">();
export type CampaignId = z.infer<typeof CampaignIdSchema>;

export const CampaignDeliverableIdSchema = z
  .uuid()
  .brand<"CampaignDeliverableId">();
export type CampaignDeliverableId = z.infer<typeof CampaignDeliverableIdSchema>;

export const CampaignTemplateIdSchema = z.uuid().brand<"CampaignTemplateId">();
export type CampaignTemplateId = z.infer<typeof CampaignTemplateIdSchema>;

export const ApprovalIdSchema = z.uuid().brand<"ApprovalId">();
export type ApprovalId = z.infer<typeof ApprovalIdSchema>;

export const PublicationIdSchema = z.uuid().brand<"PublicationId">();
export type PublicationId = z.infer<typeof PublicationIdSchema>;

export const ContentDraftIdSchema = z.uuid().brand<"ContentDraftId">();
export type ContentDraftId = z.infer<typeof ContentDraftIdSchema>;

export const SharedPatternIdSchema = z.uuid().brand<"SharedPatternId">();
export type SharedPatternId = z.infer<typeof SharedPatternIdSchema>;

export const AgentRunIdSchema = z.uuid().brand<"AgentRunId">();
export type AgentRunId = z.infer<typeof AgentRunIdSchema>;

export const RunScheduleIdSchema = z.uuid().brand<"RunScheduleId">();
export type RunScheduleId = z.infer<typeof RunScheduleIdSchema>;

export const StoreListingSnapshotIdSchema = z
  .uuid()
  .brand<"StoreListingSnapshotId">();
export type StoreListingSnapshotId = z.infer<
  typeof StoreListingSnapshotIdSchema
>;

export const StoreListingProposalIdSchema = z
  .uuid()
  .brand<"StoreListingProposalId">();
export type StoreListingProposalId = z.infer<
  typeof StoreListingProposalIdSchema
>;
export const ReleaseArtifactIdSchema = z.uuid().brand<"ReleaseArtifactId">();
export type ReleaseArtifactId = z.infer<typeof ReleaseArtifactIdSchema>;

export const ReleaseTrainIdSchema = z.uuid().brand<"ReleaseTrainId">();
export type ReleaseTrainId = z.infer<typeof ReleaseTrainIdSchema>;

export const IntegrationConnectionIdSchema = z
  .uuid()
  .brand<"IntegrationConnectionId">();
export type IntegrationConnectionId = z.infer<
  typeof IntegrationConnectionIdSchema
>;

export const IntegrationConnectionEndpointIdSchema = z
  .uuid()
  .brand<"IntegrationConnectionEndpointId">();
export type IntegrationConnectionEndpointId = z.infer<
  typeof IntegrationConnectionEndpointIdSchema
>;

export const SupportEventReceiptIdSchema = z
  .uuid()
  .brand<"SupportEventReceiptId">();
export type SupportEventReceiptId = z.infer<typeof SupportEventReceiptIdSchema>;

export const SupportInvestigationReceiptIdSchema = z
  .uuid()
  .brand<"SupportInvestigationReceiptId">();
export type SupportInvestigationReceiptId = z.infer<
  typeof SupportInvestigationReceiptIdSchema
>;

export const RoadmapItemIdSchema = z.uuid().brand<"RoadmapItemId">();
export type RoadmapItemId = z.infer<typeof RoadmapItemIdSchema>;

export const RoadmapDecisionIdSchema = z.uuid().brand<"RoadmapDecisionId">();
export type RoadmapDecisionId = z.infer<typeof RoadmapDecisionIdSchema>;

export const GoalCommitmentIdSchema = z.uuid().brand<"GoalCommitmentId">();
export type GoalCommitmentId = z.infer<typeof GoalCommitmentIdSchema>;

export const RoadmapItemGoalCommitmentLinkIdSchema = z
  .uuid()
  .brand<"RoadmapItemGoalCommitmentLinkId">();
export type RoadmapItemGoalCommitmentLinkId = z.infer<
  typeof RoadmapItemGoalCommitmentLinkIdSchema
>;

export const IdempotencyKeySchema = z
  .string()
  .min(16)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]+$/)
  .brand<"IdempotencyKey">();
export type IdempotencyKey = z.infer<typeof IdempotencyKeySchema>;

export const RepositoryBindingIdSchema = z
  .uuid()
  .brand<"RepositoryBindingId">();
export type RepositoryBindingId = z.infer<typeof RepositoryBindingIdSchema>;
