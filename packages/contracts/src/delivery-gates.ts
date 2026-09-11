import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import { ApplicationIdSchema, EvidenceIdSchema } from "./identifiers.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

/** Full lowercase Git object ID (SHA-1 or SHA-256); never a branch/tag substitute. */
const DeliveryGateCommitShaSchema = z
  .string()
  .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);

const RepoRelativePathSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(
    (value) =>
      !value.startsWith("/") &&
      !value.includes("\\") &&
      !value.split("/").some((segment) => segment === "." || segment === ".."),
    { message: "Path must be repository-relative without traversal" },
  );

const HttpsCredentialFreeUrlSchema = z.url().superRefine((value, context) => {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    context.addIssue({ code: "custom", message: "URL is invalid" });
    return;
  }
  if (parsed.protocol !== "https:") {
    context.addIssue({ code: "custom", message: "URL must use HTTPS" });
  }
  if (parsed.username || parsed.password) {
    context.addIssue({
      code: "custom",
      message: "URL must not include credentials",
    });
  }
  if (parsed.search || parsed.hash) {
    context.addIssue({
      code: "custom",
      message: "URL must not include query parameters or fragments",
    });
  }
});

export const DeliveryGateSourceKindSchema = z.enum([
  "tests",
  "coverage",
  "static_analysis",
  "dependencies",
  "mobile",
  "build",
]);
export type DeliveryGateSourceKind = z.infer<
  typeof DeliveryGateSourceKindSchema
>;

export const DeliveryGateSourceStatusSchema = z.enum([
  "passed",
  "failed",
  "error",
  "cancelled",
  "skipped",
  "not_run",
  "unsupported",
]);
export type DeliveryGateSourceStatus = z.infer<
  typeof DeliveryGateSourceStatusSchema
>;

export const DeliveryGateSeveritySchema = z.enum([
  "critical",
  "high",
  "medium",
  "low",
  "unknown",
]);
export type DeliveryGateSeverity = z.infer<typeof DeliveryGateSeveritySchema>;

const DeliveryGateSeverityCountsSchema = z
  .object({
    critical: z.number().int().nonnegative(),
    high: z.number().int().nonnegative(),
    medium: z.number().int().nonnegative(),
    low: z.number().int().nonnegative(),
    unknown: z.number().int().nonnegative(),
  })
  .strict();
export type DeliveryGateSeverityCounts = z.infer<
  typeof DeliveryGateSeverityCountsSchema
>;

export const DeliveryGateActorSchema = z
  .object({
    kind: z.enum(["human", "agent", "system", "bot"]),
    id: z.string().trim().min(1).max(300),
  })
  .strict();
export type DeliveryGateActor = z.infer<typeof DeliveryGateActorSchema>;

export const DeliveryGateFindingSchema = z
  .object({
    fingerprint: Sha256Schema,
    tool: z.string().trim().min(1).max(200),
    ruleId: z.string().trim().min(1).max(300),
    severity: DeliveryGateSeveritySchema,
    path: RepoRelativePathSchema.nullable(),
    location: z.string().trim().min(1).max(80).nullable().default(null),
    packageIdentity: z.string().trim().min(1).max(300).nullable(),
  })
  .strict();
export type DeliveryGateFinding = z.infer<typeof DeliveryGateFindingSchema>;

const DeliveryGateTestSourceSchema = z
  .object({
    kind: z.literal("tests"),
    status: DeliveryGateSourceStatusSchema,
    passed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    errored: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative().nullable(),
    suiteCount: z.number().int().nonnegative(),
  })
  .strict();

const DeliveryGateCoverageCountsSchema = z
  .object({
    covered: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  })
  .strict()
  .refine((value) => value.covered <= value.total, {
    message: "covered cannot exceed total",
  });

const DeliveryGateCoverageSourceSchema = z
  .object({
    kind: z.literal("coverage"),
    status: DeliveryGateSourceStatusSchema,
    lines: DeliveryGateCoverageCountsSchema,
    branches: DeliveryGateCoverageCountsSchema,
    functions: DeliveryGateCoverageCountsSchema,
    statements: DeliveryGateCoverageCountsSchema,
  })
  .strict();

const DeliveryGateStaticAnalysisSourceSchema = z
  .object({
    kind: z.literal("static_analysis"),
    status: DeliveryGateSourceStatusSchema,
    tool: z.string().trim().min(1).max(200),
    toolVersion: z.string().trim().min(1).max(100).nullable(),
    findings: z.array(DeliveryGateFindingSchema).max(500),
    severityCounts: DeliveryGateSeverityCountsSchema,
  })
  .strict();

const DeliveryGateDependencySourceSchema = z
  .object({
    kind: z.literal("dependencies"),
    status: DeliveryGateSourceStatusSchema,
    tool: z.string().trim().min(1).max(200),
    toolVersion: z.string().trim().min(1).max(100).nullable(),
    findings: z.array(DeliveryGateFindingSchema).max(500),
    severityCounts: DeliveryGateSeverityCountsSchema,
  })
  .strict();

