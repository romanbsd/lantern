import {
  ApplicationIdSchema,
  MoneyMicrosSchema,
  AutonomyReasonCodes,
  CapabilityAutonomyPolicyBodySchema,
  AutonomyRollingSpendSnapshotSchema,
  type CapabilityActionProposal,
  type CapabilityAutonomyPolicyBody,
  type CapabilityAutonomyPolicyRevision,
} from "@lantern/contracts";
import { describe, expect, it } from "vitest";
import {
  capabilityAutonomyAuthorityIncreases,
  evaluateCapabilityAutonomy,
  type CapabilityAutonomyEvaluationInput,
} from "../src/capability-autonomy.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const otherApplicationId = ApplicationIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);
const revisionId = "33333333-3333-4333-8333-333333333333";
const digest = "a".repeat(64);

function body(
  overrides: Partial<CapabilityAutonomyPolicyBody> = {},
): CapabilityAutonomyPolicyBody {
  return CapabilityAutonomyPolicyBodySchema.parse({
    capability: "social.publish",
    actionType: "mastodon_post",
    autonomyLevel: "low_risk_execute",
    maxRiskClass: 1,
    reversibleOnly: true,
    permittedAudienceClasses: ["internal", "existing_users"],
    maxAudienceSize: 1000,
    timeWindows: null,
    maxSpendPerActionMicros: "0",
    rollingSpendCeiling: null,
    evidence: { minimumCount: 1, maxAgeSeconds: 3600 },
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    expiresAt: "2027-01-01T00:00:00.000Z",
    ...overrides,
  });
}

function revision(
  overrides: Partial<CapabilityAutonomyPolicyBody> = {},
  extra: Partial<CapabilityAutonomyPolicyRevision> = {},
): CapabilityAutonomyPolicyRevision {
  return {
    id: revisionId,
    applicationId,
    version: 1,
    status: "active",
    policy: body(overrides),
    policySha256: digest,
    requestId: "44444444-4444-4444-8444-444444444444",
    requestSha256: digest,
    supersedesRevisionId: null,
    createdBy: { kind: "agent", id: "growth-analyst" },
    creationReason: "draft",
    createdAt: "2026-01-01T00:00:00.000Z",
    activatedBy: { kind: "human", id: "operator-1" },
    activationReason: "earned",
    activatedAt: "2026-01-01T00:00:00.000Z",
    retiredBy: null,
    retirementReason: null,
    retiredAt: null,
    ...extra,
  } as CapabilityAutonomyPolicyRevision;
}

const requestedAt = "2026-06-01T12:00:00.000Z";

function proposal(
  overrides: Partial<CapabilityActionProposal> = {},
): CapabilityActionProposal {
  return {
    capability: "social.publish",
    actionType: "mastodon_post",
    impactClass: "external_mutation",
    riskClass: 1,
    reversible: true,
    proposedSpendMicros: MoneyMicrosSchema.parse("0"),
    audienceClass: "existing_users",
    audienceSize: 500,
    requestedAt,
    evidence: [{ id: "evidence-1", observedAt: "2026-06-01T11:30:00.000Z" }],
    ...overrides,
  };
}

function evaluate(overrides: Partial<CapabilityAutonomyEvaluationInput> = {}) {
  return evaluateCapabilityAutonomy({
    applicationId,
    proposal: proposal(),
    activeRevisions: [revision()],
    capabilityKilled: false,
    applicationControls: { externalActionsEnabled: true },
    platformEmergencyStop: false,
    ...overrides,
  });
}

