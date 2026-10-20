import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  IntegrationConnectionIdSchema,
} from "./identifiers.js";

export const ownedReviewWindowDays = 30;
export const ownedReviewWindowMilliseconds = ownedReviewWindowDays * 86_400_000;
export const ownedReviewSampleLimit = 500;
export const ownedReviewCrashMentionsRuleId = "owned-review-crash-mentions";
export const ownedReviewCrashMentionsRuleVersion = "v1";
// Changing these screening bounds requires an explicit rule-version decision.
export const ownedReviewCrashMentionsLocaleMaxLength = 35;
export const ownedReviewCrashMentionsTextMaxLength = 4_000;
const count = z.number().int().nonnegative();
export const ownedReviewReportedLocalePattern = /^en(?:-[a-z0-9]{2,8})*$/i;
const uniqueEvidenceIds = (ids: readonly string[]) =>
  new Set(ids).size === ids.length;
export const OwnedReviewCrashLocaleGroupSchema = z
  .object({
    locale: z
      .string()
      .min(1)
      .max(ownedReviewCrashMentionsLocaleMaxLength)
      .regex(ownedReviewReportedLocalePattern),
    eligibleReviewCount: count.min(1).max(ownedReviewSampleLimit),
    matchedReviewCount: count.max(ownedReviewSampleLimit),
    eligibleEvidenceIds: EvidenceIdSchema.array().max(ownedReviewSampleLimit),
    matchedEvidenceIds: EvidenceIdSchema.array().max(ownedReviewSampleLimit),
  })
  .strict()
  .refine(
    (value) =>
      value.matchedReviewCount <= value.eligibleReviewCount &&
      value.eligibleEvidenceIds.length === value.eligibleReviewCount &&
      value.matchedEvidenceIds.length === value.matchedReviewCount &&
      uniqueEvidenceIds(value.eligibleEvidenceIds) &&
      uniqueEvidenceIds(value.matchedEvidenceIds) &&
      value.matchedEvidenceIds.every((id) =>
        value.eligibleEvidenceIds.includes(id),
      ),
    { message: "Locale-group counts and evidence IDs must agree" },
  );
export type OwnedReviewCrashLocaleGroup = z.infer<
  typeof OwnedReviewCrashLocaleGroupSchema
