import { ApplicationIdSchema, IdempotencyKeySchema } from "@lantern/contracts";
import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import {
  IntegrationConnectionIdSchema,
  LIFECYCLE_MEASUREMENT_MINIMUM_COHORT_PER_ARM,
  lifecycleMeasurementAdapterRevision,
} from "@lantern/contracts";
import { lifecycleMeasurementReadoutDigest } from "@lantern/core";
import {
  EvidenceIdempotencyConflictError,
  IntegrationConnectionNotFoundError,
  LifecycleMeasurementConnectionOwnershipError,
  LifecycleMeasurementExperimentReferenceError,
  LifecycleMeasurementJourneyMismatchError,
  LifecycleMeasurementPlanNotFoundError,
  LifecycleMeasurementSnapshotConflictError,
} from "@lantern/db";
import { classifyHttpError } from "../src/http-errors.js";
import { createLifecycleMeasurementRouter } from "../src/routes/lifecycle-measurement.js";

type Commands = Parameters<typeof createLifecycleMeasurementRouter>[0];

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const connectionId = IntegrationConnectionIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);
const sourceEvidenceId = "33333333-3333-4333-8333-333333333333";
const operator = {
  id: "operator-1",
  email: "operator@example.com",
  name: "Op",
};

function plan() {
  return {
    planKey: "onboarding-holdout",
    revision: 1,
    connectionId: IntegrationConnectionIdSchema.parse(connectionId),
    journeyKey: "onboarding-day-1",
    journeyRevision: 1,
    eligiblePopulationSha256: "a".repeat(64),
    assignedUnit: "account" as const,
    allocation: { treatmentPercent: 90, holdoutPercent: 10 },
    assignmentMethod: "deterministic_hash" as const,
    assignmentConfigurationSha256: "c3".repeat(32),
    // The plan declares when its timeline opens, and the snapshot below reads
    // its windows from that instant.
    firstExposureWindowStart: "2026-09-01T00:00:00.000Z",
    exposureWindowHours: 168,
    conversionWindowHours: 72,
    primaryMetric: {
      metricKey: "activation_rate",
      direction: "increase" as const,
    },
    guardrails: [],
    minimumSamplePerArm: 500,
    minimumExposureCoveragePercent: 95,
    sampleRatioTolerancePercent: 5,
    dataLatencyAllowanceHours: 48,
    minimumConfidenceLevel: 0.95,
    stopRule: { kind: "fixed_horizon" as const, horizonHours: 240 },
  };
}

function snapshot() {
  const readout = {
    provider: "statsig" as const,
    adapterRevision: lifecycleMeasurementAdapterRevision("statsig"),
    providerSnapshotId: "b".repeat(64),
    sourceSha256: "c".repeat(64),
    observedAt: "2026-09-12T00:00:00.000Z",
    status: "complete" as const,
    planKey: "onboarding-holdout",
    planRevision: 1,
    journeyKey: "onboarding-day-1",
    journeyRevision: 1,
    assignmentMethod: "deterministic_hash" as const,
    exposureWindowStart: "2026-09-01T00:00:00.000Z",
    exposureWindowEnd: "2026-09-08T00:00:00.000Z",
    conversionWindowEnd: "2026-09-11T00:00:00.000Z",
    primaryMetricKey: "activation_rate",
    eligiblePopulationSha256: "a".repeat(64),
    assignedUnit: "account" as const,
    arms: {
      treatment: {
        assigned: 9000,
        exposed: 8550,
        conversions: 2052,
        metricValue: 0.24,
      },
      holdout: {
        assigned: 1000,
        exposed: 950,
        conversions: 209,
        metricValue: 0.22,
      },
    },
    result: {
      calculationId: "d".repeat(64),
      calculationVersion: "1.4.2",
      computedAt: "2026-09-11T12:00:00.000Z",
      significance: {
        method: "two_proportion_z_test" as const,
        confidenceLevel: 0.95,
        significant: true,
        pValue: 0.008,
      },
      effect: {
        absoluteEffect: 0.02,
        relativeEffectPercent: 9.09,
        confidenceInterval: { lower: 0.005, upper: 0.035 },
      },
      guardrails: [],
      stopRuleSatisfied: true,
    },
  };
  return {
    ...readout,
    resultSha256: lifecycleMeasurementReadoutDigest(readout),
    sourceEvidenceIds: [sourceEvidenceId],
  };
}

function body(overrides: Record<string, unknown> = {}) {
  return {
    idempotencyKey: IdempotencyKeySchema.parse(
      "lifecycle-holdout-2026-09-12-0001",
    ),
    snapshot: snapshot(),
    ...overrides,
  };
}

