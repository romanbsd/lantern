import { describe, expect, it } from "vitest";
import {
  AttributionObservationContentSchema,
  type AttributionObservationContent,
} from "@lantern/contracts";
import { evaluateAttributionConfidence } from "../src/attribution-confidence.js";

const subject = {
  kind: "experiment" as const,
  experimentId: "11111111-1111-4111-8111-111111111111",
};
const baseTime = "2026-09-01T00:00:00.000Z";

function observation(
  id: number,
  role: AttributionObservationContent["role"],
  patch: Partial<AttributionObservationContent> = {},
) {
  const defaults: Record<AttributionObservationContent["role"], string> = {
    action: "2026-09-01T00:00:00.000Z",
    exposure: "2026-09-02T00:00:00.000Z",
    baseline: "2026-08-20T00:00:00.000Z",
    outcome: "2026-09-08T00:00:00.000Z",
    guardrail: "2026-09-08T00:00:00.000Z",
    methodology: "2026-08-31T00:00:00.000Z",
    competing_intervention: "2026-09-02T00:00:00.000Z",
  };
  return {
    id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    observedAt: defaults[role],
    sourceKeys: [`provider-${String(id)}`],
    content: AttributionObservationContentSchema.parse({
      schemaVersion: "1.0.0",
      subject,
      role,
      status: "observed",
      occurredAt: defaults[role],
      windowStart: null,
      windowEnd: null,
      identityCoverage: 0.95,
      measurementCoverage: 0.94,
      contamination: "absent",
      ...patch,
    }),
  };
}

function cleanEvidence() {
  const digest = "a".repeat(64);
  return [
    observation(1, "action"),
    observation(2, "exposure"),
    observation(3, "baseline", { baselineComparable: true }),
    observation(4, "outcome", { claimKey: "activation", claimDigest: digest }),
    observation(5, "outcome", { claimKey: "activation", claimDigest: digest }),
    observation(6, "methodology", {
      designStrength: "randomized_holdout",
      methodologyId: "growthbook-holdout",
      methodologyVersion: "2.1",
      methodologySupported: true,
      successCriteriaPrecommitted: true,
      sampleRatioMismatch: false,
    }),
  ];
}

function evaluate(evidence = cleanEvidence()) {
  return evaluateAttributionConfidence({
    id: "99999999-9999-4999-8999-999999999999",
    companyId: "22222222-2222-4222-8222-222222222222",
    applicationId: "33333333-3333-4333-8333-333333333333",
    subject,
    requestSha256: "b".repeat(64),
    evidence,
    evaluatedAt: "2026-09-10T00:00:00.000Z",
    supersedesAssessmentId: null,
    createdBy: "operator-1",
  });
}

describe("evaluateAttributionConfidence", () => {
  it("grades a complete randomized holdout with agreeing evidence as strong", () => {
    const result = evaluate();
    expect(result.grade).toBe("strong");
    expect(result.authorizedUses).toEqual([
      "audit_recollection",
      "human_diagnostic_context",
      "human_decision",
      "learning_candidate",
      "bounded_scale_recommendation",
    ]);
  });

  it.each([
    [
      "sample ratio mismatch",
      { sampleRatioMismatch: true },
      "methodology.sample_ratio_mismatch",
    ],
    [
      "post-hoc success criteria",
      { successCriteriaPrecommitted: false },
      "methodology.post_hoc_success_criteria",
    ],
    [
      "unsupported method",
      { methodologySupported: false },
      "methodology.unsupported",
    ],
  ])("makes %s unusable", (_name, patch, reason) => {
    const evidence = cleanEvidence().map((item) =>
      item.content.role === "methodology"
        ? observation(6, "methodology", {
            ...item.content,
            ...patch,
          })
        : item,
    );
    const result = evaluate(evidence);
    expect(result.grade).toBe("unusable");
    expect(result.reasonCodes).toContain(reason);
    expect(result.authorizedUses).toEqual(["audit_recollection"]);
  });

  it("caps unknown or low coverage without treating it as zero", () => {
    const unknown = evaluate(
      cleanEvidence().map((item) => ({
        ...item,
        content: { ...item.content, identityCoverage: null },
      })),
    );
    const low = evaluate(
      cleanEvidence().map((item) => ({
        ...item,
        content: { ...item.content, identityCoverage: 0.25 },
      })),
    );
    expect(unknown.grade).toBe("weak");
    expect(unknown.reasonCodes).toContain(
      "identity_assignment_coverage.unknown",
    );
    expect(low.grade).toBe("weak");
    expect(low.reasonCodes).toContain("identity_assignment_coverage.low");
  });

  it("keeps no-data, provider-error, unsupported, and observed-zero distinct", () => {
    const grades = [
      "no_data",
      "provider_error",
      "unsupported",
      "observed_zero",
    ].map((status) =>
      evaluate(
        cleanEvidence().map((item) =>
          item.content.role === "outcome"
            ? observation(Number(item.id.slice(-1)), "outcome", {
                ...item.content,
                status: status as AttributionObservationContent["status"],
              })
            : item,
        ),
      ),
    );
    expect(grades.slice(0, 3).map((item) => item.grade)).toEqual([
      "unusable",
      "unusable",
      "unusable",
    ]);
    expect(grades[3]?.grade).toBe("strong");
  });

  it("rejects outcome timing before exposure and material source disagreement", () => {
    const early = cleanEvidence().map((item) =>
      item.content.role === "outcome"
        ? { ...item, content: { ...item.content, occurredAt: baseTime } }
        : item,
    );
    expect(evaluate(early).reasonCodes).toContain("temporal.invalid_order");

    const conflict = cleanEvidence();
    conflict[4] = observation(5, "outcome", {
      claimKey: "activation",
      claimDigest: "c".repeat(64),
    });
    expect(evaluate(conflict).reasonCodes).toContain(
      "source.material_conflict",
    );
  });

  it("does not call repeated claims from one source strong agreement", () => {
    const evidence = cleanEvidence().map((item) =>
      item.content.role === "outcome"
        ? { ...item, sourceKeys: ["same-provider@1"] }
        : item,
    );
    const result = evaluate(evidence);
    expect(result.grade).toBe("moderate");
    expect(result.reasonCodes).toContain("source.single_or_unkeyed");
  });

  it("makes future-dated observations unusable", () => {
    const evidence = cleanEvidence();
    evidence[3] = {
      ...evidence[3]!,
      observedAt: "2026-09-11T00:00:00.000Z",
    };
    const result = evaluate(evidence);
    expect(result.grade).toBe("unusable");
    expect(result.reasonCodes).toContain("temporal.future_observation");
  });

  it("rejects unexpected identifier-shaped payload fields at the contract boundary", () => {
    expect(() =>
      AttributionObservationContentSchema.parse({
        ...cleanEvidence()[0]!.content,
        userId: "customer-123",
      }),
    ).toThrow();
  });
});
