import { z } from "zod";

export const marketScoutingCapability = "marketing.scout";
export const MARKET_SCOUTING_POLICY_VERSION = 1 as const;
export const MARKET_SCOUTING_DEFAULT_CADENCE_HOURS = 6 as const;
export const MARKET_SCOUTING_CYCLE_MAX_COST_MICROS = "500000" as const;
export const MARKET_SCOUTING_DAILY_MAX_COST_MICROS = "1000000" as const;

const CostMicrosSchema = z.string().regex(/^(0|[1-9][0-9]{0,17})$/);

export const MarketScoutingSourcePolicySchema = z
  .object({
    sourceId: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/),
    channel: z.string().trim().min(1).max(80),
    provider: z.string().trim().min(1).max(80),
    connectionId: z.uuid(),
    allowedHosts: z.array(z.string().trim().min(1).max(253)).min(1).max(30),
    discoveryUrls: z
      .array(
        z.url({ protocol: /^https$/, hostname: z.regexes.domain }).max(2_048),
      )
      .max(20),
    queries: z.array(z.string().trim().min(1).max(300)).min(1).max(20),
    maxSearches: z.number().int().min(0).max(12),
    maxPageReads: z.number().int().min(0).max(20),
    maxCandidates: z.number().int().min(0).max(50),
  })
  .strict();
export type MarketScoutingSourcePolicy = z.infer<
  typeof MarketScoutingSourcePolicySchema
>;

/** Caller-editable limits can only be reduced from the pilot ceiling. */
export const MarketScoutingLimitsSchema = z
  .object({
    maxSearches: z.number().int().min(0).max(12),
    maxPageReads: z.number().int().min(0).max(20),
    maxCandidates: z.number().int().min(0).max(50),
    maxCycleCostMicros: CostMicrosSchema,
    maxDailyCostMicros: CostMicrosSchema,
  })
  .strict()
  .superRefine((limits, context) => {
    if (
      BigInt(limits.maxCycleCostMicros) >
      BigInt(MARKET_SCOUTING_CYCLE_MAX_COST_MICROS)
    ) {
      context.addIssue({
        code: "custom",
        path: ["maxCycleCostMicros"],
        message: "Cycle limit exceeds the scouting pilot ceiling",
      });
    }
    if (
      BigInt(limits.maxDailyCostMicros) >
      BigInt(MARKET_SCOUTING_DAILY_MAX_COST_MICROS)
    ) {
      context.addIssue({
        code: "custom",
        path: ["maxDailyCostMicros"],
        message: "Daily limit exceeds the scouting pilot ceiling",
      });
    }
  });
export type MarketScoutingLimits = z.infer<typeof MarketScoutingLimitsSchema>;

/** Application policy content. Revision and lifecycle state are server-owned. */
export const MarketScoutingPolicyConfigSchema = z
  .object({
    schemaVersion: z.literal(MARKET_SCOUTING_POLICY_VERSION),
    cadenceHours: z.number().int().min(1).max(24),
    sources: z.array(MarketScoutingSourcePolicySchema).max(20),
    limits: MarketScoutingLimitsSchema,
  })
  .strict()
  .superRefine((policy, context) => {
    const seen = new Set<string>();
    policy.sources.forEach((source, index) => {
      if (seen.has(source.sourceId)) {
        context.addIssue({
          code: "custom",
          path: ["sources", index, "sourceId"],
          message: "A source can only be configured once per policy",
        });
      }
      seen.add(source.sourceId);
    });
    if (
      policy.sources.reduce((sum, source) => sum + source.maxSearches, 0) >
      policy.limits.maxSearches
    ) {
      context.addIssue({
        code: "custom",
        path: ["sources"],
        message: "Per-source search limits exceed the policy limit",
      });
    }
    if (
      policy.sources.reduce((sum, source) => sum + source.maxPageReads, 0) >
      policy.limits.maxPageReads
    ) {
      context.addIssue({
        code: "custom",
        path: ["sources"],
        message: "Per-source page-read limits exceed the policy limit",
      });
    }
    if (
      policy.sources.reduce((sum, source) => sum + source.maxCandidates, 0) >
      policy.limits.maxCandidates
    ) {
      context.addIssue({
        code: "custom",
        path: ["sources"],
        message: "Per-source candidate limits exceed the policy limit",
      });
    }
  });
export type MarketScoutingPolicyConfig = z.infer<
  typeof MarketScoutingPolicyConfigSchema
>;

export const MarketScoutingRunInputSchema = z
  .object({ schemaVersion: z.literal(MARKET_SCOUTING_POLICY_VERSION) })
  .strict();

