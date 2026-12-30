import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AnalyticsPolicyError,
  loadAnalyticsPolicy,
  parseAnalyticsPolicy,
  validateNormalizedEvent,
  validateSourceEvent,
} from "../src/index.js";

describe("product analytics policies", () => {
  it("loads both product packs as strict executable contracts", async () => {
    const [spore, mycologist] = await Promise.all([
      loadAnalyticsPolicy(resolve("products/spore/analytics.yaml")),
      loadAnalyticsPolicy(resolve("products/mycologist/analytics.yaml")),
    ]);
    expect(spore.product).toBe("spore");
    expect(mycologist.product).toBe("mycologist");
  });

  it("accepts a safe Spore source event but rejects exact dose and unknown fields", async () => {
    const policy = await loadAnalyticsPolicy(
      resolve("products/spore/analytics.yaml"),
    );
    expect(
      validateSourceEvent(policy, "dose_logged", {
        dose_amount_range: "very-low",
        dose_type: "capsule",
      }),
    ).toEqual({ dose_amount_range: "very-low", dose_type: "capsule" });

    expect(() =>
      validateSourceEvent(policy, "dose_logged", {
        dose_amount_range: "very-low",
        dose_type: "capsule",
        exact_dose: 0.15,
      }),
    ).toThrowError(AnalyticsPolicyError);
    expect(() =>
      validateSourceEvent(policy, "dose_logged", {
        dose_amount_range: "very-low",
        dose_type: "capsule",
        campaign_guess: "unknown",
      }),
    ).toThrowError(AnalyticsPolicyError);
  });

  it("allows transient mood input but prevents it from reaching normalized persistence", async () => {
    const policy = await loadAnalyticsPolicy(
      resolve("products/spore/analytics.yaml"),
    );
    expect(
      validateSourceEvent(policy, "mood_logged", { mood_value: 3 }),
    ).toEqual({ mood_value: 3 });
    expect(() =>
      validateNormalizedEvent(policy, "mood_logged", {
        mood_value: 3,
        mood_bucket: "neutral",
        logged_at_bucket: "day",
        platform: "android",
      }),
    ).toThrowError(/cannot be persisted/);
  });

  it("rejects Mycologist identifiers and free text", async () => {
    const policy = await loadAnalyticsPolicy(
      resolve("products/mycologist/analytics.yaml"),
    );
    expect(() =>
      validateSourceEvent(policy, "feature_usage", {
        feature: "cvg_calculator",
        recipe_id: "private-recipe-id",
      }),
    ).toThrowError(/Forbidden property/);
    expect(() =>
      validateSourceEvent(policy, "batch_updated", {
        phase: "fruiting",
        notes: "private grow note",
      }),
    ).toThrowError(/Forbidden property/);
  });

  it("rejects unknown events and incomplete normalized records", async () => {
    const policy = await loadAnalyticsPolicy(
      resolve("products/spore/analytics.yaml"),
    );
    expect(() =>
      validateSourceEvent(policy, "medical_outcome", {}),
    ).toThrowError(/Unknown event/);
    expect(() =>
      validateNormalizedEvent(policy, "dose_logged", {
        dose_amount_band: "very-low",
      }),
    ).toThrowError(/Required normalized property missing/);
    expect(() =>
      validateSourceEvent(policy, "dose_logged", { dose_type: "capsule" }),
    ).toThrowError(/Required source property missing/);
    expect(() =>
      validateNormalizedEvent(policy, "dose_logged", {
        dose_amount_band: "very-low",
        dose_type: "capsule",
        logged_at_bucket: "day",
        platform: "android",
        unexpected: true,
      }),
    ).toThrowError(/Unknown normalized property/);
  });

  it("rejects non-scalar property values before allowlisting", async () => {
    const policy = await loadAnalyticsPolicy(
      resolve("products/spore/analytics.yaml"),
    );
    expect(() =>
      validateSourceEvent(policy, "dose_logged", {
        dose_amount_range: "very-low",
        dose_type: "capsule",
        nested: { untracked: true },
      } as unknown as Parameters<typeof validateSourceEvent>[2]),
    ).toThrowError(/must be a scalar/);
    expect(() =>
      validateSourceEvent(policy, "dose_logged", {
        dose_amount_range: "very-low",
        dose_type: "capsule",
        tags: ["a", "b"],
      } as unknown as Parameters<typeof validateSourceEvent>[2]),
    ).toThrowError(/must be a scalar/);
    expect(() =>
      validateNormalizedEvent(policy, "dose_logged", {
        dose_amount_band: "very-low",
        dose_type: "capsule",
        logged_at_bucket: "day",
        platform: "android",
        weird: Number.NaN,
      }),
    ).toThrowError(/must be a scalar/);
    expect(() =>
      validateSourceEvent(policy, "dose_logged", {
        dose_amount_range: "very-low",
        dose_type: "capsule",
        missing: undefined as never,
      }),
    ).toThrowError(/must be a scalar/);
  });

  it("rejects duplicate event definitions in persisted policies", async () => {
    const policy = await loadAnalyticsPolicy(
      resolve("products/spore/analytics.yaml"),
    );
    expect(() =>
      parseAnalyticsPolicy({
        ...policy,
        events: [...policy.events, policy.events[0]],
      }),
    ).toThrow(/Event names must be unique/);
  });
});
