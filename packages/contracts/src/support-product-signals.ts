import { z } from "zod";
import { ApplicationIdSchema } from "./identifiers.js";

export const supportProductSignalStatementLimit = 500;
export const SupportProductSignalExtractLabelInputSchema = z
  .object({
    sourceEvidenceId: z.uuid(),
    signalKind: z.enum(["bug", "feature_request", "pain"]),
  })
  .strict();
export const supportProductSignalExtractLabelsCapability =
  "support.product_signals.extract_labels" as const;
export const SupportProductSignalExtractLabelsInputSchema = z
  .object({
    endpointId: z.uuid(),
    limit: z.number().int().min(1).max(25).default(10),
  })
  .strict();
export type SupportProductSignalExtractLabelsInput = z.infer<
  typeof SupportProductSignalExtractLabelsInputSchema
>;
export const SupportProductSignalExtractLabelsOutputSchema = z
  .object({
    signalIds: z.array(z.uuid()).max(25),
    candidateCount: z.number().int().nonnegative(),
    processedCount: z.number().int().nonnegative(),
    refusedCount: z.number().int().nonnegative(),
    stoppedReason: z
      .enum(["cancelled", "platform_stopped", "capability_killed"])
      .nullable(),
  })
  .strict();
export type SupportProductSignalExtractLabelInput = z.infer<
  typeof SupportProductSignalExtractLabelInputSchema
>;
export const supportProductSignalEvidenceLimit = 20;
export const supportProductClusterMemberLimit = 25;
export const supportRoadmapLineageSourceLimit = 500;
export const supportProductClusterTitleLimit = 120;
export const supportProductClusterSummaryLimit = 1_000;

export const SupportProductSignalKindSchema = z.enum([
  "bug",
  "feature_request",
  "pain",
  "language",
  "satisfaction",
  "release_regression",
]);
export type SupportProductSignalKind = z.infer<
  typeof SupportProductSignalKindSchema
>;

export const SupportProductSignalStatusSchema = z.enum([
  "proposed",
  "validated",
  "rejected",
  "superseded",
]);
export type SupportProductSignalStatus = z.infer<
  typeof SupportProductSignalStatusSchema
>;

export const SupportProductExtractorKindSchema = z.enum([
  "human",
  "agent",
  "deterministic",
]);

const LocaleSchema = z
  .string()
  .min(2)
  .max(35)
  .regex(/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/);

const ExtractorIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

const ExtractorRevisionSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/);

export const SupportProductExtractorSchema = z
  .object({
    kind: SupportProductExtractorKindSchema,
    id: ExtractorIdSchema,
    revision: ExtractorRevisionSchema,
  })
  .strict();
export type SupportProductExtractor = z.infer<
  typeof SupportProductExtractorSchema
>;

const privateTextPatterns: ReadonlyArray<readonly [string, RegExp]> = [
  ["email", /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/iu],
  ["phone", /(?<!\d)(?:\+\d[\d ()-]{7,}\d|\(\d{2,4}\)[\d ()-]{6,}\d)/],
  ["url", /https?:\/\/\S+/iu],
  ["attachment", /\b(?:data:|attachment:\/\/|cid:)\S+/iu],
  [
    "token",
    /\b(?:bearer\s+[A-Za-z0-9._~+/-]{8,}|sk_(?:live|test)_[A-Za-z0-9]+|(?:api[_-]?key|access[_-]?token)\s*[:=]\s*\S+)/iu,
  ],
];

export function supportProductPrivateTextIssue(value: string): string | null {
  for (const [kind, pattern] of privateTextPatterns) {
    if (pattern.test(value)) return kind;
  }
  return null;
}

function rejectPrivateText(
  value: string,
  context: z.RefinementCtx,
  path: string,
): void {
  const issue = supportProductPrivateTextIssue(value);
  if (!issue) return;
  context.addIssue({
    code: "custom",
    path: [path],
    message: `Support product text contains disallowed ${issue} content`,
  });
}