export const MarketScoutingPreviewInputSchema = z
  .object({ config: MarketScoutingPolicyConfigSchema })
  .strict();
export const MarketScoutingActivationInputSchema = z
  .object({
    requestId: z.uuid(),
    previewDigest: z.string().regex(/^[a-f0-9]{64}$/),
    config: MarketScoutingPolicyConfigSchema,
  })
  .strict();
export const MarketScoutingPauseInputSchema = z
  .object({ expectedRevision: z.number().int().positive() })
  .strict();

export const MarketScoutingSourceReadinessSchema = z.enum([
  "configured",
  "unsupported",
  "access_needed",
  "ready",
]);
export const MarketScoutingSourceOutcomeSchema = z.enum([
  "not_attempted",
  "succeeded",
  "empty",
  "partial",
  "blocked",
  "failed",
  "executing",
  "unknown",
]);
export const MarketScoutingCoverageSchema = z.enum([
  "none",
  "snippet",
  "full",
  "partial",
]);
const CostLineageShape = {
  costStatus: z.enum(["confirmed", "estimated", "unknown"]),
  costMicros: CostMicrosSchema.nullable(),
};
function validateCostLineage(
  cost: {
    costStatus: "confirmed" | "estimated" | "unknown";
    costMicros: string | null;
  },
  context: z.RefinementCtx,
) {
  if (cost.costStatus === "unknown" && cost.costMicros !== null) {
    context.addIssue({
      code: "custom",
      path: ["costMicros"],
      message: "Unknown cost must remain null, never zero",
    });
  }
  if (cost.costStatus !== "unknown" && cost.costMicros === null) {
    context.addIssue({
      code: "custom",
      path: ["costMicros"],
      message: "Confirmed or estimated cost requires an amount",
    });
  }
}

