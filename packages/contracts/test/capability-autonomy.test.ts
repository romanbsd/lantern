import { describe, expect, it } from "vitest";
import {
  AutonomyRollingSpendReasonCodes,
  AutonomyEvaluationSchema,
  CapabilityAutonomyPolicyBodySchema,
  CapabilityNameSchema,
  isIanaTimeZone,
  PolicyActivationReceiptSchema,
  PolicyRetirementReceiptSchema,
  PolicyActivationResultSchema,
  PolicyRetirementResultSchema,
} from "../src/capability-autonomy.js";

function body(overrides: Record<string, unknown> = {}) {
  return {
    capability: "social.publish",
    actionType: "mastodon_post",
    autonomyLevel: "low_risk_execute",
    maxRiskClass: 1,
    reversibleOnly: true,
    permittedAudienceClasses: ["existing_users"],
    maxAudienceSize: null,
    timeWindows: null,
    maxSpendPerActionMicros: "0",
    rollingSpendCeiling: null,
    evidence: { minimumCount: 1, maxAgeSeconds: 3600 },
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    expiresAt: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const accepts = (overrides: Record<string, unknown>) =>
  CapabilityAutonomyPolicyBodySchema.safeParse(body(overrides)).success;

describe("strict policy transport receipts", () => {
  const revision = {
    id: "22222222-2222-4222-8222-222222222222",
    applicationId: "11111111-1111-4111-8111-111111111111",
    version: 1,
    status: "active",
    policy: body(),
    policySha256: "a".repeat(64),
    requestId: "33333333-3333-4333-8333-333333333333",
    requestSha256: "b".repeat(64),
    supersedesRevisionId: null,
    createdBy: { kind: "human", id: "operator" },
    creationReason: "Pilot",
    createdAt: "2026-01-01T00:00:00.000Z",
    activatedBy: { kind: "human", id: "operator" },
    activationReason: "Activate",
    activatedAt: "2026-01-01T00:00:00.000Z",
    retiredBy: null,
    retirementReason: null,
    retiredAt: null,
  };
  it.each([
    {
      name: "activation",
      receipt: PolicyActivationReceiptSchema,
      stored: PolicyActivationResultSchema,
      result: {
        revision,
        supersededRevisionId: null,
        authorityIncreases: ["no_active_revision"],
      },
    },
    {
      name: "retirement",
      receipt: PolicyRetirementReceiptSchema,
      stored: PolicyRetirementResultSchema,
      result: {
        revision: {
          ...revision,
          status: "retired",
          retiredBy: revision.activatedBy,
          retirementReason: "Ended",
          retiredAt: revision.activatedAt,
        },
        previousStatus: "active",
      },
    },
  ])(
    "$name inherits strictness without changing the historical ledger schema",
    ({ receipt, stored, result }) => {
      const transport = {
        ...result,
        requestId: "44444444-4444-4444-8444-444444444444",
        replayed: true,
      };
      expect(receipt.safeParse(transport).success).toBe(true);
      expect(
        receipt.safeParse({ ...transport, unexpected: true }).error?.issues,
      ).toContainEqual(
        expect.objectContaining({
          code: "unrecognized_keys",
          keys: ["unexpected"],
        }),
      );
      expect(
        receipt.safeParse({ ...transport, requestId: undefined }).success,
      ).toBe(false);
      expect(stored.safeParse(result).success).toBe(true);
      expect(stored.safeParse(transport).success).toBe(false);
    },
  );
});

describe("capability autonomy policy contract", () => {
  it("accepts an exact, bounded policy", () => {
    expect(CapabilityAutonomyPolicyBodySchema.parse(body())).toEqual(body());
    expect(
      CapabilityAutonomyPolicyBodySchema.parse(
        body({
          autonomyLevel: "bounded_spend",
          maxSpendPerActionMicros: "5000000",
          rollingSpendCeiling: { ceilingMicros: "50000000", periodDays: 7 },
          timeWindows: {
            timezone: "Europe/Berlin",
            windows: [{ daysOfWeek: [1, 5], start: "09:00", end: "24:00" }],
          },
        }),
      ).autonomyLevel,
    ).toBe("bounded_spend");
  });

  it("refuses wildcard and malformed scope names", () => {
    for (const name of [
      "*",
      "social.*",
      "Social.publish",
      "social..publish",
      "social-",
      "social__publish",
    ])
      expect(CapabilityNameSchema.safeParse(name).success).toBe(false);
  });

  it("refuses authority the level does not carry", () => {
    expect(accepts({ expiresAt: "2026-01-01T00:00:00.000Z" })).toBe(false);
    expect(accepts({ reversibleOnly: false })).toBe(false);
    expect(accepts({ maxSpendPerActionMicros: "1" })).toBe(false);
    expect(
      accepts({ autonomyLevel: "bounded_spend", reversibleOnly: true }),
    ).toBe(false);
    expect(
      accepts({ rollingSpendCeiling: { ceilingMicros: "1", periodDays: 1 } }),
    ).toBe(false);
    expect(
      accepts({ permittedAudienceClasses: ["internal", "internal"] }),
    ).toBe(false);
    expect(accepts({ permittedAudienceClasses: [] })).toBe(false);
    expect(
      accepts({
        autonomyLevel: "bounded_spend",
        maxSpendPerActionMicros: "5000000",
        rollingSpendCeiling: { ceilingMicros: "4999999", periodDays: 30 },
      }),
    ).toBe(false);
    // Non-executing levels may leave reversibleOnly off.
    expect(accepts({ autonomyLevel: "propose", reversibleOnly: false })).toBe(
      true,
    );
  });

  it("refuses unknown zones, overnight and duplicate-day windows", () => {
    expect(isIanaTimeZone("America/New_York")).toBe(true);
    expect(isIanaTimeZone("Mars/Olympus")).toBe(false);
    // Aliases and offsets are refused so each zone has one canonical spelling.
    expect(isIanaTimeZone("US/Eastern")).toBe(false);
    expect(isIanaTimeZone("+02:00")).toBe(false);
    const windows = (timezone: string, window: Record<string, unknown>) => ({
      timeWindows: { timezone, windows: [window] },
    });
    const ok = { daysOfWeek: [1], start: "09:00", end: "17:00" };
    expect(accepts(windows("UTC", ok))).toBe(true);
    expect(accepts(windows("Mars/Olympus", ok))).toBe(false);
    expect(
      accepts(windows("UTC", { ...ok, start: "22:00", end: "02:00" })),
    ).toBe(false);
    expect(accepts(windows("UTC", { ...ok, daysOfWeek: [2, 2] }))).toBe(false);
    expect(accepts(windows("UTC", { ...ok, daysOfWeek: [8] }))).toBe(false);
    expect(accepts(windows("UTC", { ...ok, start: "24:00" }))).toBe(false);
  });

  it("authorizes an evaluation only for within_policy alone", () => {
    const valid = (disposition: string, reasons: string[]) =>
      AutonomyEvaluationSchema.safeParse({
        disposition,
        reasons,
        policyRevisionId: null,
        policySha256: null,
        constraints: {},
      }).success;
    expect(valid("authorize_without_approval", ["within_policy"])).toBe(true);
    expect(valid("deny", ["policy_missing"])).toBe(true);
    expect(valid("authorize_without_approval", ["policy_missing"])).toBe(false);
    expect(valid("deny", ["within_policy"])).toBe(false);
    expect(
      valid("require_approval", ["within_policy", "risk_class_exceeds_policy"]),
    ).toBe(false);
  });
  it.each(AutonomyRollingSpendReasonCodes)(
    "cannot downgrade %s to an approval request",
    (reason) => {
      for (const disposition of [
        "authorize_without_approval",
        "require_approval",
      ])
        expect(
          AutonomyEvaluationSchema.safeParse({
            disposition,
            reasons: [reason],
            policyRevisionId: null,
            policySha256: null,
            constraints: {},
          }).success,
        ).toBe(false);
      expect(
        AutonomyEvaluationSchema.safeParse({
          disposition: "deny",
          reasons: [reason],
          policyRevisionId: null,
          policySha256: null,
          constraints: {},
        }).success,
      ).toBe(true);
    },
  );
});
