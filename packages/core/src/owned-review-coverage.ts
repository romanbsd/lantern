import {
  OwnedReviewCoverageSchema,
  ownedReviewSampleLimit,
  ownedReviewWindowMilliseconds,
  ownedReviewCrashMentionsRuleId,
  ownedReviewCrashMentionsRuleVersion,
  ownedReviewCrashMentionsLocaleMaxLength,
  ownedReviewCrashMentionsTextMaxLength,
  type OwnedReviewCoverage,
  type OwnedReviewSource,
} from "@lantern/contracts";

// Rule v1 treats locale metadata as an English-prefix heuristic: `en` may be
// followed by 2–8 alphanumeric characters per subtag. This is not complete
// BCP 47 validation or language detection; changing accepted shapes needs a
// rule-version decision.
const ENGLISH_LOCALE_PATTERN = /^en(?:-[a-z0-9]{2,8})*$/i;
const CRASH_TERM_PATTERN =
  /(?:^|[^A-Za-z0-9_])(?:crash|crashes|crashed|crashing)(?![A-Za-z0-9_])/;

export type OwnedReviewSourceInput = {
  connectionId: string;
  name: string;
  usable: boolean;
  cursorStatus: string | null;
  checkpoint: unknown;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  freshUntil: string | null;
};
export type OwnedReviewSample = {
  evidenceId: string;
  rating: unknown;
  locale?: unknown;
  text?: unknown;
};

function hasEligibleCrashMentionText(
  review: OwnedReviewSample,
): review is OwnedReviewSample & { locale: string; text: string } {
  return (
    typeof review.locale === "string" &&
    review.locale.length <= ownedReviewCrashMentionsLocaleMaxLength &&
    ENGLISH_LOCALE_PATTERN.test(review.locale) &&
    typeof review.text === "string" &&
    review.text.length <= ownedReviewCrashMentionsTextMaxLength &&
    review.text.trim().length > 0
  );
}

/**
 * Rule v1 folds NFKC and case before matching whole ASCII terms. Underscores
 * count as word characters, so `crash_test` does not match; negation is not
 * interpreted, so `does not crash` still counts as a lexical mention.
 */
function containsCrashTerm(text: string): boolean {
  return CRASH_TERM_PATTERN.test(text.normalize("NFKC").toLowerCase());
}

