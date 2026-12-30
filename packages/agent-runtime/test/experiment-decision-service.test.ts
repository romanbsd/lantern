import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  ExperimentIdSchema,
  HypothesisIdSchema,
} from "@lantern/contracts";
import { randomUUID } from "node:crypto";
import type {
  Experiment,
  ExperimentDecisionMaterialization,
  ExperimentDecisionRecord,
  ExperimentMeasurementBinding,
} from "@lantern/contracts";
import {
  ExperimentDecisionInvariantError,
  ExperimentDecisionRequestConflictError,
  type ExperimentDecisionContext,
  type ExperimentDecisionStore,
  type LifecycleMeasurementRecord,
} from "@lantern/db";
import { describe, expect, it, vi } from "vitest";
import {
  ExperimentDecisionService,
  experimentDecisionMaxAgeHoursFromEnv,
} from "../src/experiment-decision-service.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const experimentId = ExperimentIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);
const planId = "33333333-3333-4333-8333-333333333333";
const evidenceId = EvidenceIdSchema.parse(
  "44444444-4444-4444-8444-444444444444",
);
const snapshotId = "55555555-5555-4555-8555-555555555555";
const bindingId = "66666666-6666-4666-8666-666666666666";
const now = () => new Date("2026-09-20T12:00:00.000Z");

function experiment(status: Experiment["status"] = "running"): Experiment {
  return {
    id: experimentId,
    applicationId,
    hypothesisId: HypothesisIdSchema.parse(
      "77777777-7777-4777-8777-777777777777",
    ),
    title: "Lifecycle onboarding experiment",
    status,
    audience: "new users",
    channel: "lifecycle",
    message: "Improve activation",
    mechanism: "guided sequence",
    assetIds: [],
    primaryMetric: "activation_rate",
    guardrails: ["unsubscribe_rate"],
    baseline: 0.2,
    target: 0.3,
    minimumSample: 100,
    timeboxDays: 14,
    budgetLimitMicros: "1000000",
    autonomyLevel: "L1",
    result: null,
    confidence: null,
    decision: "pending",
    learning: null,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-10T00:00:00.000Z",
  };
}

function binding(): ExperimentMeasurementBinding {
  return {
    id: bindingId,
    applicationId,
    experimentId,
    measurementPlanId: planId,
    requestId: "88888888-8888-4888-8888-888888888888",
    requestSha256: "a".repeat(64),
    createdBy: "operator-1",
    createdAt: "2026-09-10T00:00:00.000Z",
  };
}

function measurement(
  decision: "continue" | "candidate_win" | "stop_harm" = "candidate_win",
  observedAt = "2026-09-20T10:00:00.000Z",
): LifecycleMeasurementRecord {
  return {
    id: snapshotId,
    applicationId,
    planId,
    observedAt,
    evidenceId,
    decision: {
      decision,
      admissible: true,
      issues: [],
      allowedUses:
        decision === "candidate_win" ? ["experiment_decision_evidence"] : [],
      evaluatorVersion: "1.0.0",
      treatmentExposed: 100,
      holdoutExposed: 100,
    },
    snapshot: {
      result: {
        effect: { absoluteEffect: 0.12 },
        significance: { confidenceLevel: 0.95 },
      },
    },
  } as unknown as LifecycleMeasurementRecord;
}

class MemoryDecisionStore implements ExperimentDecisionStore {
  readonly bindings: ExperimentMeasurementBinding[] = [];
  readonly decisions: ExperimentDecisionRecord[] = [];
  readonly materializations: ExperimentDecisionMaterialization[] = [];
  contextValue: ExperimentDecisionContext | null = {
    experiment: experiment(),
    binding: binding(),
  };

  async bind(value: ExperimentMeasurementBinding) {
    this.bindings.push(value);
    return { binding: value, replayed: false };
  }
  async context() {
    return this.contextValue;
  }
  async create(value: ExperimentDecisionRecord) {
    const prior = this.decisions.find(
      (record) =>
        record.applicationId === value.applicationId &&
        record.requestId === value.requestId,
    );
    if (prior) {
      if (prior.requestSha256 !== value.requestSha256)
        throw new ExperimentDecisionRequestConflictError(
          "Changed request identity",
        );
      return { decision: prior, replayed: true };
    }
    this.decisions.push(value);
    return { decision: value, replayed: false };
  }
  async list(application: string, experimentKey: string) {
    return this.decisions.filter(
      (value) =>
        value.applicationId === application &&
        value.experimentId === experimentKey,
    );
  }
  async getDecision(application: string, decisionKey: string) {
    return (
      this.decisions.find(
        (value) =>
          value.applicationId === application && value.id === decisionKey,
      ) ?? null
    );
  }
  async getBySnapshot(
    application: string,
    experimentKey: string,
    snapshotKey: string,
  ) {
    return (
      this.decisions.find(
        (record) =>
          record.applicationId === application &&
          record.experimentId === experimentKey &&
          record.measurementSnapshotId === snapshotKey,
      ) ?? null
    );
  }
  async recordMaterialization(value: ExperimentDecisionMaterialization) {
    const existing = this.materializations.find(
      (materialization) => materialization.decisionId === value.decisionId,
    );
    if (existing) return { materialization: existing, replayed: true };
    this.materializations.push(value);
    return { materialization: value, replayed: false };
  }
  async listMaterializations(application: string, experimentKey: string) {
    return this.materializations.filter(
      (value) =>
        value.applicationId === application &&
        value.experimentId === experimentKey,
    );
  }
}

