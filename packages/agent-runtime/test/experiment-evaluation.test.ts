import { describe, expect, it, vi } from "vitest";
import type { Run } from "@lantern/company-model";
import {
  ExperimentEvaluationInputSchema,
  type ExperimentDecisionRecord,
} from "@lantern/contracts";
import { lifecycleMeasurementLookWindow } from "@lantern/core";
import {
  ExperimentDecisionSnapshotConflictError,
  type ExperimentDecisionContext,
  type LifecycleMeasurementPlanRevision,
  type LifecycleMeasurementRecord,
} from "@lantern/db";
import {
  createExperimentEvaluationHandler,
  registerExperimentEvaluationCapability,
} from "../src/experiment-evaluation.js";
import type { AgentWorkerRuntime } from "../src/worker-runtime.js";
import type { DatabaseClient } from "@lantern/db";
import type { ExperimentDecisionService } from "../src/experiment-decision-service.js";

const app = "11111111-1111-4111-8111-111111111111",
  experiment = "22222222-2222-4222-8222-222222222222",
  connection = "33333333-3333-4333-8333-333333333333",
  planId = "44444444-4444-4444-8444-444444444444",
  evidenceId = "55555555-5555-4555-8555-555555555555",
  snapshotId = "66666666-6666-4666-8666-666666666666",
  decisionId = "77777777-7777-4777-8777-777777777777";