const EvidenceIdListSchema = z
  .array(z.uuid())
  .min(1)
  .max(supportProductSignalEvidenceLimit)
  .superRefine((ids, context) => {
    if (new Set(ids).size !== ids.length) {
      context.addIssue({
        code: "custom",
        message: "Source evidence ids must be unique",
      });
    }
  });

function availableLineageIdListSchema(max: number, label: string) {
  return z
    .array(z.uuid())
    .min(1)
    .max(max)
    .transform((ids) => ids.map((id) => id.toLowerCase()))
    .superRefine((ids, context) => {
      for (let index = 1; index < ids.length; index += 1) {
        const previous = ids[index - 1];
        const current = ids[index];
        if (
          previous !== undefined &&
          current !== undefined &&
          previous >= current
        ) {
          context.addIssue({
            code: "custom",
            path: [index],
            message: `${label} must be unique and sorted by lowercase UUID`,
          });
        }
      }
    });
}

const AvailableClusterVersionSchema = z.number().int().positive();

const OccurredRangeSchema = z
  .object({
    start: z.iso.datetime(),
    end: z.iso.datetime(),
  })
  .strict()
  .superRefine((value, context) => {
    if (Date.parse(value.end) < Date.parse(value.start)) {
      context.addIssue({
        code: "custom",
        path: ["end"],
        message: "Occurrence range end cannot precede its start",
      });
    }
  });

const SupportProductSignalBodySchema = z
  .object({
    signalKind: SupportProductSignalKindSchema,
    statement: z.string().trim().min(1).max(supportProductSignalStatementLimit),
    sourceEvidenceIds: EvidenceIdListSchema,
    confidence: z.number().min(0).max(1),
    extractor: SupportProductExtractorSchema,
    locale: LocaleSchema.nullable().default(null),
    appVersion: z.string().trim().min(1).max(100).nullable().default(null),
    occurredAt: OccurredRangeSchema,
    releaseId: z.uuid().nullable().default(null),
  })
  .strict()
  .superRefine((value, context) => {
    rejectPrivateText(value.statement, context, "statement");
    if (value.signalKind !== "release_regression" && value.releaseId !== null) {
      context.addIssue({
        code: "custom",
        path: ["releaseId"],
        message: "Only release regressions carry a release reference",
      });
    }
  });

export const SupportProductSignalProposeInputSchema = z
  .object({
    requestId: z.uuid(),
  })
  .strict()
  .and(SupportProductSignalBodySchema);
export type SupportProductSignalProposeInput = z.infer<
  typeof SupportProductSignalProposeInputSchema
>;

export const SupportProductSignalDispositionInputSchema = z
  .object({
    requestId: z.uuid(),
    expectedVersion: z.number().int().positive(),
    status: z.enum(["validated", "rejected"]),
    reason: z.string().trim().min(1).max(500),
  })
  .strict()
  .superRefine((value, context) => {
    rejectPrivateText(value.reason, context, "reason");
  });
export type SupportProductSignalDispositionInput = z.infer<
  typeof SupportProductSignalDispositionInputSchema
>;

export const SupportProductSignalSupersedeInputSchema = z
  .object({
    requestId: z.uuid(),
    expectedVersion: z.number().int().positive(),
    replacement: SupportProductSignalBodySchema,
  })
  .strict();
export type SupportProductSignalSupersedeInput = z.infer<
  typeof SupportProductSignalSupersedeInputSchema
>;