const DeliveryGateMobileSourceSchema = z
  .object({
    kind: z.literal("mobile"),
    status: DeliveryGateSourceStatusSchema,
    platform: z.enum(["ios", "android"]),
    testKind: z.string().trim().min(1).max(100),
    passed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    errored: z.number().int().nonnegative(),
  })
  .strict();

const DeliveryGateBuildSourceSchema = z
  .object({
    kind: z.literal("build"),
    status: DeliveryGateSourceStatusSchema,
    artifactId: z.string().trim().min(1).max(300),
    sha256: Sha256Schema.nullable(),
  })
  .strict();

export const DeliveryGateSourceSchema = z.discriminatedUnion("kind", [
  DeliveryGateTestSourceSchema,
  DeliveryGateCoverageSourceSchema,
  DeliveryGateStaticAnalysisSourceSchema,
  DeliveryGateDependencySourceSchema,
  DeliveryGateMobileSourceSchema,
  DeliveryGateBuildSourceSchema,
]);
export type DeliveryGateSource = z.infer<typeof DeliveryGateSourceSchema>;

export const DeliveryGateSourceArtifactFormatSchema = z.enum([
  "sarif",
  "osv",
  "coverage_summary",
  "test_summary",
]);

export const DeliveryGateSourceArtifactSchema = z
  .object({
    format: DeliveryGateSourceArtifactFormatSchema,
    tool: z.string().trim().min(1).max(200),
    toolVersion: z.string().trim().min(1).max(100).nullable(),
    sha256: Sha256Schema,
    byteSize: z
      .number()
      .int()
      .positive()
      .max(64 * 1024 * 1024),
    // Artifact evidence hydration is deliberately deferred. Accepting an ID
    // without application-scoped hydration would create a false provenance link.
    evidenceId: z.null(),
  })
  .strict();
export type DeliveryGateSourceArtifact = z.infer<
  typeof DeliveryGateSourceArtifactSchema
>;

export const DeliveryGateRepositorySchema = z
  .object({
    url: HttpsCredentialFreeUrlSchema,
    path: RepoRelativePathSchema.nullable(),
  })
  .strict();

export const DeliveryGateCiProvenanceSchema = z
  .object({
    provider: z.string().trim().min(1).max(100),
    runId: z.string().trim().min(1).max(300),
    runUrl: HttpsCredentialFreeUrlSchema,
    workflow: z.string().trim().min(1).max(300),
    attempt: z.number().int().positive(),
    startedAt: IsoDateTimeSchema,
    completedAt: IsoDateTimeSchema,
  })
  .strict();
export type DeliveryGateCiProvenance = z.infer<
  typeof DeliveryGateCiProvenanceSchema
>;

export const DeliveryGateReportSchema = z
  .object({
    requestId: z.uuid(),
    repository: DeliveryGateRepositorySchema,
    commitSha: DeliveryGateCommitShaSchema,
    ref: z.string().trim().min(1).max(300),
    ci: DeliveryGateCiProvenanceSchema,
    producer: DeliveryGateActorSchema,
    reviewer: DeliveryGateActorSchema.nullable(),
    sources: z.array(DeliveryGateSourceSchema).min(1).max(12),
    sourceArtifacts: z.array(DeliveryGateSourceArtifactSchema).max(12),
    completedAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((value, context) => {
    const kinds = value.sources.map((source) => source.kind);
    if (new Set(kinds).size !== kinds.length) {
      context.addIssue({
        code: "custom",
        path: ["sources"],
        message: "Each source kind may appear at most once per report",
      });
    }
  });
export type DeliveryGateReport = z.infer<typeof DeliveryGateReportSchema>;

export const DeliveryGateNonPassingOutcomeSchema = z.enum([
  "inconclusive",
  "failed",
]);
export type DeliveryGateNonPassingOutcome = z.infer<
  typeof DeliveryGateNonPassingOutcomeSchema
>;

export const DeliveryGateAllowedToolSchema = z
  .object({
    tool: z.string().trim().min(1).max(200),
    minVersion: z.string().trim().min(1).max(100).nullable(),
  })
  .strict();

export const DeliveryGatePolicySchema = z
  .object({
    policyKey: z.string().trim().min(1).max(200),
    revision: z.number().int().positive(),
    maxReportAgeSeconds: z.number().int().positive(),
    requiredSourceKinds: z.array(DeliveryGateSourceKindSchema).min(1).max(6),
    requireIndependentReview: z.boolean(),
    minTestCount: z.number().int().nonnegative(),
    minLineCoverageBps: z.number().int().min(0).max(10_000),
    minBranchCoverageBps: z.number().int().min(0).max(10_000),
    maxNewFindingsBySeverity: DeliveryGateSeverityCountsSchema,
    alwaysBlockSeverities: z.array(DeliveryGateSeveritySchema).max(5),
    nonPassingSourceHandling: z
      .object({
        skipped: DeliveryGateNonPassingOutcomeSchema,
        cancelled: DeliveryGateNonPassingOutcomeSchema,
        error: DeliveryGateNonPassingOutcomeSchema,
        unsupported: DeliveryGateNonPassingOutcomeSchema,
      })
      .strict(),
    baselineEvidenceId: EvidenceIdSchema.nullable(),
    baselineContentSha256: Sha256Schema.nullable(),
    allowedTools: z.array(DeliveryGateAllowedToolSchema).max(20),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      new Set(value.requiredSourceKinds).size !==
      value.requiredSourceKinds.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["requiredSourceKinds"],
        message: "requiredSourceKinds must be unique",
      });
    }
    if (
      new Set(value.alwaysBlockSeverities).size !==
      value.alwaysBlockSeverities.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["alwaysBlockSeverities"],
        message: "alwaysBlockSeverities must be unique",
      });
    }
    if (
      (value.baselineEvidenceId === null) !==
      (value.baselineContentSha256 === null)
    ) {
      context.addIssue({
        code: "custom",
        path: ["baselineEvidenceId"],
        message:
          "baselineEvidenceId and baselineContentSha256 must both be set or both be null",
      });
    }
    const toolNames = value.allowedTools.map((tool) => tool.tool);
    if (new Set(toolNames).size !== toolNames.length) {
      context.addIssue({
        code: "custom",
        path: ["allowedTools"],
        message: "allowedTools tool names must be unique",
      });
    }
  });