export const MarketScoutingSourceReceiptSchema = z
  .object({
    sourceId: z.string().min(1).max(120),
    channel: z.string().min(1).max(80),
    provider: z.string().min(1).max(80),
    connectionId: z.uuid().nullable(),
    sourceRevision: z.string().max(200).nullable(),
    authorityRevision: z.string().max(200).nullable(),
    readiness: MarketScoutingSourceReadinessSchema,
    outcome: MarketScoutingSourceOutcomeSchema,
    coverage: MarketScoutingCoverageSchema,
    queryCount: z.number().int().nonnegative(),
    pageReadCount: z.number().int().nonnegative(),
    candidateCount: z.number().int().nonnegative(),
    duplicateCount: z.number().int().nonnegative(),
    ...CostLineageShape,
    lastAttemptAt: z.iso.datetime().nullable(),
    lastSuccessAt: z.iso.datetime().nullable(),
    latestSourceAt: z.iso.datetime().nullable(),
    evidenceIds: z.array(z.uuid()).max(100),
    nextDueAt: z.iso.datetime().nullable(),
    errorCode: z.string().max(100).nullable(),
    errorSummary: z.string().max(500).nullable(),
    policyDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()
  .superRefine((receipt, context) => {
    validateCostLineage(receipt, context);
    if (
      ["unknown", "executing"].includes(receipt.outcome) &&
      receipt.costStatus !== "unknown"
    ) {
      context.addIssue({
        code: "custom",
        path: ["costStatus"],
        message:
          "Executing or unknown source outcomes require unknown cost lineage",
      });
    }
  });
export type MarketScoutingSourceReceipt = z.infer<
  typeof MarketScoutingSourceReceiptSchema
>;

export const MarketScoutingCycleReceiptSchema = z
  .object({
    id: z.uuid(),
    applicationId: z.uuid(),
    policyRevision: z.number().int().positive(),
    cycleKey: z.string().min(1).max(200),
    scheduleId: z.uuid().nullable(),
    runId: z.uuid().nullable(),
    status: z.enum([
      "admitted",
      "executing",
      "completed",
      "partial",
      "failed",
      "unknown",
    ]),
    startedAt: z.iso.datetime(),
    finishedAt: z.iso.datetime().nullable(),
    nextDueAt: z.iso.datetime().nullable(),
    searchCount: z.number().int().nonnegative(),
    pageReadCount: z.number().int().nonnegative(),
    candidateCount: z.number().int().nonnegative(),
    duplicateCount: z.number().int().nonnegative(),
    ...CostLineageShape,
    policyDigest: z.string().regex(/^[a-f0-9]{64}$/),
    sources: z.array(MarketScoutingSourceReceiptSchema).max(20),
  })
  .strict()
  .superRefine((receipt, context) => {
    validateCostLineage(receipt, context);
    const sourceIds = new Set<string>();
    let sourceCostMicros = 0n;
    const hasUnknownSourceCost = receipt.sources.some(
      (source) =>
        source.costStatus === "unknown" || source.outcome === "unknown",
    );
    receipt.sources.forEach((source, index) => {
      if (sourceIds.has(source.sourceId)) {
        context.addIssue({
          code: "custom",
          path: ["sources", index, "sourceId"],
          message: "A logical cycle can contain only one receipt per source",
        });
      }
      sourceIds.add(source.sourceId);
      if (source.policyDigest !== receipt.policyDigest) {
        context.addIssue({
          code: "custom",
          path: ["sources", index, "policyDigest"],
          message: "Source and cycle receipts must reference the same policy",
        });
      }
      if (source.costStatus === "unknown") {
        return;
      } else if (source.costMicros !== null) {
        sourceCostMicros += BigInt(source.costMicros);
      }
    });
    if (hasUnknownSourceCost && receipt.costStatus !== "unknown") {
      context.addIssue({
        code: "custom",
        path: ["costStatus"],
        message:
          "A cycle with an unknown source cost cannot claim a known total",
      });
    }
    if (
      receipt.costStatus !== "unknown" &&
      receipt.costMicros !== null &&
      BigInt(receipt.costMicros) < sourceCostMicros
    ) {
      context.addIssue({
        code: "custom",
        path: ["costMicros"],
        message: "Cycle cost must cover all known source costs",
      });
    }
  });
export type MarketScoutingCycleReceipt = z.infer<
  typeof MarketScoutingCycleReceiptSchema
>;

/** UTC-day summary shown beside the existing experiment observation. */
export const MarketScoutingDailySummarySchema = z
  .object({
    day: z.iso.date(),
    coverage: z.enum(["complete", "partial"]),
    state: z.enum([
      "not_configured",
      "paused",
      "not_due",
      "unchanged",
      "observed",
      "partial",
      "failed",
      "running",
      "unknown",
    ]),
    activeCycleCount: z.number().int().nonnegative(),
    cycleCount: z.number().int().nonnegative().nullable(),
    successfulSourceCount: z.number().int().nonnegative().nullable(),
    blockedSourceCount: z.number().int().nonnegative().nullable(),
    failedSourceCount: z.number().int().nonnegative().nullable(),
    newEvidenceCount: z.number().int().nonnegative().nullable(),
    duplicateEvidenceCount: z.number().int().nonnegative().nullable(),
    findingCount: z.number().int().nonnegative().nullable(),
    costStatus: z.enum(["confirmed", "estimated", "unknown"]),
    costMicros: CostMicrosSchema.nullable(),
    latestAttemptAt: z.iso.datetime().nullable(),
    latestSuccessAt: z.iso.datetime().nullable(),
    latestSourceAt: z.iso.datetime().nullable(),
    nextDueAt: z.iso.datetime().nullable(),
    nextAction: z.string().trim().min(1).max(500),
  })
  .strict()
  .superRefine((summary, context) => {
    validateCostLineage(summary, context);
    if (
      summary.state === "not_configured" &&
      summary.cycleCount !== null &&
      summary.cycleCount !== 0
    ) {
      context.addIssue({
        code: "custom",
        path: ["cycleCount"],
        message: "An unconfigured daily view cannot contain cycles",
      });
    }
    if (
      ["running", "unknown"].includes(summary.state) &&
      summary.costStatus !== "unknown"
    ) {
      context.addIssue({
        code: "custom",
        path: ["costStatus"],
        message: "A running daily view must keep cost unknown",
      });
    }
    if (summary.coverage === "partial" && summary.costStatus !== "unknown") {
      context.addIssue({
        code: "custom",
        path: ["costStatus"],
        message: "Partial daily history cannot claim a complete cost total",
      });
    }
    if (
      summary.coverage === "partial" &&
      [
        summary.cycleCount,
        summary.successfulSourceCount,
        summary.blockedSourceCount,
        summary.failedSourceCount,
        summary.newEvidenceCount,
        summary.duplicateEvidenceCount,
      ].some((count) => count !== null)
    ) {
      context.addIssue({
        code: "custom",
        path: ["coverage"],
        message: "Partial history must not present incomplete totals as exact",
      });
    }
  });
export type MarketScoutingDailySummary = z.infer<
  typeof MarketScoutingDailySummarySchema
>;

export const MarketScoutingFindingProjectionSchema = z
  .object({
    evidenceId: z.uuid(),
    observationId: z.uuid(),
    opportunityId: z.uuid(),
    hypothesisId: z.uuid(),
    rank: z.number().min(0).max(1),
    claim: z.string().trim().min(1).max(2_000),
    sourceUrl: z.url({ protocol: /^https$/ }).max(2_048),
    sourceDate: z.iso.datetime().nullable(),
    sourceDateUnknown: z.boolean(),
  })
  .strict();
export type MarketScoutingFindingProjection = z.infer<
  typeof MarketScoutingFindingProjectionSchema
>;
export const MarketScoutingFindingProjectionCheckpointSchema = z
  .object({
    disposition: z.enum(["projected", "superseded"]),
    authorizingPolicyRevision: z.number().int().positive().nullable(),
    supersededByPolicyRevision: z.number().int().positive().nullable(),
    supersededReason: z.literal("policy_changed").nullable(),
    findingCount: z.number().int().nonnegative(),
    rejectedCount: z.number().int().nonnegative(),
    findings: z.array(MarketScoutingFindingProjectionSchema).max(100),
  })
  .strict();
export type MarketScoutingFindingProjectionCheckpoint = z.infer<
  typeof MarketScoutingFindingProjectionCheckpointSchema
>;

const MarketScoutingStatusSourceSchema = z
  .object({
    sourceId: z.string().min(1).max(120),
    channel: z.string().min(1).max(80),
    provider: z.string().min(1).max(80),
    connectionId: z.uuid(),
    readiness: z.enum(["configured", "unsupported", "access_needed"]),
    authorityRevision: z.string().max(200).nullable(),
    reason: z.string().max(500).nullable(),
  })
  .strict();

export const MarketScoutingPreviewResponseSchema = z
  .object({
    applicationId: z.uuid(),
    companyId: z.uuid(),
    policyDigest: z.string().regex(/^[a-f0-9]{64}$/),
    previewDigest: z.string().regex(/^[a-f0-9]{64}$/),
    expectedRevision: z.number().int().positive().nullable(),
    expectedLifecycle: z.enum(["active", "paused"]).nullable(),
    config: MarketScoutingPolicyConfigSchema,
    sources: z.array(MarketScoutingStatusSourceSchema).max(20),
    cadenceHours: z.number().int().min(1).max(24),
    limits: MarketScoutingLimitsSchema,
    activatable: z.boolean(),
    blockers: z.array(z.string().min(1).max(200)).max(100),
    createdAt: z.iso.datetime(),
  })
  .strict();
export type MarketScoutingPreviewResponse = z.infer<
  typeof MarketScoutingPreviewResponseSchema
>;

export const MarketScoutingStatusSchema = z
  .object({
    applicationId: z.uuid(),
    activeCycleCount: z.number().int().nonnegative(),
    policy: z
      .object({
        revision: z.number().int().positive(),
        digest: z.string().regex(/^[a-f0-9]{64}$/),
        lifecycle: z.enum(["active", "paused"]),
        config: MarketScoutingPolicyConfigSchema,
      })
      .strict()
      .nullable(),
    schedule: z
      .object({
        id: z.uuid(),
        enabled: z.boolean(),
        cronExpression: z.string().min(1).max(200),
        timezone: z.string().min(1).max(100),
      })
      .strict()
      .nullable(),
    nextDueAt: z.iso.datetime().nullable(),
    readiness: z
      .object({
        activatable: z.boolean(),
        blockers: z.array(z.string().min(1).max(200)).max(100),
        sources: z.array(MarketScoutingStatusSourceSchema).max(20),
      })
      .strict(),
    forumConnections: z
      .array(
        z
          .object({
            id: z.uuid(),
            displayName: z.string().min(1).max(200),
            accountIdentity: z.string().min(1).max(500),
            enabled: z.boolean(),
            healthStatus: z.string().min(1).max(80),
          })
          .strict(),
      )
      .max(100),
    latestAttemptAt: z.iso.datetime().nullable(),
    latestSuccessAt: z.iso.datetime().nullable(),
    latest: MarketScoutingCycleReceiptSchema.nullable(),
    sources: z.array(MarketScoutingSourceReceiptSchema).max(20),
    history: z.array(MarketScoutingCycleReceiptSchema).max(20),
    dailySummary: MarketScoutingDailySummarySchema,
    findings: z.array(MarketScoutingFindingProjectionSchema).max(20),
  })
  .strict();
export type MarketScoutingStatus = z.infer<typeof MarketScoutingStatusSchema>;