export const SupportProductSignalSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    signalKind: SupportProductSignalKindSchema,
    statement: z
      .string()
      .min(1)
      .max(supportProductSignalStatementLimit)
      .nullable(),
    sourceEvidenceIds: z.array(z.uuid()).max(supportProductSignalEvidenceLimit),
    confidence: z.number().min(0).max(1),
    extractor: SupportProductExtractorSchema,
    locale: LocaleSchema.nullable(),
    appVersion: z.string().min(1).max(100).nullable(),
    occurredAt: OccurredRangeSchema,
    releaseId: z.uuid().nullable(),
    releaseLinked: z.boolean(),
    status: SupportProductSignalStatusSchema,
    version: z.number().int().positive(),
    canonicalSha256: z.string().regex(/^[a-f0-9]{64}$/),
    supersedesSignalId: z.uuid().nullable(),
    recallBlocked: z.boolean(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .strict();
export type SupportProductSignal = z.infer<typeof SupportProductSignalSchema>;

export const SupportProductSignalEventSchema = z
  .object({
    signalId: z.uuid(),
    sequence: z.number().int().positive(),
    requestId: z.uuid(),
    requestSha256: z.string().regex(/^[a-f0-9]{64}$/),
    kind: z.enum(["proposed", "validated", "rejected", "superseded"]),
    status: SupportProductSignalStatusSchema,
    actorId: z.string().min(1).max(500),
    createdAt: z.iso.datetime(),
  })
  .strict();
export type SupportProductSignalEvent = z.infer<
  typeof SupportProductSignalEventSchema
>;

export const SupportProductClusterEventSchema = z
  .object({
    clusterId: z.uuid(),
    sequence: z.number().int().positive(),
    requestId: z.uuid(),
    requestSha256: z.string().regex(/^[a-f0-9]{64}$/),
    kind: z.enum([
      "proposed",
      "validated",
      "rejected",
      "superseded",
      "materialized",
    ]),
    status: SupportProductSignalStatusSchema,
    actorId: z.string().min(1).max(500),
    createdAt: z.iso.datetime(),
  })
  .strict();
export type SupportProductClusterEvent = z.infer<
  typeof SupportProductClusterEventSchema
>;

export const SupportProductClusterProposeInputSchema = z
  .object({
    requestId: z.uuid(),
    signalKind: SupportProductSignalKindSchema,
    title: z.string().trim().min(1).max(supportProductClusterTitleLimit),
    summary: z.string().trim().min(1).max(supportProductClusterSummaryLimit),
    memberSignalIds: z
      .array(z.uuid())
      .min(1)
      .max(supportProductClusterMemberLimit),
    extractor: SupportProductExtractorSchema,
    locale: LocaleSchema.nullable().default(null),
    appVersion: z.string().trim().min(1).max(100).nullable().default(null),
  })
  .strict()
  .superRefine((value, context) => {
    if (new Set(value.memberSignalIds).size !== value.memberSignalIds.length) {
      context.addIssue({
        code: "custom",
        path: ["memberSignalIds"],
        message: "Cluster members must be unique",
      });
    }
    rejectPrivateText(value.title, context, "title");
    rejectPrivateText(value.summary, context, "summary");
  });
export type SupportProductClusterProposeInput = z.infer<
  typeof SupportProductClusterProposeInputSchema
>;

export const SupportProductClusterDispositionInputSchema = z
  .object({
    requestId: z.uuid(),
    expectedVersion: z.number().int().positive(),
    status: z.enum(["validated", "rejected", "superseded"]),
    reason: z.string().trim().min(1).max(500),
  })
  .strict()
  .superRefine((value, context) => {
    rejectPrivateText(value.reason, context, "reason");
  });
export type SupportProductClusterDispositionInput = z.infer<
  typeof SupportProductClusterDispositionInputSchema
>;

export const SupportProductClusterSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    signalKind: SupportProductSignalKindSchema,
    title: z.string().min(1).max(supportProductClusterTitleLimit).nullable(),
    summary: z
      .string()
      .min(1)
      .max(supportProductClusterSummaryLimit)
      .nullable(),
    memberSignalIds: z.array(z.uuid()).max(supportProductClusterMemberLimit),
    sourceEvidenceIds: z.array(z.uuid()),
    version: z.number().int().positive(),
    status: SupportProductSignalStatusSchema,
    firstSeenAt: z.iso.datetime(),
    lastSeenAt: z.iso.datetime(),
    distinctSourceCount: z.number().int().nonnegative(),
    locale: LocaleSchema.nullable(),
    appVersion: z.string().min(1).max(100).nullable(),
    canonicalSha256: z.string().regex(/^[a-f0-9]{64}$/),
    extractor: SupportProductExtractorSchema,
    recallBlocked: z.boolean(),
    createdAt: z.iso.datetime(),
    validatedAt: z.iso.datetime().nullable(),
  })
  .strict();
