import { z } from "zod";

export const ProjectIdSchema = z.string().uuid().brand<"ProjectId">();
export type ProjectId = z.infer<typeof ProjectIdSchema>;

export const ObservationIdSchema = z.string().uuid().brand<"ObservationId">();
export type ObservationId = z.infer<typeof ObservationIdSchema>;

export const OpportunityIdSchema = z.string().uuid().brand<"OpportunityId">();
export type OpportunityId = z.infer<typeof OpportunityIdSchema>;

export const HypothesisIdSchema = z.string().uuid().brand<"HypothesisId">();
export type HypothesisId = z.infer<typeof HypothesisIdSchema>;

export const ExperimentIdSchema = z.string().uuid().brand<"ExperimentId">();
export type ExperimentId = z.infer<typeof ExperimentIdSchema>;

export const AssetIdSchema = z.string().uuid().brand<"AssetId">();
export type AssetId = z.infer<typeof AssetIdSchema>;

export const ApprovalIdSchema = z.string().uuid().brand<"ApprovalId">();
export type ApprovalId = z.infer<typeof ApprovalIdSchema>;

export const PublicationIdSchema = z.string().uuid().brand<"PublicationId">();
export type PublicationId = z.infer<typeof PublicationIdSchema>;

export const SharedPatternIdSchema = z
  .string()
  .uuid()
  .brand<"SharedPatternId">();
export type SharedPatternId = z.infer<typeof SharedPatternIdSchema>;

export const AgentRunIdSchema = z.string().uuid().brand<"AgentRunId">();
export type AgentRunId = z.infer<typeof AgentRunIdSchema>;

export const IdempotencyKeySchema = z
  .string()
  .min(16)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]+$/)
  .brand<"IdempotencyKey">();
export type IdempotencyKey = z.infer<typeof IdempotencyKeySchema>;
