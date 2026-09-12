import { describe, expect, it } from "vitest";
import {
  DEFAULT_SOCIAL_PUBLISH_FREQUENCY_POLICY,
  evaluateSocialPublishFrequency,
  validateSocialPublicationBinding,
  type SocialPublishFrequencyPolicy,
} from "../src/social-publisher.js";

const policy: SocialPublishFrequencyPolicy = {
  maxPostsPerWindow: 3,
  windowMs: 60 * 60 * 1_000,
  minGapMs: 10 * 60 * 1_000,
};

describe("evaluateSocialPublishFrequency", () => {
  it("allows a first publish with no history", () => {
    expect(
      evaluateSocialPublishFrequency([], policy, "2026-09-11T12:00:00.000Z"),
    ).toEqual({ allowed: true });
  });

  it("denies when the minimum gap since the last publish has not elapsed", () => {
    const decision = evaluateSocialPublishFrequency(
      ["2026-09-11T11:55:00.000Z"],
      policy,
      "2026-09-11T12:00:00.000Z",
    );
    expect(decision.allowed).toBe(false);
    expect(decision).toMatchObject({ reason: "min_gap" });
  });

  it("allows once the minimum gap has elapsed", () => {
    const decision = evaluateSocialPublishFrequency(
      ["2026-09-11T11:49:00.000Z"],
      policy,
      "2026-09-11T12:00:00.000Z",
    );
    expect(decision).toEqual({ allowed: true });
  });

  it("denies when a later scheduled reservation is within the minimum gap", () => {
    // A "publish now" proposal must not land inside an already-approved
    // future post's reserved window just because it comes chronologically
    // first: the gap applies symmetrically, not only to prior publishes.
    const decision = evaluateSocialPublishFrequency(
      ["2026-09-11T12:05:00.000Z"],
      policy,
      "2026-09-11T12:00:00.000Z",
    );
    expect(decision.allowed).toBe(false);
    expect(decision).toMatchObject({ reason: "min_gap" });
  });

  it("denies once the rolling window post count is reached", () => {
    const decision = evaluateSocialPublishFrequency(
      [
        "2026-09-11T11:01:00.000Z",
        "2026-09-11T11:20:00.000Z",
        "2026-09-11T11:40:00.000Z",
      ],
      policy,
      "2026-09-11T12:00:00.000Z",
    );
    expect(decision.allowed).toBe(false);
    expect(decision).toMatchObject({ reason: "window_limit" });
  });

  it("denies a candidate that would push a later reservation's own window over the cap", () => {
    // Each of these future reservations was approved individually and
    // satisfies the window check from its own perspective. Inserting an
    // earlier candidate must still be rejected once it would tip the
    // 12:45 reservation's trailing hour over the 3-post cap, even though
    // the candidate's own trailing hour (which excludes all of them,
    // since they're in its future) only contains itself.
    const decision = evaluateSocialPublishFrequency(
      [
        "2026-09-11T12:15:00.000Z",
        "2026-09-11T12:30:00.000Z",
        "2026-09-11T12:45:00.000Z",
      ],
      policy,
      "2026-09-11T12:00:00.000Z",
    );
    expect(decision.allowed).toBe(false);
    expect(decision).toMatchObject({ reason: "window_limit" });
  });

  it("ignores publishes outside the rolling window", () => {
    const decision = evaluateSocialPublishFrequency(
      [
        "2026-09-11T09:00:00.000Z",
        "2026-09-11T09:20:00.000Z",
        "2026-09-11T09:40:00.000Z",
      ],
      policy,
      "2026-09-11T12:00:00.000Z",
    );
    expect(decision).toEqual({ allowed: true });
  });

  it("rejects a non-ISO candidate timestamp", () => {
    expect(() =>
      evaluateSocialPublishFrequency([], policy, "not-a-date"),
    ).toThrow();
  });

  it("uses the shared default policy constants", () => {
    expect(DEFAULT_SOCIAL_PUBLISH_FREQUENCY_POLICY.maxPostsPerWindow).toBe(5);
    expect(DEFAULT_SOCIAL_PUBLISH_FREQUENCY_POLICY.windowMs).toBe(
      24 * 60 * 60 * 1_000,
    );
    expect(DEFAULT_SOCIAL_PUBLISH_FREQUENCY_POLICY.minGapMs).toBe(
      30 * 60 * 1_000,
    );
  });
});

describe("validateSocialPublicationBinding", () => {
  const base = {
    pinnedRevisionSha256: "a".repeat(64),
    currentRevisionSha256: "a".repeat(64),
    pinnedRevisionNumber: 1,
    latestRevisionNumber: 1,
    scheduledAt: null as string | null,
    executingAt: "2026-09-11T12:00:00.000Z",
    scheduleDriftToleranceMs: 2 * 60 * 60 * 1_000,
  };

  it("accepts a matching, current, on-time publication", () => {
    expect(validateSocialPublicationBinding(base)).toEqual({ valid: true });
  });

  it("rejects when the revision digest changed after approval", () => {
    expect(
      validateSocialPublicationBinding({
        ...base,
        currentRevisionSha256: "b".repeat(64),
      }),
    ).toEqual({ valid: false, reason: "digest_mismatch" });
  });

  it("rejects when a newer revision has since been created", () => {
    expect(
      validateSocialPublicationBinding({
        ...base,
        latestRevisionNumber: 2,
      }),
    ).toEqual({ valid: false, reason: "stale_revision" });
  });

  it("accepts a scheduled publish within drift tolerance", () => {
    expect(
      validateSocialPublicationBinding({
        ...base,
        scheduledAt: "2026-09-11T10:30:00.000Z",
        executingAt: "2026-09-11T12:00:00.000Z",
      }),
    ).toEqual({ valid: true });
  });

  it("rejects a scheduled publish outside drift tolerance", () => {
    expect(
      validateSocialPublicationBinding({
        ...base,
        scheduledAt: "2026-09-11T09:00:00.000Z",
        executingAt: "2026-09-11T12:00:00.000Z",
      }),
    ).toEqual({ valid: false, reason: "schedule_drift" });
  });
});