describe("evaluateCapabilityAutonomy", () => {
  it("authorizes an in-policy low-risk action with its revision and digest", () => {
    const result = evaluate();
    expect(result.disposition).toBe("authorize_without_approval");
    expect(result.reasons).toEqual(["within_policy"]);
    expect(result.policyRevisionId).toBe(revisionId);
    expect(result.policySha256).toBe(digest);
    expect(result.constraints).toMatchObject({
      autonomyLevel: "low_risk_execute",
      riskClass: { requested: 1, max: 1 },
      spendMicros: { requested: "0", maxPerAction: "0" },
      evidence: { minimumCount: 1, freshCount: 1, observedCount: 1 },
    });
  });

  it.each([
    [
      "platform emergency stop",
      { platformEmergencyStop: true },
      "platform_emergency_stop",
    ],
    [
      "disabled application external actions",
      { applicationControls: { externalActionsEnabled: false } },
      "application_external_actions_disabled",
    ],
    ["capability kill", { capabilityKilled: true }, "capability_killed"],
  ] as const)(
    "%s denies even under the broadest policy",
    (_label, input, code) => {
      const result = evaluate({
        ...input,
        activeRevisions: [
          revision({
            autonomyLevel: "bounded_spend",
            maxRiskClass: 4,
            maxSpendPerActionMicros: MoneyMicrosSchema.parse("999999999"),
            permittedAudienceClasses: ["public"],
            maxAudienceSize: null,
            evidence: { minimumCount: 0, maxAgeSeconds: 1 },
          }),
        ],
        proposal: proposal({ audienceClass: "public" }),
      });
      expect(result.disposition).toBe("deny");
      expect(result.reasons).toEqual([code]);
    },
  );

  it("reports every hard stop together in catalog order", () => {
    const result = evaluate({
      platformEmergencyStop: true,
      capabilityKilled: true,
      applicationControls: { externalActionsEnabled: false },
      activeRevisions: [],
    });
    expect(result.reasons).toEqual([
      "platform_emergency_stop",
      "application_external_actions_disabled",
      "capability_killed",
      "policy_missing",
    ]);
    expect(result.policyRevisionId).toBeNull();
  });

  it("fails closed on missing, ambiguous and foreign-scope policy", () => {
    expect(evaluate({ activeRevisions: [] }).reasons).toEqual([
      "policy_missing",
    ]);
    const twin = revision({}, { id: "55555555-5555-4555-8555-555555555555" });
    const ambiguous = evaluate({ activeRevisions: [revision(), twin] });
    expect(ambiguous).toMatchObject({
      disposition: "deny",
      reasons: ["policy_ambiguous"],
      policyRevisionId: null,
    });
    // Cross-application isolation: another application's revision never applies.
    expect(
      evaluate({
        activeRevisions: [revision({}, { applicationId: otherApplicationId })],
      }).reasons,
    ).toEqual(["policy_scope_mismatch"]);
    // Exact matching only: a sibling action type grants nothing.
    expect(
      evaluate({ proposal: proposal({ actionType: "mastodon_post_boost" }) })
        .reasons,
    ).toEqual(["policy_scope_mismatch"]);
    expect(
      evaluate({ proposal: proposal({ capability: "social" }) }).reasons,
    ).toEqual(["policy_scope_mismatch"]);
  });

  it("denies draft, retired, future and expired revisions", () => {
    expect(
      evaluate({ activeRevisions: [revision({}, { status: "draft" })] })
        .reasons,
    ).toEqual(["policy_not_active"]);
    expect(
      evaluate({ activeRevisions: [revision({}, { status: "retired" })] })
        .reasons,
    ).toEqual(["policy_not_active"]);
    const future = evaluate({
      activeRevisions: [
        revision({ effectiveFrom: "2026-06-01T12:00:00.001Z" }),
      ],
    });
    expect(future).toMatchObject({
      disposition: "deny",
      reasons: ["policy_not_yet_effective"],
    });
    expect(
      evaluate({
        activeRevisions: [revision({ effectiveFrom: requestedAt })],
      }).disposition,
    ).toBe("authorize_without_approval");
    // Expiry is exclusive: the instant of expiry is already expired.
    expect(
      evaluate({ activeRevisions: [revision({ expiresAt: requestedAt })] })
        .reasons,
    ).toEqual(["policy_expired"]);
  });

  it("never lets observe, propose or draft authorize an external mutation", () => {
    for (const autonomyLevel of ["observe", "propose", "draft"] as const) {
      const result = evaluate({
        activeRevisions: [revision({ autonomyLevel, reversibleOnly: false })],
      });
      expect(result.disposition).not.toBe("authorize_without_approval");
    }
    expect(
      evaluate({ activeRevisions: [revision({ autonomyLevel: "observe" })] }),
    ).toMatchObject({ disposition: "deny", reasons: ["level_observe_only"] });
    expect(
      evaluate({ activeRevisions: [revision({ autonomyLevel: "propose" })] })
        .reasons,
    ).toEqual(["level_disallows_external_mutation"]);
    expect(
      evaluate({ activeRevisions: [revision({ autonomyLevel: "draft" })] })
        .reasons,
    ).toEqual(["level_disallows_external_mutation"]);
  });

  it("maps each level onto the impacts it covers", () => {
    const at = (
      autonomyLevel: CapabilityAutonomyPolicyBody["autonomyLevel"],
      impactClass: CapabilityActionProposal["impactClass"],
    ) =>
      evaluate({
        activeRevisions: [revision({ autonomyLevel })],
        proposal: proposal({ impactClass }),
      }).disposition;
    expect(at("observe", "read_only")).toBe("authorize_without_approval");
    // Only execution levels need a declared spend.
    expect(
      evaluate({
        activeRevisions: [revision({ autonomyLevel: "observe" })],
        proposal: proposal({
          impactClass: "read_only",
          proposedSpendMicros: undefined,
        }),
      }).reasons,
    ).toEqual(["within_policy"]);
    expect(at("observe", "draft")).toBe("deny");
    expect(at("propose", "draft")).toBe("require_approval");
    expect(at("draft", "draft")).toBe("authorize_without_approval");
  });

  it("keeps low_risk_execute away from irreversible, risky, spending or wide actions", () => {
    const cases: [Partial<CapabilityActionProposal>, string][] = [
      [{ reversible: false }, "irreversible_action"],
      [{ riskClass: 2 }, "risk_class_exceeds_policy"],
      [
        { proposedSpendMicros: MoneyMicrosSchema.parse("1") },
        "spend_not_permitted",
      ],
      [{ proposedSpendMicros: undefined }, "spend_undeclared"],
      [{ audienceClass: "public" }, "audience_class_not_permitted"],
      [{ audienceSize: 1001 }, "audience_size_exceeds_limit"],
      [{ audienceSize: undefined }, "audience_size_undeclared"],
    ];
    for (const [override, code] of cases) {
      const result = evaluate({ proposal: proposal(override) });
      expect(result, code).toMatchObject({
        disposition: "require_approval",
        reasons: [code],
      });
    }
    expect(
      evaluate({ proposal: proposal({ audienceSize: 1000 }) }).disposition,
    ).toBe("authorize_without_approval");
  });

  it("refuses irreversible actions at execution levels even if a stored flag says otherwise", () => {
    const loose = revision();
    const tampered = {
      ...loose,
      policy: { ...loose.policy, reversibleOnly: false },
    };
    expect(
      evaluate({
        activeRevisions: [tampered],
        proposal: proposal({ reversible: false }),
      }).reasons,
    ).toEqual(["irreversible_action"]);
  });

  describe("bounded_spend", () => {
    const spending = revision({
      autonomyLevel: "bounded_spend",
      maxSpendPerActionMicros: MoneyMicrosSchema.parse("5000000"),
      rollingSpendCeiling: {
        ceilingMicros: MoneyMicrosSchema.parse("50000000"),
        periodDays: 30,
      },
    });
    const snapshot = () =>
      AutonomyRollingSpendSnapshotSchema.parse({
        snapshotId: "55555555-5555-4555-8555-555555555555",
        source: "budget_ledger",
        applicationId,
        capability: spending.policy.capability,
        actionType: spending.policy.actionType,
        policyRevisionId: spending.id,
        policySha256: spending.policySha256,
        periodDays: 30,
        windowStart: "2026-05-02T12:00:00.000Z",
        asOf: requestedAt,
        settledSpendMicros: "0",
        outstandingReservedMicros: "0",
      });
    const spend = (proposedSpendMicros: string | undefined) =>
      evaluate({
        activeRevisions: [spending],
        proposal: proposal({
          proposedSpendMicros:
            proposedSpendMicros === undefined
              ? undefined
              : MoneyMicrosSchema.optional().parse(proposedSpendMicros),
        }),
        rollingSpendSnapshot: snapshot(),
      });

    it("authorizes below and exactly at the per-action limit", () => {
      expect(spend("4999999").disposition).toBe("authorize_without_approval");
      expect(spend("5000000").disposition).toBe("authorize_without_approval");
      expect(spend("0").disposition).toBe("authorize_without_approval");
    });

    it("binds exclusion of already-held spend to the exact dispatch reservation", () => {
      const id = "66666666-6666-4666-8666-666666666666";
      const account = { ...snapshot(), excludedReservationId: id };
      const input = {
        activeRevisions: [spending],
        proposal: proposal({
          proposedSpendMicros: MoneyMicrosSchema.parse("600"),
        }),
        rollingSpendSnapshot: account,
      };
      expect(evaluate(input).reasons).toContain(
        "rolling_spend_snapshot_invalid",
      );
      expect(
        evaluate({ ...input, existingReservationId: revisionId }).reasons,
      ).toContain("rolling_spend_snapshot_invalid");
      expect(
        evaluate({ ...input, existingReservationId: id }).disposition,
      ).toBe("authorize_without_approval");
      expect(
        evaluate({
          ...input,
          rollingSpendSnapshot: snapshot(),
          existingReservationId: id,
        }).reasons,
      ).toContain("rolling_spend_snapshot_invalid");
    });

    it("requires approval above the limit or when spend is undeclared", () => {
      expect(spend("5000001").reasons).toEqual([
        "spend_exceeds_per_action_limit",
      ]);
      expect(spend(undefined).reasons).toEqual([
        "spend_undeclared",
        "rolling_spend_unavailable",
      ]);
      expect(spend(undefined).disposition).toBe("deny");
    });

    it("compares beyond double precision without rounding", () => {
      const huge = revision({
        autonomyLevel: "bounded_spend",
        maxSpendPerActionMicros: MoneyMicrosSchema.parse("9007199254740993"),
      });
      expect(
        evaluate({
          activeRevisions: [huge],
          proposal: proposal({
            proposedSpendMicros: MoneyMicrosSchema.parse("9007199254740994"),
          }),
        }).reasons,
      ).toEqual(["spend_exceeds_per_action_limit"]);
    });

    it("still applies every low-risk constraint", () => {
      expect(
        evaluate({
          activeRevisions: [spending],
          proposal: proposal({ reversible: false, riskClass: 3 }),
          rollingSpendSnapshot: snapshot(),
        }).reasons,
      ).toEqual(["risk_class_exceeds_policy", "irreversible_action"]);
    });

    it("records checked rolling accounting alongside the ceiling", () => {
      expect(spend("1").constraints).toMatchObject({
        spendMicros: {
          rollingCeiling: { ceilingMicros: "50000000", periodDays: 30 },
          rollingSpend: {
            status: "checked",
            projectedMicros: "1",
            snapshot: { snapshotId: snapshot().snapshotId },
          },
        },
      });
    });

    it("denies a configured ceiling without a trusted accounting snapshot, even for zero spend", () => {
      const result = evaluate({ activeRevisions: [spending] });
      expect(result.disposition).toBe("deny");
      expect(result.reasons).toEqual(["rolling_spend_unavailable"]);
      expect(result.constraints).toMatchObject({
        spendMicros: {
          rollingSpend: { status: "unavailable", snapshot: null },
        },
      });
    });

    it.each([
      ["39999999", "authorize_without_approval"],
      ["40000000", "authorize_without_approval"],
      ["40000001", "deny"],
    ] as const)(
      "counts settled %s plus reservations and proposal without rounding",
      (settledSpendMicros, disposition) => {
        const result = evaluate({
          activeRevisions: [spending],
          proposal: proposal({
            proposedSpendMicros: MoneyMicrosSchema.parse("5000000"),
          }),
          rollingSpendSnapshot: {
            ...snapshot(),
            settledSpendMicros: MoneyMicrosSchema.parse(settledSpendMicros),
            outstandingReservedMicros: MoneyMicrosSchema.parse("5000000"),
          },
        });
        expect(result.disposition).toBe(disposition);
        expect(result.reasons).toEqual(
          disposition === "deny"
            ? ["rolling_spend_ceiling_exceeded"]
            : ["within_policy"],
        );
        expect(result.constraints).toMatchObject({
          spendMicros: {
            rollingSpend: {
              projectedMicros: (
                BigInt(settledSpendMicros) + 10000000n
              ).toString(),
            },
          },
        });
      },
    );

    it.each([
      { applicationId: otherApplicationId },
      { capability: "foreign.capability" },
      { actionType: "foreign_action" },
      { policyRevisionId: otherApplicationId },
      { policySha256: "f".repeat(64) },
      { periodDays: 29 },
      {
        asOf: "2026-06-01T12:00:00.001Z",
        windowStart: "2026-05-02T12:00:00.001Z",
      },
      {
        asOf: "2026-06-01T11:59:59.999Z",
        windowStart: "2026-05-02T11:59:59.999Z",
      },
      { windowStart: "2026-05-02T12:00:00.001Z" },
      { settledSpendMicros: "-1" },
      { outstandingReservedMicros: "-1" },
      { settledSpendMicros: "1.5" },
      { source: "model_claim" },
      { unexpected: "field" },
    ])(
      "denies malformed or mismatched accounting without echoing it: %j",
      (corruption) => {
        const result = evaluate({
          activeRevisions: [spending],
          rollingSpendSnapshot: { ...snapshot(), ...corruption } as never,
        });
        expect(result.disposition).toBe("deny");
        expect(result.reasons).toEqual(["rolling_spend_snapshot_invalid"]);
        expect(result.constraints).toMatchObject({
          spendMicros: {
            rollingSpend: {
              status: "invalid",
              snapshot: null,
              projectedMicros: null,
            },
          },
        });
      },
    );

    it("preserves stop gates even with valid accounting below the ceiling", () => {
      expect(
        evaluate({
          activeRevisions: [spending],
          rollingSpendSnapshot: snapshot(),
          platformEmergencyStop: true,
          capabilityKilled: true,
          applicationControls: { externalActionsEnabled: false },
        }).reasons,
      ).toEqual([
        "platform_emergency_stop",
        "application_external_actions_disabled",
        "capability_killed",
      ]);
    });

    it("adds integer-micro amounts beyond double precision exactly", () => {
      const large = revision({
        autonomyLevel: "bounded_spend",
        maxSpendPerActionMicros: MoneyMicrosSchema.parse("9007199254740994"),
        rollingSpendCeiling: {
          ceilingMicros: MoneyMicrosSchema.parse("9007199254740998"),
          periodDays: 30,
        },
      });
      const account = {
        ...snapshot(),
        settledSpendMicros: MoneyMicrosSchema.parse("9007199254740993"),
        outstandingReservedMicros: MoneyMicrosSchema.parse("1"),
      };
      expect(
        evaluate({
          activeRevisions: [large],
          rollingSpendSnapshot: account,
          proposal: proposal({
            proposedSpendMicros: MoneyMicrosSchema.parse("4"),
          }),
        }).disposition,
      ).toBe("authorize_without_approval");
      const refused = evaluate({
        activeRevisions: [large],
        rollingSpendSnapshot: account,
        proposal: proposal({
          proposedSpendMicros: MoneyMicrosSchema.parse("5"),
        }),
      });
      expect(refused.reasons).toEqual(["rolling_spend_ceiling_exceeded"]);
      expect(refused.constraints).toMatchObject({
        spendMicros: { rollingSpend: { projectedMicros: "9007199254740999" } },
      });
    });
  });

  describe("time windows", () => {
    // Weekdays 09:00-17:00 in New York (UTC-4 in June, UTC-5 in January).
    const windowed = (timezone = "America/New_York") =>
      revision({
        timeWindows: {
          timezone,
          windows: [
            { daysOfWeek: [1, 2, 3, 4, 5], start: "09:00", end: "17:00" },
          ],
        },
      });
    const at = (iso: string, timezone?: string) =>
      evaluate({
        activeRevisions: [windowed(timezone)],
        proposal: proposal({
          requestedAt: iso,
          evidence: [{ id: "e", observedAt: iso }],
        }),
      });

    it("treats start as inclusive and end as exclusive in local time", () => {
      // Monday 2026-06-01.
      expect(at("2026-06-01T13:00:00.000Z").disposition).toBe(
        "authorize_without_approval",
      );
      expect(at("2026-06-01T12:59:59.999Z").reasons).toEqual([
        "outside_time_window",
      ]);
      expect(at("2026-06-01T20:59:59.000Z").disposition).toBe(
        "authorize_without_approval",
      );
      expect(at("2026-06-01T21:00:00.000Z").reasons).toEqual([
        "outside_time_window",
      ]);
      expect(at("2026-06-01T21:00:00.000Z").constraints).toMatchObject({
        timeWindow: { timezone: "America/New_York", day: 1, time: "17:00" },
      });
    });

    it("follows daylight saving and local weekdays", () => {
      // Monday 2026-01-05 09:00 EST is 14:00 UTC.
      expect(at("2026-01-05T13:30:00.000Z").reasons).toEqual([
        "outside_time_window",
      ]);
      expect(at("2026-01-05T14:00:00.000Z").disposition).toBe(
        "authorize_without_approval",
      );
      // Saturday 2026-06-06 local time.
      expect(at("2026-06-06T15:00:00.000Z").reasons).toEqual([
        "outside_time_window",
      ]);
      // 2026-06-06T02:00Z is still Friday evening in Los Angeles but
      // Saturday in UTC; the window uses the policy timezone.
      const friday = evaluate({
        activeRevisions: [
          revision({
            timeWindows: {
              timezone: "America/Los_Angeles",
              windows: [{ daysOfWeek: [5], start: "18:00", end: "24:00" }],
            },
          }),
        ],
        proposal: proposal({
          requestedAt: "2026-06-06T02:00:00.000Z",
          evidence: [{ id: "e", observedAt: "2026-06-06T02:00:00.000Z" }],
        }),
      });
      expect(friday.disposition).toBe("authorize_without_approval");
    });
  });

  describe("evidence", () => {
    const evidence = (observedAt: string[], minimumCount = 2) =>
      evaluate({
        activeRevisions: [
          revision({ evidence: { minimumCount, maxAgeSeconds: 3600 } }),
        ],
        proposal: proposal({
          evidence: observedAt.map((at, index) => ({
            id: `e-${String(index)}`,
            observedAt: at,
          })),
        }),
      });

    it("requires enough distinct fresh references", () => {
      expect(evidence(["2026-06-01T11:00:00.000Z"]).reasons).toEqual([
        "evidence_insufficient",
      ]);
      expect(
        evidence(["2026-06-01T11:00:00.000Z", "2026-06-01T11:59:00.000Z"])
          .disposition,
      ).toBe("authorize_without_approval");
      const duplicate = evaluate({
        activeRevisions: [
          revision({ evidence: { minimumCount: 2, maxAgeSeconds: 3600 } }),
        ],
        proposal: proposal({
          evidence: [
            { id: "same", observedAt: "2026-06-01T11:00:00.000Z" },
            { id: "same", observedAt: "2026-06-01T11:30:00.000Z" },
          ],
        }),
      });
      expect(duplicate.reasons).toEqual(["evidence_insufficient"]);
    });

    it("distinguishes stale evidence and ignores observations after the request", () => {
      expect(
        evidence(["2026-06-01T10:59:59.999Z", "2026-06-01T11:30:00.000Z"])
          .reasons,
      ).toEqual(["evidence_stale"]);
      // Exactly maxAge old is still fresh.
      expect(
        evidence(["2026-06-01T11:00:00.000Z", "2026-06-01T11:30:00.000Z"])
          .disposition,
      ).toBe("authorize_without_approval");
      expect(
        evidence(["2026-06-01T12:00:00.001Z", "2026-06-01T11:30:00.000Z"])
          .reasons,
      ).toEqual(["evidence_insufficient"]);
    });

    it("accepts a zero-evidence requirement", () => {
      expect(evidence([], 0).disposition).toBe("authorize_without_approval");
    });
  });

  it("returns reasons in stable catalog order regardless of detection order", () => {
    const result = evaluate({
      proposal: proposal({
        evidence: [],
        audienceClass: "public",
        proposedSpendMicros: MoneyMicrosSchema.parse("10"),
        reversible: false,
        riskClass: 4,
      }),
    });
    expect(result.disposition).toBe("require_approval");
    expect(result.reasons).toEqual([
      "risk_class_exceeds_policy",
      "irreversible_action",
      "spend_not_permitted",
      "audience_class_not_permitted",
      "evidence_insufficient",
    ]);
    const indexes = result.reasons.map((code) =>
      AutonomyReasonCodes.indexOf(code),
    );
    expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
  });

  it("is deterministic for identical input", () => {
    expect(evaluate()).toEqual(evaluate());
  });
});