export type SupportProductCluster = z.infer<typeof SupportProductClusterSchema>;

export const SupportProductPainMappingSchema = z.enum(["usability", "other"]);
export const SupportProductLanguageMappingSchema = z.enum(["content", "other"]);
export const SupportProductSatisfactionMappingSchema = z.enum(["other"]);

export const SupportProductMaterializeInputSchema = z
  .object({
    requestId: z.uuid(),
    expectedVersion: z.number().int().positive(),
    painCategory: SupportProductPainMappingSchema.nullable().default(null),
    languageCategory:
      SupportProductLanguageMappingSchema.nullable().default(null),
    satisfactionCategory:
      SupportProductSatisfactionMappingSchema.nullable().default(null),
    platform: z
      .enum(["ios", "android", "web", "other"])
      .nullable()
      .default(null),
  })
  .strict();
export type SupportProductMaterializeInput = z.infer<
  typeof SupportProductMaterializeInputSchema
>;

export const SupportProductMaterializationSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    clusterId: z.uuid(),
    clusterVersion: z.number().int().positive(),
    clusterSha256: z.string().regex(/^[a-f0-9]{64}$/),
    feedbackId: z.uuid(),
    evidenceId: z.uuid(),
    category: z.enum([
      "feature_request",
      "bug_report",
      "usability",
      "content",
      "other",
    ]),
    createdAt: z.iso.datetime(),
  })
  .strict();
export type SupportProductMaterialization = z.infer<
  typeof SupportProductMaterializationSchema
>;

export const SupportRoadmapLineageUnavailableReasonSchema = z.enum([
  "ambiguous_receipt",
  "feedback_mismatch",
  "cluster_changed",
  "member_invalid",
  "member_limit_exceeded",
  "source_unavailable",
  "source_limit_exceeded",
]);
export type SupportRoadmapLineageUnavailableReason = z.infer<
  typeof SupportRoadmapLineageUnavailableReasonSchema
>;

export const SupportRoadmapLineageSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("available"),
      materializationId: z.uuid(),
      feedbackId: z.uuid(),
      clusterId: z.uuid(),
      recordedClusterVersion: AvailableClusterVersionSchema.max(
        // The recorded revision needs a representable safe integer successor.
        Number.MAX_SAFE_INTEGER - 1,
      ),
      currentClusterVersion: AvailableClusterVersionSchema.max(
        Number.MAX_SAFE_INTEGER,
      ),
      signalIds: availableLineageIdListSchema(
        supportProductClusterMemberLimit,
        "Signal ids",
      ),
      sourceEvidenceIds: availableLineageIdListSchema(
        supportRoadmapLineageSourceLimit,
        "Source evidence ids",
      ),
    })
    .strict()
    .superRefine((value, context) => {
      if (value.currentClusterVersion !== value.recordedClusterVersion + 1) {
        context.addIssue({
          code: "custom",
          path: ["currentClusterVersion"],
          message:
            "Current cluster version must immediately follow the recorded version",
        });
      }
    }),
  z
    .object({
      status: z.literal("unavailable"),
      materializationId: z.uuid().nullable(),
      feedbackId: z.uuid().nullable(),
      clusterId: z.uuid().nullable(),
      recordedClusterVersion: z.number().int().positive().nullable(),
      currentClusterVersion: z.number().int().positive().nullable(),
      reason: SupportRoadmapLineageUnavailableReasonSchema,
      signalIds: z.array(z.uuid()).length(0),
      sourceEvidenceIds: z.array(z.uuid()).length(0),
    })
    .strict()
    .superRefine((value, context) => {
      if (value.reason !== "ambiguous_receipt") return;
      for (const field of [
        "materializationId",
        "clusterId",
        "recordedClusterVersion",
        "currentClusterVersion",
      ] as const) {
        if (value[field] !== null) {
          context.addIssue({
            code: "custom",
            path: [field],
            message:
              "Ambiguous receipt lineage cannot identify a materialization",
          });
        }
      }
    }),
]);
export type SupportRoadmapLineage = z.infer<typeof SupportRoadmapLineageSchema>;
