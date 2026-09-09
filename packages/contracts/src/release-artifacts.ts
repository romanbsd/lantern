import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import {
  ApplicationIdSchema,
  CampaignIdSchema,
  EvidenceIdSchema,
  IdempotencyKeySchema,
  ReleaseArtifactIdSchema,
} from "./identifiers.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const CommitShaSchema = z.string().regex(/^[a-fA-F0-9]{7,64}$/);

export const ReleasePlatformSchema = z.enum(["apple_app_store", "google_play"]);
export const ReleaseArtifactKindSchema = z.enum(["ipa", "aab"]);
export const ReleaseArtifactStatusSchema = z.enum([
  "unverified",
  "verified",
  "rejected",
]);

export const ReleaseCiProvenanceSchema = z
  .object({
    provider: z.string().trim().min(1).max(100),
    repository: z.string().trim().min(1).max(500),
    workflow: z.string().trim().min(1).max(300),
    runId: z.string().trim().min(1).max(300),
    runUrl: z.url().refine((value) => value.startsWith("https://"), {
      message: "CI run URL must use HTTPS",
    }),
    commitSha: CommitShaSchema,
    ref: z.string().trim().min(1).max(500),
  })
  .strict();

export const RegisterReleaseArtifactRequestSchema = z
  .object({
    requestId: IdempotencyKeySchema,
    campaignId: CampaignIdSchema,
    platform: ReleasePlatformSchema,
    kind: ReleaseArtifactKindSchema,
    version: z.string().trim().min(1).max(100),
    build: z.string().trim().min(1).max(100),
    downloadUrl: z.url().refine((value) => value.startsWith("https://"), {
      message: "Artifact URL must use HTTPS",
    }),
    sha256: Sha256Schema,
    byteSize: z
      .number()
      .int()
      .positive()
      .max(8 * 1024 * 1024 * 1024),
    ci: ReleaseCiProvenanceSchema,
  })
  .strict()
  .superRefine((value, context) => {
    const expectedKind = value.platform === "apple_app_store" ? "ipa" : "aab";
    if (value.kind !== expectedKind) {
      context.addIssue({
        code: "custom",
        path: ["kind"],
        message: `${value.platform} artifacts must use ${expectedKind}`,
      });
    }
  });

export const VerifyReleaseArtifactRequestSchema = z
  .object({
    requestId: IdempotencyKeySchema,
    expectedVersion: z.number().int().positive(),
    artifactEvidenceId: EvidenceIdSchema,
    testEvidenceIds: z.array(EvidenceIdSchema).min(1).max(100),
  })
  .strict()
  .superRefine((value, context) => {
    if (new Set(value.testEvidenceIds).size !== value.testEvidenceIds.length) {
      context.addIssue({
        code: "custom",
        path: ["testEvidenceIds"],
        message: "Test evidence IDs must be unique",
      });
    }
  });

export const ReleaseArtifactAttestationEvidenceSchema = z
  .object({
    kind: z.literal("release_artifact_attestation"),
    artifactUrl: z.url(),
    sha256: Sha256Schema,
    byteSize: z
      .number()
      .int()
      .positive()
      .max(8 * 1024 * 1024 * 1024),
    commitSha: CommitShaSchema,
    observedAt: IsoDateTimeSchema,
  })
  .strict();

export const ReleaseTestEvidenceSchema = z
  .object({
    kind: z.literal("release_test_result"),
    suite: z.string().trim().min(1).max(300),
    status: z.enum(["passed", "failed"]),
    commitSha: CommitShaSchema,
    completedAt: IsoDateTimeSchema,
  })
  .strict();

export const ReleaseArtifactVerificationSchema = z
  .object({
    artifactEvidenceId: EvidenceIdSchema,
    testEvidenceIds: z.array(EvidenceIdSchema).min(1),
    observedSha256: Sha256Schema,
    observedByteSize: z.number().int().positive(),
    verifiedAt: IsoDateTimeSchema,
    verifiedBy: z.string().trim().min(1).max(200),
  })
  .strict();

export const ReleaseArtifactSchema = z
  .object({
    id: ReleaseArtifactIdSchema,
    applicationId: ApplicationIdSchema,
    campaignId: CampaignIdSchema,
    platform: ReleasePlatformSchema,
    kind: ReleaseArtifactKindSchema,
    version: z.string().min(1),
    build: z.string().min(1),
    downloadUrl: z.url(),
    sha256: Sha256Schema,
    byteSize: z.number().int().positive(),
    ci: ReleaseCiProvenanceSchema,
    status: ReleaseArtifactStatusSchema,
    revision: z.number().int().positive(),
    verification: ReleaseArtifactVerificationSchema.nullable(),
    createdBy: z.string().min(1),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();

export type RegisterReleaseArtifactRequest = z.infer<
  typeof RegisterReleaseArtifactRequestSchema
>;
export type VerifyReleaseArtifactRequest = z.infer<
  typeof VerifyReleaseArtifactRequestSchema
>;
export type ReleaseArtifact = z.infer<typeof ReleaseArtifactSchema>;
export type ReleasePlatform = z.infer<typeof ReleasePlatformSchema>;
export type ReleaseCiProvenance = z.infer<typeof ReleaseCiProvenanceSchema>;
export type ReleaseArtifactAttestationEvidence = z.infer<
  typeof ReleaseArtifactAttestationEvidenceSchema
>;
export type ReleaseTestEvidence = z.infer<typeof ReleaseTestEvidenceSchema>;