describe("policy body validation", () => {
  it("rejects wildcard or glob identifiers", () => {
    for (const capability of ["*", "social.*", "social.publish*", ""]) {
      expect(() => body({ capability })).toThrow();
    }
    expect(() => body({ actionType: "*" })).toThrow();
  });

  it("ties spend and reversibility to the autonomy level", () => {
    expect(() =>
      body({ maxSpendPerActionMicros: MoneyMicrosSchema.parse("1") }),
    ).toThrow();
    expect(() => body({ autonomyLevel: "bounded_spend" })).toThrow();
    expect(() => body({ reversibleOnly: false })).toThrow();
    expect(() =>
      body({
        rollingSpendCeiling: { ceilingMicros: "1", periodDays: 1 },
      } as never),
    ).toThrow();
  });

  it("rejects invalid effective ranges, windows and timezones", () => {
    expect(() => body({ expiresAt: "2026-01-01T00:00:00.000Z" })).toThrow();
    expect(() =>
      body({
        timeWindows: {
          timezone: "Mars/Olympus",
          windows: [{ daysOfWeek: [1], start: "09:00", end: "10:00" }],
        },
      }),
    ).toThrow();
    expect(() =>
      body({
        timeWindows: {
          timezone: "UTC",
          windows: [{ daysOfWeek: [1], start: "22:00", end: "02:00" }],
        },
      }),
    ).toThrow();
  });
});