>;
export const OwnedReviewCrashMentionsSchema = z
  .object({
    ruleId: z.literal(ownedReviewCrashMentionsRuleId),
    ruleVersion: z.literal(ownedReviewCrashMentionsRuleVersion),
    eligibleReviewCount: count.max(ownedReviewSampleLimit),
    excludedReviewCount: count.max(ownedReviewSampleLimit),
    matchedReviewCount: count.max(ownedReviewSampleLimit),
    matchedEvidenceIds: EvidenceIdSchema.array().max(ownedReviewSampleLimit),
    localeBreakdown: OwnedReviewCrashLocaleGroupSchema.array()
      .max(ownedReviewSampleLimit)
      .optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.matchedReviewCount <= value.eligibleReviewCount &&
      value.matchedEvidenceIds.length === value.matchedReviewCount &&
      uniqueEvidenceIds(value.matchedEvidenceIds),
    { message: "Crash-term review counts and evidence IDs must agree" },
  );
export type OwnedReviewCrashMentions = z.infer<
  typeof OwnedReviewCrashMentionsSchema
>;
export const OwnedReviewSourceSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    name: z.string().min(1).max(500),
    state: z.enum(["unavailable", "never", "healthy", "stale", "failed"]),
    partial: z.boolean().nullable(),
    lastAttemptAt: IsoDateTimeSchema.nullable(),
    lastSuccessAt: IsoDateTimeSchema.nullable(),
    freshUntil: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type OwnedReviewSource = z.infer<typeof OwnedReviewSourceSchema>;
export const OwnedReviewCoverageSchema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    applicationId: ApplicationIdSchema,
    platform: z.literal("google_play"),
    externalAppId: z.string().min(1).nullable(),
    sampledAt: IsoDateTimeSchema,
    windowStart: IsoDateTimeSchema,
    windowEnd: IsoDateTimeSchema,
    state: z.enum([
      "unavailable",
      "no_data",
      "observed",
      "partial",
      "degraded",
      "stale",
    ]),
    source: OwnedReviewSourceSchema.nullable(),
    sampleLimitReached: z.boolean(),
    reviewCount: count.max(ownedReviewSampleLimit),
    ratedReviewCount: count.max(ownedReviewSampleLimit),
    unratedReviewCount: count.max(ownedReviewSampleLimit),
    invalidReviewCount: count.max(ownedReviewSampleLimit),
    averageRating: z.number().min(1).max(5).nullable(),
    ratingCounts: z
      .object({ 1: count, 2: count, 3: count, 4: count, 5: count })
      .strict(),
    evidenceIds: EvidenceIdSchema.array().max(ownedReviewSampleLimit),
    crashTermMentions: OwnedReviewCrashMentionsSchema.optional(),
  })
  .strict()
  .refine(
    (value) => {
      const evidenceIdSet = new Set(value.evidenceIds);
      const crashTermMentions = value.crashTermMentions;
      const localeBreakdown = crashTermMentions?.localeBreakdown;
      const localeEligibleIds = new Set<string>();
      const localeMatchedIds = new Set<string>();
      const localeBreakdownValid =
        crashTermMentions === undefined ||
        localeBreakdown === undefined ||
        (localeBreakdown.every((group, index) => {
          const previous = localeBreakdown[index - 1];
          if (previous && previous.locale >= group.locale) return false;
          for (const id of group.eligibleEvidenceIds) {
            if (localeEligibleIds.has(id) || !evidenceIdSet.has(id))
              return false;
            localeEligibleIds.add(id);
          }
          for (const id of group.matchedEvidenceIds) localeMatchedIds.add(id);
          return true;
        }) &&
          localeBreakdown.reduce(
            (sum, group) => sum + group.eligibleReviewCount,
            0,
          ) === crashTermMentions.eligibleReviewCount &&
          localeBreakdown.reduce(
            (sum, group) => sum + group.matchedReviewCount,
            0,
          ) === crashTermMentions.matchedReviewCount &&
          localeMatchedIds.size ===
            crashTermMentions.matchedEvidenceIds.length &&
          crashTermMentions.matchedEvidenceIds.every((id) =>
            localeMatchedIds.has(id),
          ));
      const rated = Object.values(value.ratingCounts).reduce(
        (sum, bucket) => sum + bucket,
        0,
      );
      const weighted =
        value.ratingCounts[1] +
        2 * value.ratingCounts[2] +
        3 * value.ratingCounts[3] +
        4 * value.ratingCounts[4] +
        5 * value.ratingCounts[5];
      return (
        rated === value.ratedReviewCount &&
        value.reviewCount === rated + value.unratedReviewCount &&
        value.reviewCount + value.invalidReviewCount <=
          ownedReviewSampleLimit &&
        (crashTermMentions === undefined ||
          (crashTermMentions.eligibleReviewCount +
            crashTermMentions.excludedReviewCount ===
            value.reviewCount &&
            localeBreakdownValid &&
            crashTermMentions.matchedEvidenceIds.every((id) =>
              evidenceIdSet.has(id),
            ))) &&
        value.evidenceIds.length === value.reviewCount &&
        evidenceIdSet.size === value.reviewCount &&
        value.averageRating === (rated === 0 ? null : weighted / rated) &&
        Date.parse(value.windowEnd) - Date.parse(value.windowStart) ===
          ownedReviewWindowMilliseconds &&
        value.windowEnd === value.sampledAt
      );
    },
    { message: "Owned-review counts, mean, evidence and window must agree" },
  );
export type OwnedReviewCoverage = z.infer<typeof OwnedReviewCoverageSchema>;

export function expectedOwnedReviewCoverageState(input: {
  sourceState: OwnedReviewSource["state"];
  sourcePartial: boolean | null;
  invalidReviewCount: number;
  sampleLimitReached: boolean;
  hasRows: boolean;
}): OwnedReviewCoverage["state"] {
  if (input.sourceState === "unavailable") return "unavailable";
  if (input.invalidReviewCount > 0 || input.sourceState === "failed")
    return "degraded";
  if (input.sampleLimitReached || input.sourcePartial === true)
    return "partial";
  if (input.sourceState === "stale") return "stale";
  if (!input.hasRows) return "no_data";
  if (input.sourceState === "never") return "partial";
  return "observed";
}

export function hasOwnedReviewFreshnessProof(
  source: Pick<OwnedReviewSource, "partial" | "lastSuccessAt" | "freshUntil">,
  sampledAt: Date | string,
): boolean {
  if (source.partial === null || !source.lastSuccessAt || !source.freshUntil)
    return false;
  const sampledAtMilliseconds =
    sampledAt instanceof Date ? sampledAt.getTime() : Date.parse(sampledAt);
  return !(Date.parse(source.freshUntil) <= sampledAtMilliseconds);
}