/** Describes retained observations only; never a store census or action authority. */
export function summarizeOwnedReviewCoverage(input: {
  applicationId: string;
  externalAppId: string | null;
  now: Date;
  source: OwnedReviewSourceInput | null;
  reviews: readonly OwnedReviewSample[];
}): OwnedReviewCoverage {
  const describeSource = (
    source: OwnedReviewSourceInput,
  ): OwnedReviewSource => {
    let partial: boolean | null = null;
    if (
      typeof source.checkpoint === "object" &&
      source.checkpoint !== null &&
      "nextPageToken" in source.checkpoint
    ) {
      const token = source.checkpoint.nextPageToken;
      if (token === null) partial = false;
      else if (typeof token === "string" && token.length > 0) partial = true;
    }
    let state: OwnedReviewSource["state"] = "unavailable";
    if (source.usable) {
      if (source.cursorStatus === null || source.cursorStatus === "never")
        state = "never";
      else if (source.cursorStatus === "stale") state = "stale";
      else if (source.cursorStatus !== "healthy" || partial === null)
        state = "failed";
      else if (
        !source.lastSuccessAt ||
        !source.freshUntil ||
        Date.parse(source.freshUntil) <= input.now.getTime()
      )
        state = "stale";
      else state = "healthy";
    }
    return {
      connectionId: source.connectionId as OwnedReviewSource["connectionId"],
      name: source.name,
      state,
      partial,
      lastAttemptAt: source.lastAttemptAt,
      lastSuccessAt: source.lastSuccessAt,
      freshUntil: source.freshUntil,
    };
  };
  const source =
    input.source === null || input.externalAppId === null
      ? null
      : describeSource(input.source);
  const ratingCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let ratedReviewCount = 0,
    unratedReviewCount = 0,
    invalidReviewCount = 0,
    sum = 0;
  const evidenceIds: string[] = [];
  let eligibleReviewCount = 0;
  let excludedReviewCount = 0;
  const matchedEvidenceIds: string[] = [];
  const localeGroups = new Map<
    string,
    { eligibleEvidenceIds: string[]; matchedEvidenceIds: string[] }
  >();
  // A missing package or no usable source cannot turn supplied data into facts.
  const usable =
    input.externalAppId !== null &&
    source !== null &&
    source.state !== "unavailable";
  if (usable)
    for (const review of input.reviews.slice(0, ownedReviewSampleLimit)) {
      const rating = review.rating;
      if (rating === null) unratedReviewCount++;
      else if (
        typeof rating === "number" &&
        Number.isInteger(rating) &&
        rating >= 1 &&
        rating <= 5
      ) {
        ratingCounts[rating as keyof typeof ratingCounts]++;
        ratedReviewCount++;
        sum += rating;
      } else {
        invalidReviewCount++;
        continue;
      }
      evidenceIds.push(review.evidenceId);
      if (!hasEligibleCrashMentionText(review)) {
        excludedReviewCount++;
        continue;
      }
      eligibleReviewCount++;
      let group = localeGroups.get(review.locale);
      if (!group) {
        group = { eligibleEvidenceIds: [], matchedEvidenceIds: [] };
        localeGroups.set(review.locale, group);
      }
      group.eligibleEvidenceIds.push(review.evidenceId);
      if (containsCrashTerm(review.text)) {
        matchedEvidenceIds.push(review.evidenceId);
        group.matchedEvidenceIds.push(review.evidenceId);
      }
    }
  const localeBreakdown = [...localeGroups]
    .sort(([left], [right]) => {
      if (left < right) return -1;
      if (left > right) return 1;
      return 0;
    })
    .map(([locale, group]) => ({
      locale,
      eligibleReviewCount: group.eligibleEvidenceIds.length,
      matchedReviewCount: group.matchedEvidenceIds.length,
      eligibleEvidenceIds: group.eligibleEvidenceIds,
      matchedEvidenceIds: group.matchedEvidenceIds,
    }));
  const sampleLimitReached =
    usable && input.reviews.length > ownedReviewSampleLimit;
  let state: OwnedReviewCoverage["state"] = "unavailable";
  if (usable) {
    if (invalidReviewCount > 0 || source.state === "failed") state = "degraded";
    else if (sampleLimitReached || source.partial === true) state = "partial";
    else if (source.state === "stale") state = "stale";
    else if (evidenceIds.length === 0) state = "no_data";
    else if (source.state === "never") state = "partial";
    else state = "observed";
  }
  return OwnedReviewCoverageSchema.parse({
    schemaVersion: "1.0.0",
    applicationId: input.applicationId,
    platform: "google_play",
    externalAppId: input.externalAppId,
    sampledAt: input.now.toISOString(),
    windowStart: new Date(
      input.now.getTime() - ownedReviewWindowMilliseconds,
    ).toISOString(),
    windowEnd: input.now.toISOString(),
    state,
    source,
    sampleLimitReached,
    reviewCount: ratedReviewCount + unratedReviewCount,
    ratedReviewCount,
    unratedReviewCount,
    invalidReviewCount,
    averageRating: ratedReviewCount === 0 ? null : sum / ratedReviewCount,
    ratingCounts,
    evidenceIds,
    crashTermMentions: {
      ruleId: ownedReviewCrashMentionsRuleId,
      ruleVersion: ownedReviewCrashMentionsRuleVersion,
      eligibleReviewCount,
      excludedReviewCount,
      matchedReviewCount: matchedEvidenceIds.length,
      matchedEvidenceIds,
      localeBreakdown,
    },
  });
}
