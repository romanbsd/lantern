import { randomUUID } from "node:crypto";
import type {
  Experiment,
  ExperimentDecisionRecord,
  ExperimentMeasurementBinding,
} from "@lantern/contracts";
import {
  ExperimentDecisionInvariantError,
  type ExperimentDecisionContext,
  type ExperimentDecisionStore,
  type LifecycleMeasurementRecord,
} from "@lantern/db";
import { createLogger } from "@lantern/observability";
import { describe, expect, it } from "vitest";
import {
  ExperimentDecisionService,
  experimentDecisionMaxAgeHoursFromEnv,
} from "../src/experiment-decision-service.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const experimentId = "22222222-2222-4222-8222-222222222222";
const planId = "33333333-3333-4333-8333-333333333333";
const evidenceId = "44444444-4444-4444-8444-444444444444";
const snapshotId = "55555555-5555-4555-8555-555555555555";
const bindingId = "66666666-6666-4666-8666-666666666666";
const now = () => new Date("2026-09-20T12:00:00.000Z");

function experiment(status: Experiment["status"] = "running"): Experiment {
  return {
    id: experimentId,
    applicationId,
    hypothesisId: "77777777-7777-4777-8777-777777777777",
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
  decision: "continue" | "candidate_win" = "candidate_win",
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
  } as LifecycleMeasurementRecord;
}

class MemoryDecisionStore implements ExperimentDecisionStore {
  readonly bindings: ExperimentMeasurementBinding[] = [];
  readonly decisions: ExperimentDecisionRecord[] = [];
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
}

function harness(record: LifecycleMeasurementRecord | null = measurement()) {
  const store = new MemoryDecisionStore();
  const service = new ExperimentDecisionService(
    store,
    {
      findAdmittedSnapshotByEvidence: async () => record,
    },
    createLogger({ service: "experiment-decision-test", level: "silent" }),
    24,
    now,
  );
  return { store, service };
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
});