function planBody(overrides: Record<string, unknown> = {}) {
  return {
    idempotencyKey: IdempotencyKeySchema.parse(
      "lifecycle-holdout-plan-2026-09-01-0001",
    ),
    plan: plan(),
    ...overrides,
  };
}

function decision(
  kind:
    | "candidate_win"
    | "continue"
    | "inconclusive"
    | "stop_harm" = "candidate_win",
) {
  return {
    decision: kind,
    admissible: kind === "candidate_win",
    issues: [],
    allowedUses:
      kind === "candidate_win" ? ["experiment_decision_evidence" as const] : [],
    evaluatorVersion: "1.0.0",
    treatmentExposed: 8550,
    holdoutExposed: 950,
  };
}

describe("lifecycle measurement routes", () => {
  it("returns the application measurement portfolio", async () => {
    const listFn = vi.fn(async () => ({
      plans: [
        {
          planKey: "onboarding-holdout",
          revision: 1,
          connectionId: IntegrationConnectionIdSchema.parse(connectionId),
          journeyKey: "onboarding-day-1",
          journeyRevision: 1,
          eligiblePopulationSha256: "a".repeat(64),
          createdAt: "2026-09-01T00:00:00.000Z",
        },
      ],
      results: [
        {
          evidenceId: sourceEvidenceId,

          ...snapshot(),
          decision: decision(),
          createdAt: "2026-09-12T00:00:01.000Z",
        },
      ],
    }));
    const app = measurementApp({ listLifecycleMeasurements: listFn });

    const response = await request(app).get(
      `/applications/${applicationId}/lifecycle/measurements`,
    );

    expect(response.status).toBe(200);
    expect(response.body.plans).toHaveLength(1);
    expect(response.body.results[0].decision.decision).toBe("candidate_win");
    expect(listFn).toHaveBeenCalledWith(applicationId);
  });

  it("admits one provider result and reports the decision", async () => {
    const ingestFn = vi.fn(async () => ({
      evidenceId: sourceEvidenceId,
      decision: decision(),
      replayed: false,
    }));
    const app = measurementApp({ ingestLifecycleMeasurementResult: ingestFn });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/measurements/results`)
      .send(body());

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      evidenceId: sourceEvidenceId,
      decision: { decision: "candidate_win" },
      replayed: false,
    });
    expect(ingestFn).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({
        idempotencyKey: IdempotencyKeySchema.parse(
          "lifecycle-holdout-2026-09-12-0001",
        ),
      }),
      operator.id,
    );
  });

  it("answers a replayed result under 200 without claiming a second admission", async () => {
    // The retry submits the same payload and gets the verdict the first
    // admission committed, but no result was recorded this time. Reporting 201
    // would say a second result was admitted, which is exactly what the
    // idempotency key exists to prevent, so the transport reports what the
    // admission did.
    const app = measurementApp({
      ingestLifecycleMeasurementResult: vi.fn(async () => ({
        evidenceId: sourceEvidenceId,
        decision: decision(),
        replayed: true,
      })),
    });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/measurements/results`)
      .send(body());

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      evidenceId: sourceEvidenceId,
      decision: { decision: "candidate_win" },
      replayed: true,
    });
  });

  it("commits a plan revision before any result exists", async () => {
    const recordFn = vi.fn(async () => ({
      plan: {
        planKey: "onboarding-holdout",
        revision: 1,
        connectionId: IntegrationConnectionIdSchema.parse(connectionId),
        journeyKey: "onboarding-day-1",
        journeyRevision: 1,
        eligiblePopulationSha256: "a".repeat(64),
        createdAt: "2026-09-01T00:00:00.000Z",
      },
      replayed: false,
    }));
    const app = measurementApp({ recordLifecycleMeasurementPlan: recordFn });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/measurements/plans`)
      .send(planBody());

    expect(response.status).toBe(201);
    expect(response.body.replayed).toBe(false);
    expect(recordFn).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({ idempotencyKey: planBody().idempotencyKey }),
      operator.id,
    );
  });

  it("replays a plan revision under 200 rather than committing twice", async () => {
    const app = measurementApp({
      recordLifecycleMeasurementPlan: vi.fn(async () => ({
        plan: {
          planKey: "onboarding-holdout",
          revision: 1,
          connectionId: IntegrationConnectionIdSchema.parse(connectionId),
          journeyKey: "onboarding-day-1",
          journeyRevision: 1,
          eligiblePopulationSha256: "a".repeat(64),
          createdAt: "2026-09-01T00:00:00.000Z",
        },
        replayed: true,
      })),
    });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/measurements/plans`)
      .send(planBody());

    expect(response.status).toBe(200);
    expect(response.body.replayed).toBe(true);
  });

  it("refuses a plan that would let a verdict rest on a handful of units", async () => {
    // The sample a verdict may rest on is floored in the declaration every
    // entry point parses, so an arm the caller shrank below the floor is a
    // description of identifiable people rather than of a population, and the
    // request never reaches the service.
    const recordFn = vi.fn();
    const app = measurementApp({ recordLifecycleMeasurementPlan: recordFn });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/measurements/plans`)
      .send(
        planBody({
          plan: {
            ...plan(),
            minimumSamplePerArm:
              LIFECYCLE_MEASUREMENT_MINIMUM_COHORT_PER_ARM - 1,
          },
        }),
      );

    expect(response.status).toBe(400);
    expect(recordFn).not.toHaveBeenCalled();
  });

  it("surfaces a result for an uncommitted plan revision as a 404", async () => {
    const ingestFn = vi.fn(async () => {
      throw new LifecycleMeasurementPlanNotFoundError("not committed");
    });
    const app = measurementApp({ ingestLifecycleMeasurementResult: ingestFn });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/measurements/results`)
      .send(body());

    expect(response.status).toBe(404);
    expect(ingestFn).toHaveBeenCalled();
  });

  it("refuses to let a result carry the plan that judges it", async () => {
    const ingestFn = vi.fn();
    const app = measurementApp({ ingestLifecycleMeasurementResult: ingestFn });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/measurements/results`)
      .send(body({ plan: plan() }));

    expect(response.status).toBe(400);
    expect(ingestFn).not.toHaveBeenCalled();
  });

  it("rejects recipient-shaped fields and never echoes them", async () => {
    const ingestFn = vi.fn();
    const app = measurementApp({ ingestLifecycleMeasurementResult: ingestFn });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/measurements/results`)
      .send(
        body({
          snapshot: { ...snapshot(), recipientEmails: ["person@example.com"] },
          userId: "person@example.com",
        }),
      );

    expect(response.status).toBe(400);
    expect(ingestFn).not.toHaveBeenCalled();
    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toContain("person@example.com");
  });

  it("surfaces an unknown application connection as a 404", async () => {
    const app = measurementApp({
      ingestLifecycleMeasurementResult: vi.fn(async () => {
        throw new IntegrationConnectionNotFoundError(
          "connection was not found",
        );
      }),
    });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/measurements/results`)
      .send(body());

    expect(response.status).toBe(404);
  });

  it("surfaces a changed payload under the same key as a 409 conflict", async () => {
    const app = measurementApp({
      ingestLifecycleMeasurementResult: vi.fn(async () => {
        throw new EvidenceIdempotencyConflictError("different content");
      }),
    });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/measurements/results`)
      .send(body());

    expect(response.status).toBe(409);
  });

  it("surfaces a contradictory provider snapshot as a 409 conflict", async () => {
    const app = measurementApp({
      ingestLifecycleMeasurementResult: vi.fn(async () => {
        throw new LifecycleMeasurementSnapshotConflictError("contradictory");
      }),
    });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/measurements/results`)
      .send(body());

    expect(response.status).toBe(409);
  });

  it("surfaces an uncollectable plan as a 409 conflict rather than a 500", async () => {
    // A plan the recording service refuses for the state of the world it names
    // — a connection the application does not own, or a window or population the
    // journey revision does not declare — is a caller-visible conflict. An
    // unmapped error would answer 500 and hide a refusal the caller could act
    // on, so the mapping is asserted for each one.
    const uncollectable = [
      new LifecycleMeasurementConnectionOwnershipError("portfolio-scoped"),
      new LifecycleMeasurementJourneyMismatchError("window"),
      new LifecycleMeasurementJourneyMismatchError("population"),
      new LifecycleMeasurementExperimentReferenceError("not-a-reference"),
    ];
    for (const error of uncollectable) {
      const app = measurementApp({
        recordLifecycleMeasurementPlan: vi.fn(async () => {
          throw error;
        }),
      });
      const response = await request(app)
        .post(`/applications/${applicationId}/lifecycle/measurements/plans`)
        .send(planBody());
      expect(response.status).toBe(409);
    }
  });
});

function measurementApp(commands: Partial<Commands>) {
  const app = express();
  app.use(express.json({ limit: "100kb" }));
  app.use((_request, response, next) => {
    response.locals.operator = operator;
    next();
  });
  app.use(
    "/applications/:applicationId/lifecycle",
    createLifecycleMeasurementRouter(commands as Commands),
  );
  const errors: ErrorRequestHandler = (
    error,
    _request,
    response,
    // Express identifies error middleware by its four-argument signature.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _next,
  ) => {
    const known = classifyHttpError(error);
    if (known) {
      response.status(known.status).json(known.body);
      return;
    }
    response.status(500).json({ error: "internal_error" });
  };
  app.use(errors);
  return app;
}