function harness(record: LifecycleMeasurementRecord | null = measurement()) {
  const store = new MemoryDecisionStore();
  const transitionExperiment = vi.fn(
    async (
      _application: string,
      _experiment: string,
      transition: { toStatus: Experiment["status"] },
    ) => ({
      ...experiment(),
      status: transition.toStatus,
      updatedAt: now().toISOString(),
    }),
  );
  const service = new ExperimentDecisionService(
    store,
    {
      findAdmittedSnapshotByEvidence: async () => record,
    },
    { transitionExperiment },
    vi.fn(async () => {}),
    24,
    now,
  );
  return { store, service, transitionExperiment };
}

describe("ExperimentDecisionService", () => {
  it("validates the configurable snapshot-age ceiling", () => {
    expect(experimentDecisionMaxAgeHoursFromEnv(undefined)).toBe(168);
    expect(experimentDecisionMaxAgeHoursFromEnv("24")).toBe(24);
    expect(() => experimentDecisionMaxAgeHoursFromEnv("0")).toThrow(
      /between 1 and 8760/,
    );
    expect(() => experimentDecisionMaxAgeHoursFromEnv("1.5")).toThrow(
      /between 1 and 8760/,
    );
  });

  it("records an application-scoped immutable measurement binding", async () => {
    const { service, store } = harness();
    const result = await service.bind(
      applicationId,
      experimentId,
      { requestId: randomUUID(), measurementPlanId: planId },
      "operator-1",
    );
    expect(result.replayed).toBe(false);
    expect(store.bindings[0]).toMatchObject({
      applicationId,
      experimentId,
      measurementPlanId: planId,
      createdBy: "operator-1",
    });
    expect(store.bindings[0]?.requestSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("persists accepted scale evidence with complete lineage", async () => {
    const { service, store } = harness();
    const result = await service.decide(
      applicationId,
      experimentId,
      {
        requestId: randomUUID(),
        measurementEvidenceId: evidenceId,
        action: "scale",
        rationale: "The precommitted activation target was met.",
      },
      "operator-1",
    );
    expect(result.decision).toMatchObject({
      experimentId,
      bindingId,
      measurementSnapshotId: snapshotId,
      measurementEvidenceId: evidenceId,
      action: "scale",
      verdict: "accepted",
      reasonCodes: [],
      experimentStatus: "running",
    });
    expect(store.decisions).toHaveLength(1);
  });

  it("persists policy refusals instead of hiding them", async () => {
    const { service } = harness(
      measurement("candidate_win", "2026-09-18T10:00:00.000Z"),
    );
    const result = await service.decide(
      applicationId,
      experimentId,
      {
        requestId: randomUUID(),
        measurementEvidenceId: evidenceId,
        action: "scale",
        rationale: "Attempt to use an old snapshot.",
      },
      "operator-1",
    );
    expect(result.decision).toMatchObject({
      verdict: "refused",
      reasonCodes: ["measurement_stale"],
    });
  });

  it("refuses evidence from a different measurement plan", async () => {
    const record = measurement();
    const { service, store } = harness({
      ...record,
      planId: "99999999-9999-4999-8999-999999999999",
    });
    await expect(
      service.decide(
        applicationId,
        experimentId,
        {
          requestId: randomUUID(),
          measurementEvidenceId: evidenceId,
          action: "scale",
          rationale: "Cross-plan attempt.",
        },
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(ExperimentDecisionInvariantError);
    expect(store.decisions).toHaveLength(0);
  });

  it("records the stricter scheduled policy and refuses a stale automatic stop", async () => {
    const { service } = harness(
      measurement("stop_harm", "2026-09-18T10:00:00.000Z"),
    );
    const result = await service.decide(
      applicationId,
      experimentId,
      {
        requestId: randomUUID(),
        measurementEvidenceId: evidenceId,
        action: "stop",
        rationale: "Scheduled harm readout.",
      },
      "lantern-experiment-evaluator",
      "service",
    );
    expect(result.decision).toMatchObject({
      verdict: "refused",
      reasonCodes: ["measurement_stale"],
      policyVersion: "1.1.0:scheduled",
      createdBy: "lantern-experiment-evaluator",
    });
  });

  it("never reattributes an idempotent decision across actor kind or identity", async () => {
    const { service, store } = harness();
    const request = {
      requestId: randomUUID(),
      measurementEvidenceId: evidenceId,
      action: "scale" as const,
      rationale: "Same logical request.",
    };
    const first = await service.decide(
      applicationId,
      experimentId,
      request,
      "operator-1",
    );
    expect(
      (await service.decide(applicationId, experimentId, request, "operator-1"))
        .replayed,
    ).toBe(true);
    await expect(
      service.decide(
        applicationId,
        experimentId,
        request,
        "operator-1",
        "service",
      ),
    ).rejects.toBeInstanceOf(ExperimentDecisionRequestConflictError);
    await expect(
      service.decide(applicationId, experimentId, request, "operator-2"),
    ).rejects.toBeInstanceOf(ExperimentDecisionRequestConflictError);
    expect(store.decisions).toEqual([first.decision]);
  });

  it("materializes an accepted scale decision as a won outcome with evidence causation", async () => {
    const { service, store, transitionExperiment } = harness();
    const decision = await service.decide(
      applicationId,
      experimentId,
      {
        requestId: randomUUID(),
        measurementEvidenceId: evidenceId,
        action: "scale",
        rationale: "Activation improved with the precommitted confidence.",
      },
      "operator-1",
    );
    const result = await service.materialize(
      applicationId,
      experimentId,
      decision.decision.id,
      {},
      "operator-1",
    );

    expect(transitionExperiment).toHaveBeenCalledWith(
      applicationId,
      experimentId,
      expect.objectContaining({
        toStatus: "won",
        result: 0.12,
        confidence: 0.95,
        decision: "scale",
        evidenceIds: [evidenceId],
      }),
      expect.objectContaining({ requestId: decision.decision.id }),
    );
    expect(result.materialization).toMatchObject({
      decisionId: decision.decision.id,
      effectKind: "transitioned",
      fromStatus: "running",
      toStatus: "won",
      lifecycleRequestId: decision.decision.id,
    });
    expect(store.materializations).toHaveLength(1);
  });

  it("materializes safe stop as retired without claiming a lost outcome", async () => {
    const { service, transitionExperiment } = harness(measurement("continue"));
    const decision = await service.decide(
      applicationId,
      experimentId,
      {
        requestId: randomUUID(),
        measurementEvidenceId: evidenceId,
        action: "stop",
        rationale: "Operator chose the safe stop.",
      },
      "operator-1",
    );
    await service.materialize(
      applicationId,
      experimentId,
      decision.decision.id,
      {},
      "operator-1",
    );
    expect(transitionExperiment).toHaveBeenCalledWith(
      applicationId,
      experimentId,
      { toStatus: "retired" },
      expect.objectContaining({ requestId: decision.decision.id }),
    );
  });

  it("records continue on a running experiment as an explicit no-change effect", async () => {
    const { service, transitionExperiment } = harness(measurement("continue"));
    const decision = await service.decide(
      applicationId,
      experimentId,
      {
        requestId: randomUUID(),
        measurementEvidenceId: evidenceId,
        action: "continue",
        rationale: "Continue collecting the precommitted sample.",
      },
      "operator-1",
    );
    const result = await service.materialize(
      applicationId,
      experimentId,
      decision.decision.id,
      {},
      "operator-1",
    );
    expect(transitionExperiment).not.toHaveBeenCalled();
    expect(result.materialization).toMatchObject({
      effectKind: "no_change",
      fromStatus: "running",
      toStatus: "running",
    });
  });

  it("never materializes a refused decision", async () => {
    const { service, transitionExperiment } = harness(
      measurement("candidate_win", "2026-09-18T10:00:00.000Z"),
    );
    const decision = await service.decide(
      applicationId,
      experimentId,
      {
        requestId: randomUUID(),
        measurementEvidenceId: evidenceId,
        action: "scale",
        rationale: "Attempt to use stale evidence.",
      },
      "operator-1",
    );
    await expect(
      service.materialize(
        applicationId,
        experimentId,
        decision.decision.id,
        {},
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(ExperimentDecisionInvariantError);
    expect(transitionExperiment).not.toHaveBeenCalled();
  });

  it("resumes an insufficient-data experiment and reconciles a repeated materialization", async () => {
    const { service, store, transitionExperiment } = harness(
      measurement("continue"),
    );
    store.contextValue = {
      experiment: experiment("insufficient_data"),
      binding: binding(),
    };
    const decision = await service.decide(
      applicationId,
      experimentId,
      {
        requestId: randomUUID(),
        measurementEvidenceId: evidenceId,
        action: "continue",
        rationale: "The provider now has an admissible continuation readout.",
      },
      "operator-1",
    );
    const request = {};
    const first = await service.materialize(
      applicationId,
      experimentId,
      decision.decision.id,
      request,
      "operator-1",
    );
    const replay = await service.materialize(
      applicationId,
      experimentId,
      decision.decision.id,
      request,
      "operator-1",
    );
    expect(first.materialization).toMatchObject({
      fromStatus: "insufficient_data",
      toStatus: "running",
      effectKind: "transitioned",
    });
    expect(replay).toMatchObject({ replayed: true });
    expect(store.materializations).toHaveLength(1);
    expect(transitionExperiment).toHaveBeenCalledTimes(2);
  });
});
