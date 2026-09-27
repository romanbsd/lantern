import { describe, expect, it } from "vitest";
import {
  GROWTHBOOK_UNSUPPORTED_OPERATIONS,
  GrowthBookExperimentMutationSchema,
  GrowthBookFeatureExperimentSnapshotSchema,
} from "@lantern/contracts";
import {
  assignmentDigest,
  evaluateGrowthBookExperimentProposal,
  validateTargeting,
  weightsSumToOne,
  type GrowthBookPolicyContext,
} from "../src/growthbook-experiment-action-policy.js";

const applicationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const evidenceId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const variations = [
  { id: "var_control", key: "control", name: "Control", value: "off" },
  { id: "var_treatment", key: "treatment", name: "Treatment", value: "on" },
];

function phase(overrides: Record<string, unknown> = {}) {
  return {
    coverage: 0.2,
    dateEnded: null,
    dateStarted: "2026-09-01T00:00:00.000Z",
    hashAttribute: "id",
    hashVersion: 2 as const,
    name: "main",
    targetingCondition: '{"country":{"$eq":"US"}}',
    trafficSplit: [
      { variationId: "var_control", weight: 0.5 },
      { variationId: "var_treatment", weight: 0.5 },
    ],
    ...overrides,
  };
}

function snapshot(
  status: "absent" | "draft" | "running" | "stopped" = "running",
) {
  const active = status === "absent" ? null : phase();
  const base = {
    activePhase: active,
    environmentEnabled: status === "running",
    featureValueType: "string" as const,
    historicalPhases: [],
    identity: {
      applicationId,
      assignmentConfigurationSha256: "0".repeat(64),
      environmentId: "production",
      experimentId: status === "absent" ? null : "exp_1",
      featureId: "checkout",
      integrationConnectionId: connectionId,
      projectId: "prj_1",
      providerRevision: status === "absent" ? 0 : 4,
    },
    observedAt: "2026-09-24T00:00:00.000Z",
    providerResponseDigest: "1".repeat(64),
    rollbackRevisions: [2, 3],
    status,
    variations,
  };
  base.identity.assignmentConfigurationSha256 = assignmentDigest({
    experimentId: base.identity.experimentId,
    featureId: base.identity.featureId,
    phase: active,
    status,
    variations,
  });
  return GrowthBookFeatureExperimentSnapshotSchema.parse(base);
}

function safety(current = snapshot()) {
  return {
    beforeSnapshotEvidenceId: evidenceId,
    expectedAssignmentDigest: current.identity.assignmentConfigurationSha256,
    expectedProviderRevision: current.identity.providerRevision,
    guardrailMetrics: ["refund_rate"],
    hypothesis: "Treatment increases purchase rate",
    idempotencyKey: "idem-key-001-okay",
    killCriteria: "Stop if refund rate rises",
    measurementPlanId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    plannedEnd: "2026-10-01T00:00:00.000Z",
    plannedStart: "2026-09-24T00:00:00.000Z",
    primaryMetric: "purchase_rate",
    rationale: "Bounded canary",
    requestId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    rollbackCriteria: "Revert if guardrail trips",
    rollbackOwner: "operator-1",
  };
}

function context(current = snapshot()): GrowthBookPolicyContext {
  return {
    applicationId,
    connectionApplicationId: applicationId,
    connectionCapabilities: [
      "growthbook.experiments.read",
      "growthbook.experiments.write",
      "growthbook.features.read",
      "growthbook.features.write",
      "growthbook.features.rollback",
    ],
    connectionEnabled: true,
    connectionProvider: "growthbook",
    mappedEnvironmentId: "production",
    mappedProjectId: "prj_1",
    measurementPlanExists: true,
    now: "2026-09-24T12:00:00.000Z",
    primaryMetricExists: true,
    snapshot: current,
  };
}