export type DeliveryGatePolicy = z.infer<typeof DeliveryGatePolicySchema>;

export const DeliveryGateBaselineSchema = z
  .object({
    evidenceId: EvidenceIdSchema,
    contentSha256: Sha256Schema,
    findingFingerprints: z.array(Sha256Schema).max(2_000),
  })
  .strict();
export type DeliveryGateBaseline = z.infer<typeof DeliveryGateBaselineSchema>;

export const DeliveryGateStatusSchema = z.enum([
  "passed",
  "failed",
  "inconclusive",
]);
export type DeliveryGateStatus = z.infer<typeof DeliveryGateStatusSchema>;

export const DeliveryGateIssueSchema = z
  .object({
    code: z.string().trim().min(1).max(200),
    path: z.string().trim().min(1).max(300),
    message: z.string().trim().min(1).max(500),
  })
  .strict();
export type DeliveryGateIssue = z.infer<typeof DeliveryGateIssueSchema>;

export const DeliveryGateSourceCoverageSchema = z
  .object({
    kind: DeliveryGateSourceKindSchema,
    status: DeliveryGateSourceStatusSchema,
  })
  .strict();

export const DeliveryGateFindingDeltaSchema = z
  .object({
    new: z.number().int().nonnegative(),
    resolved: z.number().int().nonnegative(),
    unchanged: z.number().int().nonnegative(),
  })
  .strict();

export const DeliveryGateDecisionSchema = z
  .object({
    status: DeliveryGateStatusSchema,
    issues: z.array(DeliveryGateIssueSchema),
    observedSources: z.array(DeliveryGateSourceCoverageSchema),
    findings: DeliveryGateFindingDeltaSchema,
    lineCoverageBps: z.number().int().min(0).max(10_000).nullable(),
    branchCoverageBps: z.number().int().min(0).max(10_000).nullable(),
    reportDigest: Sha256Schema,
    policyDigest: Sha256Schema,
    baselineEvidenceId: EvidenceIdSchema.nullable(),
    baselineContentSha256: Sha256Schema.nullable(),
    evaluatedAt: IsoDateTimeSchema,
  })
  .strict();
export type DeliveryGateDecision = z.infer<typeof DeliveryGateDecisionSchema>;

export const DELIVERY_GATE_EVIDENCE_SCHEMA_VERSION = "1.0.0" as const;

export const DeliveryGateEvidenceContentSchema = z
  .object({
    schemaVersion: z.literal(DELIVERY_GATE_EVIDENCE_SCHEMA_VERSION),
    evaluatorVersion: z.string().trim().min(1).max(50),
    applicationId: ApplicationIdSchema,
    requestId: z.uuid(),
    // Retain the canonical preimages so the gate is independently auditable.
    // The evidence store's byte limit is authoritative: oversized reports
    // fail closed instead of being reduced to a digest-only record.
    report: DeliveryGateReportSchema,
    policy: DeliveryGatePolicySchema,
    findingFingerprints: z.array(Sha256Schema).max(2_000),
    baseline: DeliveryGateBaselineSchema.nullable(),
    decision: DeliveryGateDecisionSchema,
  })
  .strict();
export type DeliveryGateEvidenceContent = z.infer<
  typeof DeliveryGateEvidenceContentSchema
>;

export const DeliveryGateEvaluationRequestSchema = z
  .object({
    report: DeliveryGateReportSchema,
    policy: DeliveryGatePolicySchema,
  })
  .strict();
export type DeliveryGateEvaluationRequest = z.infer<
  typeof DeliveryGateEvaluationRequestSchema
>;

export const DeliveryGateEvaluationResultSchema = z
  .object({
    evidenceId: EvidenceIdSchema,
    decision: DeliveryGateDecisionSchema,
  })
  .strict();
export type DeliveryGateEvaluationResult = z.infer<
  typeof DeliveryGateEvaluationResultSchema
>;
