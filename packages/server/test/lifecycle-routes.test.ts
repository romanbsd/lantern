import { sqlFixtureDatabase } from "../../../test-support/sql-fixture-database.js";
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import { InvalidExperimentTransitionError } from "@lantern/core";
import {
  OpportunityIdSchema,
  AssetIdSchema,
  EvidenceIdSchema,
  ExperimentIdSchema,
  HypothesisIdSchema,
  ObservationIdSchema,
  ApplicationIdSchema,
  type Hypothesis,
  type Observation,
  type Opportunity,
  type Experiment,
} from "@lantern/contracts";
import {
  LifecycleReferenceError,
  type DatabaseClient,
  type LifecycleStore,
} from "@lantern/db";
import type { AuditStore } from "@lantern/observability";
import { createApp } from "../src/app.js";

const trustedOrigin = "https://trusted.example";
const applicationId = ApplicationIdSchema.parse(
  "a1111111-1111-4111-8111-111111111111",
);
const operator = {
  session: { id: "session-1", userId: "operator-1" },
  user: {
    id: "operator-1",
    email: "operator@example.com",
    name: "Operator",
  },
};

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function database(): DatabaseClient {
  const sql = (async () => []) as unknown as DatabaseClient["sql"];
  sql.begin = (async <T>(
    callback: (tx: DatabaseClient["sql"]) => Promise<T>,
  ) => {
    return callback(sql);
  }) as unknown as typeof sql.begin;
  return sqlFixtureDatabase(sql);
}

function app({
  lifecycle,
  audit,
}: {
  lifecycle: Partial<LifecycleStore>;
  audit?: AuditStore;
}) {
  return createApp({
    database: database(),
    lifecycleStore: lifecycle as LifecycleStore,
    ...(audit ? { audit } : {}),
    sessionResolver: async () => operator,
    trustedOrigins: [trustedOrigin],
  });
}