describe("GrowthBook experiment action policy", () => {
  it("rejects allocations that do not sum to one and sensitive targeting", () => {
    expect(weightsSumToOne([{ weight: 0.5 }, { weight: 0.5 }])).toBe(true);
    expect(weightsSumToOne([{ weight: 0.5 }, { weight: 0.4 }])).toBe(false);
    expect(validateTargeting('{"email":{"$eq":"a@b.c"}}')).toBe(
      "targeting_sensitive_attribute",
    );
    expect(validateTargeting("{")).toBe("targeting_malformed");
    const current = snapshot("draft");
    const mutation = GrowthBookExperimentMutationSchema.parse({
      ...safety(current),
      coverage: 0.5,
      operation: "change_allocation",
      phaseChange: "update_current",
      phaseName: "main",
      phaseStartedAt: "2026-09-24T00:00:00.000Z",
      trafficSplit: [
        { variationId: "var_control", weight: 0.2 },
        { variationId: "var_other", weight: 0.8 },
      ],
    });
    const result = evaluateGrowthBookExperimentProposal(
      mutation,
      context(current),
    );
    expect(result.verdict).toBe("refused");
    expect(result.reasonCodes).toContain("variation_identity_unstable");
  });

  it("previews a stop with the active phase closed and no active assignment", () => {
    const running = snapshot("running");
    const result = evaluateGrowthBookExperimentProposal(
      GrowthBookExperimentMutationSchema.parse({
        ...safety(running),
        operation: "stop_experiment",
        reason: "Guardrail tripped",
        results: "lost",
      }),
      context(running),
    );
    expect(result.verdict).toBe("accepted");
    expect(result.after?.activePhase).toBeNull();
    expect(result.after?.historicalPhases).toMatchObject([
      { dateEnded: "2026-09-24T12:00:00.000Z" },
    ]);
    expect(result.afterAssignmentDigest).toBe(
      assignmentDigest({
        experimentId: "exp_1",
        featureId: "checkout",
        phase: null,
        status: "stopped",
        variations,
      }),
    );
  });

  it("refuses stop when closing the active phase would exceed history limits", () => {
    const running = snapshot("running");
    const full = GrowthBookFeatureExperimentSnapshotSchema.parse({
      ...running,
      historicalPhases: Array.from({ length: 20 }, (_, index) =>
        phase({
          dateEnded: "2026-09-02T00:00:00.000Z",
          name: `old-${String(index)}`,
        }),
      ),
    });
    const result = evaluateGrowthBookExperimentProposal(
      GrowthBookExperimentMutationSchema.parse({
        ...safety(full),
        operation: "stop_experiment",
        reason: "Guardrail tripped",
        results: "lost",
      }),
      context(full),
    );
    expect(result.verdict).toBe("refused");
    expect(result.reasonCodes).toContain("phase_history_full");
    expect(result.after).toBeNull();
  });

  it("refuses a stopped experiment restart and a historical phase rewrite", () => {
    const stopped = evaluateGrowthBookExperimentProposal(
      GrowthBookExperimentMutationSchema.parse({
        ...safety(snapshot("stopped")),
        operation: "stop_experiment",
        reason: "already done",
        results: "inconclusive",
      }),
      context(snapshot("stopped")),
    );
    expect(stopped.reasonCodes).toContain("stop_not_monotonic");
    const running = snapshot("running");
    const rewrite = evaluateGrowthBookExperimentProposal(
      GrowthBookExperimentMutationSchema.parse({
        ...safety(running),
        coverage: 0.1,
        operation: "change_allocation",
        phaseChange: "update_current",
        phaseName: "main",
        phaseStartedAt: "2026-09-24T00:00:00.000Z",
        trafficSplit: [
          { variationId: "var_control", weight: 0.4 },
          { variationId: "var_treatment", weight: 0.6 },
        ],
      }),
      context(running),
    );
    expect(rewrite.reasonCodes).toContain("historical_phase_rewrite");
  });

  it("refuses drift, a missing snapshot, and an unknown rollback revision", () => {
    const current = snapshot();
    const drifted = evaluateGrowthBookExperimentProposal(
      GrowthBookExperimentMutationSchema.parse({
        ...safety(current),
        expectedProviderRevision: 9,
        operation: "stop_experiment",
        reason: "guardrail",
        results: "lost",
      }),
      context(current),
    );
    expect(drifted.reasonCodes).toContain("remote_revision_drift");
    const missing = evaluateGrowthBookExperimentProposal(
      GrowthBookExperimentMutationSchema.parse({
        ...safety(current),
        operation: "stop_experiment",
        reason: "guardrail",
        results: "lost",
      }),
      { ...context(current), snapshot: null },
    );
    expect(missing.reasonCodes).toContain("snapshot_missing");
    const rollback = evaluateGrowthBookExperimentProposal(
      GrowthBookExperimentMutationSchema.parse({
        ...safety(current),
        comment: "restore",
        operation: "rollback_feature_revision",
        revision: 99,
      }),
      context(current),
    );
    expect(rollback.reasonCodes).toContain("rollback_revision_unknown");
  });

  it("accepts a draft allocation change that keeps variation ids", () => {
    const current = snapshot("draft");
    const result = evaluateGrowthBookExperimentProposal(
      GrowthBookExperimentMutationSchema.parse({
        ...safety(current),
        coverage: 0.5,
        operation: "change_allocation",
        phaseChange: "update_current",
        phaseName: "main",
        phaseStartedAt: "2026-09-24T00:00:00.000Z",
        trafficSplit: [
          { variationId: "var_control", weight: 0.25 },
          { variationId: "var_treatment", weight: 0.75 },
        ],
      }),
      context(current),
    );
    expect(result.verdict).toBe("accepted");
    expect(result.changedPaths).toContain("phases.current");
    expect(result.after?.activePhase?.coverage).toBe(0.5);
  });

  it("keeps unsupported operations outside the mutation union", () => {
    const supported = [
      "create_experiment",
      "change_allocation",
      "change_targeting",
      "stop_experiment",
      "rollback_feature_revision",
    ];
    for (const operation of GROWTHBOOK_UNSUPPORTED_OPERATIONS) {
      expect(supported).not.toContain(operation);
    }
  });

  it("previews a guarded two-step create", () => {
    const current = snapshot("absent");
    const result = evaluateGrowthBookExperimentProposal(
      GrowthBookExperimentMutationSchema.parse({
        ...safety(current),
        coverage: 0.1,
        defaultValue: "off",
        hashAttribute: "id",
        hashVersion: 2,
        operation: "create_experiment",
        lanternExperimentId: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa",
        targetingCondition: "{}",
        trackingKey: "checkout.canary",
        valueType: "string",
        variations,
      }),
      context(current),
    );
    expect(result.verdict).toBe("accepted");
    expect(result.risk).toBe("high");
    expect(result.after?.status).toBe("draft");
    expect(result.after?.environmentEnabled).toBe(false);
  });
});
