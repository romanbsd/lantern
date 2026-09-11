/**
 * Deterministic, provider-neutral rate/frequency policy and revision-binding
 * checks for the official social publisher. Pure functions only: no I/O, no
 * clock reads except through explicit parameters, so callers (the propose
 * command and the adapter's execute()) can share one authoritative decision.
 */

export type SocialPublishFrequencyPolicy = {
  readonly maxPostsPerWindow: number;
  readonly windowMs: number;
  readonly minGapMs: number;
};

// ponytail: fixed constants, not operator-configurable UI. Revisit if a
// canary account needs a different cadence than this.
export const DEFAULT_SOCIAL_PUBLISH_FREQUENCY_POLICY: SocialPublishFrequencyPolicy =
  {
    maxPostsPerWindow: 5,
    windowMs: 24 * 60 * 60 * 1_000,
    minGapMs: 30 * 60 * 1_000,
  };

export const DEFAULT_SOCIAL_SCHEDULE_DRIFT_TOLERANCE_MS = 2 * 60 * 60 * 1_000;

export type SocialPublishFrequencyDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly reason: "min_gap" | "window_limit";
      readonly retryAfterMs: number;
    };

/**
 * @param recentPublishTimestamps ISO timestamps of prior *successful*
 *   publishes for the same account, any order.
 * @param candidateAt ISO timestamp of the publish being evaluated.
 */
export function evaluateSocialPublishFrequency(
  recentPublishTimestamps: readonly string[],
  policy: SocialPublishFrequencyPolicy,
  candidateAt: string,
): SocialPublishFrequencyDecision {
  const candidateMs = Date.parse(candidateAt);
  if (!Number.isFinite(candidateMs)) {
    throw new Error("candidateAt must be a valid ISO-8601 timestamp");
  }
  const times = recentPublishTimestamps
    .map((value) => Date.parse(value))
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);

  const priorTimes = times.filter((value) => value <= candidateMs);
  const lastBefore = priorTimes.at(-1);
  if (lastBefore !== undefined) {
    const gap = candidateMs - lastBefore;
    if (gap < policy.minGapMs) {
      return {
        allowed: false,
        reason: "min_gap",
        retryAfterMs: policy.minGapMs - gap,
      };
    }
  }

  const windowStart = candidateMs - policy.windowMs;
  const inWindow = times.filter(
    (value) => value > windowStart && value <= candidateMs,
  );
  const oldest = inWindow.at(0);
  if (oldest !== undefined && inWindow.length >= policy.maxPostsPerWindow) {
    return {
      allowed: false,
      reason: "window_limit",
      retryAfterMs: oldest + policy.windowMs - candidateMs,
    };
  }

  return { allowed: true };
}

export type SocialPublicationBindingCheck = {
  /** Revision digest captured into the external-action request at propose time. */
  readonly pinnedRevisionSha256: string;
  /** Revision digest read back from the authoritative store at execute time. */
  readonly currentRevisionSha256: string;
  /** Revision number pinned at propose time. */
  readonly pinnedRevisionNumber: number;
  /** Latest known revision number for the same package. */
  readonly latestRevisionNumber: number;
  /** Intended publish time pinned at propose time, or null for "publish now". */
  readonly scheduledAt: string | null;
  /** Wall-clock time at execution. */
  readonly executingAt: string;
  readonly scheduleDriftToleranceMs: number;
};

export type SocialPublicationBindingDecision =
  | { readonly valid: true }
  | {
      readonly valid: false;
      readonly reason: "digest_mismatch" | "stale_revision" | "schedule_drift";
    };

export function validateSocialPublicationBinding(
  check: SocialPublicationBindingCheck,
): SocialPublicationBindingDecision {
  if (check.pinnedRevisionSha256 !== check.currentRevisionSha256) {
    return { valid: false, reason: "digest_mismatch" };
  }
  if (check.pinnedRevisionNumber !== check.latestRevisionNumber) {
    return { valid: false, reason: "stale_revision" };
  }
  if (check.scheduledAt !== null) {
    const scheduledMs = Date.parse(check.scheduledAt);
    const executingMs = Date.parse(check.executingAt);
    if (!Number.isFinite(scheduledMs) || !Number.isFinite(executingMs)) {
      throw new Error(
        "scheduledAt and executingAt must be valid ISO-8601 timestamps",
      );
    }
    if (Math.abs(executingMs - scheduledMs) > check.scheduleDriftToleranceMs) {
      return { valid: false, reason: "schedule_drift" };
    }
  }
  return { valid: true };
}