describe("lifecycle routes", () => {
  it("returns a snapshot for the requested application", async () => {
    const snapshot = {
      observations: [
        {
          id: ObservationIdSchema.parse("11111111-1111-4111-8111-111111111111"),
          applicationId,
          observedAt: "2026-09-01T09:00:00.000Z",
          sourceType: "operator",
          statement: "Baseline observed.",
          evidenceIds: [
            EvidenceIdSchema.parse("11111111-1111-4111-8111-111111111111"),
          ],
          confidence: 0.9,
        } satisfies Observation,
      ],
      opportunities: [],
      hypotheses: [],
      experiments: [],
    };
    const snapshotLifecycle = {
      ...snapshot,
      observations: snapshot.observations.map((observation) => ({
        ...observation,
      })),
    };
    const readSnapshot = vi.fn().mockResolvedValue(snapshotLifecycle);
    const lifecycle = {
      snapshot: readSnapshot,
      createObservation: vi.fn(),
      createOpportunity: vi.fn(),
      createHypothesis: vi.fn(),
      createExperiment: vi.fn(),
      materializeAgentCandidates: vi.fn(),
      transitionExperiment: vi.fn(),
    } as LifecycleStore;
    const response = await request(app({ lifecycle })).get(
      `/api/applications/${applicationId}/lifecycle`,
    );

    expect(response.status).toBe(200);
    expect(response.body).toEqual(snapshot);
    expect(readSnapshot).toHaveBeenCalledWith(applicationId);
  });

  it("injects application id and generated ids across lifecycle creation endpoints", async () => {
    const createObservation = vi
      .fn<LifecycleStore["createObservation"]>()
      .mockImplementation(async (value) => ({
        ...value,
        id: ObservationIdSchema.parse("11111111-1111-4111-8111-111111111111"),
      }));
    const createOpportunity = vi
      .fn<LifecycleStore["createOpportunity"]>()
      .mockImplementation(async (value) => ({
        ...value,
        id: OpportunityIdSchema.parse("11111111-1111-4111-8111-111111111111"),
      }));
    const createHypothesis = vi
      .fn<LifecycleStore["createHypothesis"]>()
      .mockImplementation(async (value) => ({
        ...value,
        id: HypothesisIdSchema.parse("11111111-1111-4111-8111-111111111111"),
      }));
    const createExperiment = vi
      .fn<LifecycleStore["createExperiment"]>()
      .mockImplementation(async (value) => ({
        ...value,
        status: "draft" as const,
        autonomyLevel: "L1",
        result: null,
        confidence: null,
        decision: "pending",
        learning: null,
        createdAt: "2026-09-01T10:00:00.000Z",
        updatedAt: "2026-09-01T10:00:00.000Z",
      }));

    const lifecycle = {
      snapshot: vi.fn(),
      createObservation,
      createOpportunity,
      createHypothesis,
      createExperiment,
      materializeAgentCandidates: vi.fn(),
      transitionExperiment: vi.fn(),
    } as LifecycleStore;
    const server = app({ lifecycle });
    const observationPayload = {
      observedAt: "2026-09-01T00:00:00.000Z",
      sourceType: "operator",
      statement: "Organic conversions fell 5%.",
      evidenceIds: [
        EvidenceIdSchema.parse("11111111-1111-4111-8111-111111111112"),
      ],
      confidence: 0.74,
      expiresAt: "2026-10-01T00:00:00.000Z",
    } satisfies Partial<Observation>;

    const observation = await request(server)
      .post(`/api/applications/${applicationId}/lifecycle/observations`)
      .set("Origin", trustedOrigin)
      .send(observationPayload);

    const storedObservation = createObservation.mock.calls[0]![0];
    expect(observation.status).toBe(201);
    expect(storedObservation).toMatchObject({
      applicationId,
      id: expect.stringMatching(uuidPattern),
      ...observationPayload,
    } satisfies Partial<Observation>);

    const opportunityPayload = {
      observedAt: "2026-09-01T01:00:00.000Z",
      observationIds: [observation.body.id],
      audience: "new users",
      topic: "Onboarding friction",
      whyNow: "Signup drop is visible across campaigns.",
      productConnection: "Checkout flow",
      suggestedHypothesis: "Improve first-purchase nudge timing.",
      estimatedHalfLifeDays: 35,
      confidence: 0.73,
      risk: "low",
    } satisfies Partial<Opportunity>;

    const opportunity = await request(server)
      .post(`/api/applications/${applicationId}/lifecycle/opportunities`)
      .set("Origin", trustedOrigin)
      .send(opportunityPayload);

    const storedOpportunity = createOpportunity.mock.calls[0]![0];
    expect(opportunity.status).toBe(201);
    expect(storedOpportunity).toMatchObject({
      applicationId,
      id: expect.stringMatching(uuidPattern),
      ...opportunityPayload,
    } satisfies Partial<Opportunity>);

    const hypothesisPayload = {
      opportunityIds: [opportunity.body.id],
      statement: "Shorten onboarding to reduce friction.",
      falsificationCondition: "If no measurable lift appears, reject.",
      audience: "new users",
      confidence: 0.77,
    } satisfies Partial<Hypothesis>;

    const hypothesis = await request(server)
      .post(`/api/applications/${applicationId}/lifecycle/hypotheses`)
      .set("Origin", trustedOrigin)
      .send(hypothesisPayload);

    const storedHypothesis = createHypothesis.mock.calls[0]![0];
    expect(hypothesis.status).toBe(201);
    expect(storedHypothesis).toMatchObject({
      applicationId,
      id: expect.stringMatching(uuidPattern),
      ...hypothesisPayload,
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    } satisfies Partial<Hypothesis>);

    const experimentPayload = {
      hypothesisId: hypothesis.body.id,
      title: "Rebalance first-purchase messaging",
      audience: "new users",
      channel: "email" as const,
      message: "Try step 2 with 30% discount.",
      mechanism: "Shortened onboarding prompt.",
      assetIds: [AssetIdSchema.parse("a2222222-2222-4222-8222-222222222222")],
      primaryMetric: "conversion_rate",
      guardrails: ["support_ticket_volume"],
      baseline: null,
      target: 0.08,
      minimumSample: 600,
      timeboxDays: 21,
      budgetLimitMicros: "1000000",
    };
    const createdExperiment = {
      ...experimentPayload,
      id: ExperimentIdSchema.parse("a2222222-2222-4222-8222-222222222221"),
      applicationId,
      status: "draft" as const,
      autonomyLevel: "L1" as const,
      result: null,
      confidence: null,
      decision: "pending" as const,
      learning: null,
      createdAt: "2026-09-01T10:00:00.000Z",
      updatedAt: "2026-09-01T10:00:00.000Z",
    } satisfies Experiment;
    createExperiment.mockReset().mockResolvedValue(createdExperiment);

    const experiment = await request(server)
      .post(`/api/applications/${applicationId}/lifecycle/experiments`)
      .set("Origin", trustedOrigin)
      .send(experimentPayload);

    const [storedExperiment, storedActor] = createExperiment.mock.calls[0]!;
    expect(experiment.status).toBe(201);
    expect(experiment.body).toEqual(createdExperiment);
    expect(storedExperiment).toMatchObject({
      applicationId,
      id: expect.stringMatching(uuidPattern),
      ...experimentPayload,
      status: "draft" as const,
      autonomyLevel: "L1",
      result: null,
      confidence: null,
      decision: "pending",
      learning: null,
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      updatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    } satisfies Partial<Experiment>);
    expect(storedActor).toEqual({
      type: "operator",
      id: operator.user.id,
      requestId: expect.stringMatching(uuidPattern),
    });
  });

  it("keeps deterministic opportunity derivation metadata server-owned", async () => {
    const createOpportunity = vi.fn<LifecycleStore["createOpportunity"]>();
    const lifecycle = {
      snapshot: vi.fn(),
      createObservation: vi.fn(),
      createOpportunity,
      createHypothesis: vi.fn(),
      createExperiment: vi.fn(),
      materializeAgentCandidates: vi.fn(),
      transitionExperiment: vi.fn(),
    } as LifecycleStore;
    const response = await request(app({ lifecycle }))
      .post(`/api/applications/${applicationId}/lifecycle/opportunities`)
      .set("Origin", trustedOrigin)
      .send({
        observedAt: "2026-09-01T01:00:00.000Z",
        observationIds: ["11111111-1111-4111-8111-111111111111"],
        audience: "new users",
        topic: "Onboarding friction",
        whyNow: "Signup drop is visible across campaigns.",
        productConnection: "Checkout flow",
        suggestedHypothesis: "Improve first-purchase nudge timing.",
        estimatedHalfLifeDays: 35,
        confidence: 0.73,
        risk: "low",
        derivation: {
          method: "deterministic" as const,
          ruleId: "operator.supplied",
          ruleVersion: "1.0.0",
          deduplicationKey: "operator-controlled",
          cooldownUntil: "2026-09-29T01:00:00.000Z",
        },
      });

    expect(response.status).toBe(400);
    expect(createOpportunity).not.toHaveBeenCalled();
  });

  it("passes operator attribution and requestId through experiment transitions", async () => {
    const requestId = "11111111-1111-4111-8111-111111111131";
    const transitionExperiment = vi
      .fn<LifecycleStore["transitionExperiment"]>()
      .mockResolvedValue({
        id: ExperimentIdSchema.parse("11111111-1111-4111-8111-111111111111"),
        applicationId,
        hypothesisId: HypothesisIdSchema.parse(
          "11111111-1111-4111-8111-111111111111",
        ),
        title: "Rebalance first-purchase messaging",
        status: "running" as const,
        audience: "new users",
        channel: "email" as const,
        message: "Try step 2 with 30% discount.",
        mechanism: "Shortened onboarding prompt.",
        assetIds: [AssetIdSchema.parse("a2222222-2222-4222-8222-222222222222")],
        primaryMetric: "conversion_rate",
        guardrails: ["support_ticket_volume"],
        baseline: null,
        target: 0.08,
        minimumSample: 600,
        timeboxDays: 21,
        budgetLimitMicros: "1000000",
        autonomyLevel: "L1",
        result: null,
        confidence: null,
        decision: "pending",
        learning: null,
        createdAt: "2026-09-01T10:00:00.000Z",
        updatedAt: "2026-09-03T11:00:00.000Z",
      } satisfies Experiment);
    const lifecycle = {
      snapshot: vi.fn(),
      createObservation: vi.fn(),
      createOpportunity: vi.fn(),
      createHypothesis: vi.fn(),
      createExperiment: vi.fn(),
      materializeAgentCandidates: vi.fn(),
      transitionExperiment,
    } as LifecycleStore;
    const response = await request(app({ lifecycle }))
      .post(
        `/api/applications/${applicationId}/lifecycle/experiments/11111111-1111-4111-8111-111111111112/transitions`,
      )
      .set("Origin", trustedOrigin)
      .send({ requestId, toStatus: "running" });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: "11111111-1111-4111-8111-111111111111",
      applicationId,
      hypothesisId: "11111111-1111-4111-8111-111111111111",
      title: "Rebalance first-purchase messaging",
      status: "running" as const,
      audience: "new users",
      channel: "email" as const,
      message: "Try step 2 with 30% discount.",
      mechanism: "Shortened onboarding prompt.",
      assetIds: [AssetIdSchema.parse("a2222222-2222-4222-8222-222222222222")],
      primaryMetric: "conversion_rate",
      guardrails: ["support_ticket_volume"],
      baseline: null,
      target: 0.08,
      minimumSample: 600,
      timeboxDays: 21,
      budgetLimitMicros: "1000000",
      autonomyLevel: "L1",
      result: null,
      confidence: null,
      decision: "pending",
      learning: null,
      createdAt: "2026-09-01T10:00:00.000Z",
      updatedAt: "2026-09-03T11:00:00.000Z",
    });
    expect(transitionExperiment).toHaveBeenCalledWith(
      applicationId,
      "11111111-1111-4111-8111-111111111112",
      { toStatus: "running" },
      {
        type: "operator",
        id: operator.user.id,
        requestId,
      },
    );
  });

  it("returns exact measured outcome for terminal transitions and preserves requestId", async () => {
    const requestId = "11111111-1111-4111-8111-111111111191";
    const transitionExperiment = vi
      .fn<LifecycleStore["transitionExperiment"]>()
      .mockResolvedValue({
        id: ExperimentIdSchema.parse("11111111-1111-4111-8111-111111111171"),
        applicationId,
        hypothesisId: HypothesisIdSchema.parse(
          "11111111-1111-4111-8111-111111111172",
        ),
        title: "Retargeting pilot",
        status: "won" as const,
        audience: "inactive users",
        channel: "push" as const,
        message: "Come back with a 10% credit.",
        mechanism: "Retargeting message frequency.",
        assetIds: [AssetIdSchema.parse("a3333333-3333-4333-8333-333333333333")],
        primaryMetric: "reactivation_rate",
        guardrails: ["opt_out_rate"],
        baseline: 0.1,
        target: 0.22,
        minimumSample: 1500,
        timeboxDays: 14,
        budgetLimitMicros: "250000",
        autonomyLevel: "L1",
        result: 0.18,
        confidence: 0.94,
        decision: "scale",
        learning: "Pilot indicated strong lift.",
        createdAt: "2026-09-01T10:00:00.000Z",
        updatedAt: "2026-09-04T12:00:00.000Z",
      } satisfies Experiment);
    const lifecycle = {
      snapshot: vi.fn(),
      createObservation: vi.fn(),
      createOpportunity: vi.fn(),
      createHypothesis: vi.fn(),
      createExperiment: vi.fn(),
      materializeAgentCandidates: vi.fn(),
      transitionExperiment,
    } as LifecycleStore;
    const record = vi.fn<AuditStore["record"]>(async () => undefined);
    const audit: AuditStore = {
      record,
      search: async () => ({ events: [], nextCursor: null }),
      purgeOlderThan: async () => 0,
    };

    const response = await request(app({ lifecycle, audit }))
      .post(
        `/api/applications/${applicationId}/lifecycle/experiments/11111111-1111-4111-8111-111111111172/transitions`,
      )
      .set("Origin", trustedOrigin)
      .send({
        requestId,
        toStatus: "won",
        result: 0.18,
        confidence: 0.94,
        decision: "scale",
        learning: "Pilot indicated strong lift.",
        evidenceIds: ["11111111-1111-4111-8111-111111111173"],
      });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: "11111111-1111-4111-8111-111111111171",
      applicationId,
      hypothesisId: "11111111-1111-4111-8111-111111111172",
      title: "Retargeting pilot",
      status: "won" as const,
      audience: "inactive users",
      channel: "push" as const,
      message: "Come back with a 10% credit.",
      mechanism: "Retargeting message frequency.",
      assetIds: [AssetIdSchema.parse("a3333333-3333-4333-8333-333333333333")],
      primaryMetric: "reactivation_rate",
      guardrails: ["opt_out_rate"],
      baseline: 0.1,
      target: 0.22,
      minimumSample: 1500,
      timeboxDays: 14,
      budgetLimitMicros: "250000",
      autonomyLevel: "L1",
      result: 0.18,
      confidence: 0.94,
      decision: "scale",
      learning: "Pilot indicated strong lift.",
      createdAt: "2026-09-01T10:00:00.000Z",
      updatedAt: "2026-09-04T12:00:00.000Z",
    });
    expect(transitionExperiment).toHaveBeenCalledWith(
      applicationId,
      "11111111-1111-4111-8111-111111111172",
      {
        toStatus: "won",
        result: 0.18,
        confidence: 0.94,
        decision: "scale",
        learning: "Pilot indicated strong lift.",
        evidenceIds: ["11111111-1111-4111-8111-111111111173"],
      },
      { type: "operator", id: operator.user.id, requestId },
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "experiment.transitioned",
        applicationId,
        actor: { kind: "human" as const, id: operator.user.id },
        metadata: {
          aggregateId: "11111111-1111-4111-8111-111111111171",
          status: "won" as const,
          requestId,
        },
      }),
    );
  });

  it("rejects malformed terminal outcomes and does not invoke the store", async () => {
    const transitionExperiment = vi
      .fn<LifecycleStore["transitionExperiment"]>()
      .mockResolvedValue({
        id: "11111111-1111-4111-8111-111111111191",
        applicationId,
        hypothesisId: "11111111-1111-4111-8111-111111111192",
        title: "Retargeting pilot",
        status: "won" as const,
        audience: "inactive users",
        channel: "push" as const,
        message: "Come back with a 10% credit.",
        mechanism: "Retargeting message frequency.",
        assetIds: [AssetIdSchema.parse("a3333333-3333-4333-8333-333333333333")],
        primaryMetric: "reactivation_rate",
        guardrails: ["opt_out_rate"],
        baseline: 0.1,
        target: 0.22,
        minimumSample: 1500,
        timeboxDays: 14,
        budgetLimitMicros: "250000",
        autonomyLevel: "L1",
        result: 0.18,
        confidence: 0.94,
        decision: "scale",
        learning: "Pilot indicated strong lift.",
        createdAt: "2026-09-01T10:00:00.000Z",
        updatedAt: "2026-09-04T12:00:00.000Z",
      } as Experiment);
    const lifecycle = {
      snapshot: vi.fn(),
      createObservation: vi.fn(),
      createOpportunity: vi.fn(),
      createHypothesis: vi.fn(),
      createExperiment: vi.fn(),
      materializeAgentCandidates: vi.fn(),
      transitionExperiment,
    } as LifecycleStore;

    const response = await request(app({ lifecycle }))
      .post(
        `/api/applications/${applicationId}/lifecycle/experiments/e1111111-1111-4111-8111-111111111191/transitions`,
      )
      .set("Origin", trustedOrigin)
      .send({
        requestId: "11111111-1111-4111-8111-111111111111",
        toStatus: "won",
      });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      error: "invalid_request",
      issues: expect.any(Array),
    });
    expect(transitionExperiment).not.toHaveBeenCalled();
  });

  it.each<[string, Error]>([
    [
      "LifecycleReferenceError",
      new LifecycleReferenceError(
        "Missing hypothesis references in application.",
      ),
    ],
    [
      "InvalidExperimentTransitionError",
      new InvalidExperimentTransitionError("running", "draft"),
    ],
  ])(
    "maps %s to a stable conflict status",
    async (_name, transitionFailure) => {
      const transitionExperiment = vi
        .fn<LifecycleStore["transitionExperiment"]>()
        .mockRejectedValue(transitionFailure);
      const lifecycle = {
        snapshot: vi.fn(),
        createObservation: vi.fn(),
        createOpportunity: vi.fn(),
        createHypothesis: vi.fn(),
        createExperiment: vi.fn(),
        materializeAgentCandidates: vi.fn(),
        transitionExperiment,
      } as LifecycleStore;
      const response = await request(app({ lifecycle }))
        .post(
          `/api/applications/${applicationId}/lifecycle/experiments/11111111-1111-4111-8111-111111111111/transitions`,
        )
        .set("Origin", trustedOrigin)
        .send({
          requestId: "a2222222-2222-4222-8222-222222222211",
          toStatus: "running",
        });

      expect(response.status).toBe(409);
      expect(response.body).toEqual({
        error: transitionFailure.name,
        message: transitionFailure.message,
      });
    },
  );
});