function fixture() {
  const plan = {
    id: planId,
    applicationId: app,
    connectionId: connection,
    planKey: "activation",
    revision: 1,
    plan: {
      firstExposureWindowStart: "2026-10-01T00:00:00.000Z",
      exposureWindowHours: 24,
      conversionWindowHours: 24,
      stopRule: { kind: "fixed_horizon", horizonHours: 48 },
    },
  } as LifecycleMeasurementPlanRevision;
  const window = lifecycleMeasurementLookWindow(plan.plan, 1)!;
  const binding = {
    binding: { measurementPlanId: planId },
    experiment: { status: "running" },
  } as ExperimentDecisionContext;
  const measurement = {
    id: snapshotId,
    applicationId: app,
    planId,
    connectionId: connection,
    evidenceId,
    observedAt: "2026-10-03T00:00:00.000Z",
    snapshot: window,
    decision: {
      admissible: true,
      decision: "candidate_win",
      allowedUses: ["experiment_decision_evidence"],
    },
  } as unknown as LifecycleMeasurementRecord;
  const decisions = {
    context: vi.fn(async () => binding as ExperimentDecisionContext | null),
    getBySnapshot: vi.fn(async () => null as ExperimentDecisionRecord | null),
  };
  const decide = vi.fn<ExperimentDecisionService["decide"]>(async () => ({
    decision: {
      id: decisionId,
      verdict: "accepted",
    } as ExperimentDecisionRecord,
    replayed: false,
  }));
  const collect = vi.fn(async () => ({ evidenceId }));
  const audit = vi.fn(async () => {});
  const deps = {
    decisions,
    measurements: {
      findAdmittedSnapshotByEvidence: vi.fn(
        async () => measurement as LifecycleMeasurementRecord | null,
      ),
    },
    plans: {
      getPlanRevision: vi.fn(
        async () => plan as LifecycleMeasurementPlanRevision | null,
      ),
    },
    collect,
    service: { decide },
    audit,
    maxSnapshotAgeHours: 168,
    now: () => new Date("2026-10-04T00:00:00.000Z"),
  };
  const context = {
    run: {
      type: "run",
      schemaVersion: "1.0.0",
      createdAt: "2026-09-09T00:00:00.000Z",
      createdBy: { kind: "service", id: "scheduler" },
      traceId: app,
      causationId: null,
      correlationId: null,
      provenance: [],
      role: "analyst",
      capability: "experiment.evaluate",
      status: "running",
      parentRunId: null,
      startedAt: null,
      completedAt: null,
      id: app,
      companyId: app,
      applicationId: app,
      input: {
        experimentId: experiment,
        collection: {
          connectionId: connection,
          planKey: "activation",
          planRevision: 1,
          lookIndex: 1,
        },
      } as {
        experimentId: string;
        collection: {
          connectionId: string;
          planKey: string;
          planRevision: number;
          lookIndex: number;
        };
        action?: string;
      },
    } satisfies Run,
    progress: vi.fn(async () => {}),
    isCancellationRequested: vi.fn(async () => false),
  };
  return {
    plan,
    binding,
    measurement,
    decisions,
    decide,
    collect,
    audit,
    deps,
    context,
    execute: () => createExperimentEvaluationHandler(deps)(context),
  };
}
describe("scheduled precommitted experiment evaluation", () => {
  it("registers the production deterministic handler without invoking a model or opening another pool", () => {
    const register = vi.fn();
    const f = fixture();
    registerExperimentEvaluationCapability(
      { register } as unknown as AgentWorkerRuntime,
      { sql: {} } as DatabaseClient,
      f.audit,
      f.collect,
      168,
    );
    expect(register).toHaveBeenCalledExactlyOnceWith(
      "experiment.evaluate",
      expect.any(Function),
    );
  });
  it.each([
    ["candidate_win", "scale"],
    ["continue", "continue"],
    ["stop_harm", "stop"],
  ] as const)(
    "maps canonical %s to %s without applying lifecycle/provider writes",
    async (kind, action) => {
      const f = fixture();
      f.measurement.decision.decision = kind;
      // Canonical non-winning verdicts deliberately grant no downstream use.
      if (kind !== "candidate_win") f.measurement.decision.allowedUses = [];
      const output = await f.execute();
      expect(output).toMatchObject({
        disposition: "recorded",
        evidenceId,
        measurementSnapshotId: snapshotId,
        decisionId,
        verdict: "accepted",
      });
      expect(f.decide).toHaveBeenCalledWith(
        app,
        experiment,
        expect.objectContaining({ action, measurementEvidenceId: evidenceId }),
        "lantern-experiment-evaluator",
        "service",
      );
      expect(f.collect).toHaveBeenCalledWith(
        expect.objectContaining({
          run: expect.objectContaining({
            applicationId: app,
            input: f.context.run.input!.collection,
          }),
        }),
      );
      expect(f.audit).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: "experiment.evaluation.completed",
          runId: app,
          actor: { kind: "service", id: "lantern-experiment-evaluator" },
        }),
      );
    },
  );
  it.each([
    "foreign binding",
    "foreign plan",
    "foreign connection",
    "uncommitted look",
  ])("refuses %s before collection", async (change) => {
    const f = fixture();
    if (change === "foreign binding")
      f.binding.binding.measurementPlanId = connection;
    if (change === "foreign plan") f.plan.applicationId = experiment;
    if (change === "foreign connection") f.plan.connectionId = experiment;
    if (change === "uncommitted look")
      f.context.run.input!.collection.lookIndex = 2;
    await expect(f.execute()).rejects.toThrow();
    expect(f.collect).not.toHaveBeenCalled();
    expect(f.decide).not.toHaveBeenCalled();
  });
  it("refuses missing binding/plan and malformed arbitrary-action input", async () => {
    const f = fixture();
    f.decisions.context.mockResolvedValueOnce(null);
    await expect(f.execute()).rejects.toThrow();
    f.deps.plans.getPlanRevision.mockResolvedValueOnce(null);
    await expect(f.execute()).rejects.toThrow();
    f.context.run.input!.action = "scale";
    await expect(f.execute()).rejects.toThrow();
    expect(f.collect).not.toHaveBeenCalled();
  });
  it("does not read an unclosed look or inactive experiment", async () => {
    const f = fixture();
    f.deps.now = () => new Date("2026-10-02");
    expect(await f.execute()).toMatchObject({
      disposition: "window_not_closed",
    });
    f.binding.experiment.status = "retired";
    expect(await f.execute()).toMatchObject({
      disposition: "experiment_inactive",
    });
    expect(f.collect).not.toHaveBeenCalled();
  });
  it.each(["inconclusive", "inadmissible", "permission", "stale", "future"])(
    "preserves %s evidence without a new decision",
    async (reason) => {
      const f = fixture();
      if (reason === "inconclusive")
        f.measurement.decision.decision = "inconclusive";
      if (reason === "inadmissible") f.measurement.decision.admissible = false;
      if (reason === "permission") f.measurement.decision.allowedUses = [];
      if (reason === "stale")
        f.measurement.observedAt = "2026-09-01T00:00:00.000Z";
      if (reason === "future")
        f.measurement.observedAt = "2026-11-01T00:00:00.000Z";
      expect(await f.execute()).toMatchObject({
        evidenceId,
        decisionId: null,
        verdict: null,
      });
      expect(f.decide).not.toHaveBeenCalled();
    },
  );
  it("never automatically stops on stale harm evidence", async () => {
    const f = fixture();
    f.measurement.decision.decision = "stop_harm";
    f.measurement.decision.allowedUses = [];
    f.measurement.observedAt = "2026-09-01T00:00:00.000Z";
    expect(await f.execute()).toMatchObject({ disposition: "stale" });
    expect(f.decide).not.toHaveBeenCalled();
  });
  it.each(["applicationId", "planId", "connectionId", "window"])(
    "refuses collected evidence with changed %s",
    async (field) => {
      const f = fixture();
      if (field === "window")
        f.measurement.snapshot.conversionWindowEnd = "2026-10-05T00:00:00.000Z";
      else Object.assign(f.measurement, { [field]: experiment });
      await expect(f.execute()).rejects.toThrow(/pinned look/);
      expect(f.decide).not.toHaveBeenCalled();
    },
  );
  it("rejects missing canonical hydration rather than trusting collector metadata", async () => {
    const f = fixture();
    f.deps.measurements.findAdmittedSnapshotByEvidence.mockResolvedValueOnce(
      null,
    );
    await expect(f.execute()).rejects.toThrow(/pinned look/);
    f.collect.mockResolvedValueOnce({} as never);
    await expect(f.execute()).rejects.toThrow(/canonical evidence/);
  });
  it("preserves an existing human decision and resolves a concurrent winner", async () => {
    const f = fixture();
    const human = {
      id: decisionId,
      requestId: experiment,
      verdict: "accepted",
    } as ExperimentDecisionRecord;
    f.decisions.getBySnapshot.mockResolvedValueOnce(human);
    expect(await f.execute()).toMatchObject({
      disposition: "already_decided",
      decisionId,
    });
    expect(f.decide).not.toHaveBeenCalled();
    f.decide.mockRejectedValueOnce(
      new ExperimentDecisionSnapshotConflictError("race"),
    );
    f.decisions.getBySnapshot
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(human);
    expect(await f.execute()).toMatchObject({
      disposition: "already_decided",
      decisionId,
    });
  });
  it("uses snapshot-stable request IDs across different runs and repairs stale replay audit", async () => {
    const f = fixture();
    await f.execute();
    const request = f.decide.mock.calls[0]![2];
    f.context.run.id = connection;
    f.measurement.observedAt = "2026-09-01T00:00:00.000Z";
    f.decisions.getBySnapshot.mockResolvedValueOnce({
      id: decisionId,
      requestId: request.requestId,
      verdict: "accepted",
      createdBy: "lantern-experiment-evaluator",
      policyVersion: "1.1.0:scheduled",
    } as ExperimentDecisionRecord);
    f.decide.mockResolvedValueOnce({
      decision: {
        id: decisionId,
        verdict: "accepted",
      } as ExperimentDecisionRecord,
      replayed: true,
    });
    expect(await f.execute()).toMatchObject({
      disposition: "replayed",
      decisionId,
    });
    expect(f.decide.mock.calls[1]![2]).toEqual(request);
  });
  it("preserves a human decision even when its request ID matches the scheduled identity", async () => {
    const f = fixture();
    await f.execute();
    const requestId = f.decide.mock.calls[0]![2].requestId;
    f.decide.mockClear();
    f.decisions.getBySnapshot.mockResolvedValueOnce({
      id: decisionId,
      requestId,
      verdict: "accepted",
      createdBy: "operator-1",
      policyVersion: "1.1.0",
    } as ExperimentDecisionRecord);
    expect(await f.execute()).toMatchObject({
      disposition: "already_decided",
      decisionId,
    });
    expect(f.decide).not.toHaveBeenCalled();
  });
  it("retains collection output on observed cancellation without creating a decision", async () => {
    const f = fixture();
    f.context.isCancellationRequested.mockResolvedValueOnce(true);
    expect(await f.execute()).toMatchObject({
      disposition: "cancelled",
      evidenceId: null,
    });
    expect(f.collect).not.toHaveBeenCalled();
    f.context.isCancellationRequested
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    expect(await f.execute()).toMatchObject({
      disposition: "cancelled",
      evidenceId,
      measurementSnapshotId: snapshotId,
    });
    expect(f.decide).not.toHaveBeenCalled();
  });
  it("propagates audit, storage and unresolved race failures", async () => {
    const f = fixture();
    f.audit.mockRejectedValueOnce(new Error("audit fault"));
    await expect(f.execute()).rejects.toThrow("audit fault");
    f.decide.mockRejectedValueOnce(new Error("store fault"));
    await expect(f.execute()).rejects.toThrow("store fault");
    f.decide.mockRejectedValueOnce(
      new ExperimentDecisionSnapshotConflictError("unresolved"),
    );
    await expect(f.execute()).rejects.toThrow("unresolved");
  });
  it("validates schema and configured age bounds before any work", () => {
    const f = fixture();
    expect(
      ExperimentEvaluationInputSchema.safeParse({
        experimentId: experiment,
        collection: {
          connectionId: connection,
          planKey: "activation",
          planRevision: 1,
          lookIndex: 1,
        },
        windowEnd: "2030-01-01",
      }).success,
    ).toBe(false);
    expect(() =>
      createExperimentEvaluationHandler({ ...f.deps, maxSnapshotAgeHours: 0 }),
    ).toThrow();
  });
});