describe("capabilityAutonomyAuthorityIncreases", () => {
  const current = body({
    timeWindows: {
      timezone: "UTC",
      windows: [{ daysOfWeek: [1, 2, 3], start: "09:00", end: "17:00" }],
    },
  });

  it("treats first activation as an increase", () => {
    expect(capabilityAutonomyAuthorityIncreases(null, current)).toEqual([
      "no_active_revision",
    ]);
  });

  it("accepts equal or narrower authority as a non-increase", () => {
    expect(capabilityAutonomyAuthorityIncreases(current, current)).toEqual([]);
    const narrower = body({
      autonomyLevel: "draft",
      maxRiskClass: 0,
      permittedAudienceClasses: ["internal"],
      maxAudienceSize: 10,
      evidence: { minimumCount: 3, maxAgeSeconds: 60 },
      effectiveFrom: "2026-02-01T00:00:00.000Z",
      expiresAt: "2026-12-01T00:00:00.000Z",
      timeWindows: {
        timezone: "UTC",
        windows: [{ daysOfWeek: [2], start: "10:00", end: "12:00" }],
      },
    });
    expect(capabilityAutonomyAuthorityIncreases(current, narrower)).toEqual([]);
  });

  it("names every broadened dimension", () => {
    const broader = body({
      autonomyLevel: "bounded_spend",
      maxRiskClass: 2,
      permittedAudienceClasses: ["public"],
      maxAudienceSize: null,
      maxSpendPerActionMicros: MoneyMicrosSchema.parse("1"),
      evidence: { minimumCount: 0, maxAgeSeconds: 3600 },
      effectiveFrom: "2025-12-01T00:00:00.000Z",
      expiresAt: "2027-06-01T00:00:00.000Z",
      timeWindows: {
        timezone: "UTC",
        windows: [{ daysOfWeek: [4], start: "09:00", end: "17:00" }],
      },
    });
    expect(capabilityAutonomyAuthorityIncreases(current, broader)).toEqual([
      "autonomyLevel",
      "maxRiskClass",
      "permittedAudienceClasses",
      "maxAudienceSize",
      "timeWindows",
      "maxSpendPerActionMicros",
      "evidence",
      "effectiveFrom",
      "expiresAt",
    ]);
  });

  it("treats removed windows, a different timezone and a looser spend ceiling as increases", () => {
    expect(
      capabilityAutonomyAuthorityIncreases(
        current,
        body({ timeWindows: null }),
      ),
    ).toEqual(["timeWindows"]);
    expect(
      capabilityAutonomyAuthorityIncreases(
        current,
        body({
          timeWindows: {
            timezone: "Europe/London",
            windows: [{ daysOfWeek: [1], start: "10:00", end: "11:00" }],
          },
        }),
      ),
    ).toEqual(["timeWindows"]);
    const spending = (ceilingMicros: string, periodDays: number) =>
      body({
        autonomyLevel: "bounded_spend",
        maxSpendPerActionMicros: MoneyMicrosSchema.parse("10"),
        rollingSpendCeiling: {
          ceilingMicros: MoneyMicrosSchema.parse(ceilingMicros),
          periodDays,
        },
      });
    expect(
      capabilityAutonomyAuthorityIncreases(
        spending("100", 30),
        spending("100", 7),
      ),
    ).toEqual(["rollingSpendCeiling"]);
    expect(
      capabilityAutonomyAuthorityIncreases(
        spending("100", 30),
        spending("50", 30),
      ),
    ).toEqual([]);
    expect(
      capabilityAutonomyAuthorityIncreases(
        body({ reversibleOnly: true, autonomyLevel: "draft" }),
        body({ reversibleOnly: false, autonomyLevel: "draft" }),
      ),
    ).toEqual(["reversibleOnly"]);
  });

  it("refuses to compare different capability tuples", () => {
    expect(() =>
      capabilityAutonomyAuthorityIncreases(
        current,
        body({ actionType: "other" }),
      ),
    ).toThrow();
  });
});
