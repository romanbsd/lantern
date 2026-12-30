import { IdempotencyKeySchema } from "@lantern/contracts";
import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import {
  ApplicationIdSchema,
  CampaignIdSchema,
  EvidenceIdSchema,
  ReleaseArtifactIdSchema,
  ReleaseTrainIdSchema,
  RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
  type ReleaseTrain,
  type ReleaseTrainCommandResult,
  type ReleaseTrainDetail,
  type ReleaseTrainObservationResult,
} from "@lantern/contracts";
import {
  ReleaseTrainConflictError,
  ReleaseTrainNotFoundError,
  ReleaseTrainPolicyError,
} from "@lantern/db";
import { classifyHttpError } from "../src/http-errors.js";
import { createReleaseTrainsRouter } from "../src/routes/release-trains.js";

type Commands = Parameters<typeof createReleaseTrainsRouter>[0];

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const trainId = ReleaseTrainIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);
const evidenceId = EvidenceIdSchema.parse(
  "33333333-3333-4333-8333-333333333333",
);
const externalActionId = "44444444-4444-4444-8444-444444444444";
const observationId = "55555555-5555-4555-8555-555555555555";
const operator = {
  id: "operator-1",
  email: "operator@example.com",
  name: "Operator",
};

function train(overrides: Partial<ReleaseTrain> = {}): ReleaseTrain {
  return {
    id: trainId,
    applicationId,
    state: "draft",
    revision: 1,
    stageIndex: 0,
    intent: {
      applicationId,
      campaignId: CampaignIdSchema.parse(
        "66666666-6666-4666-8666-666666666666",
      ),
      artifactId: ReleaseArtifactIdSchema.parse(
        "77777777-7777-4777-8777-777777777777",
      ),
      artifactRevision: 2,
      artifactSha256: "b".repeat(64),
      platform: "google_play",
      owner: { kind: "agent", id: "aso-release-manager" },
      gate: { evidenceId, decisionSha256: "c".repeat(64), maxAgeSeconds: 3600 },
      externalAction: {
        actionId: externalActionId,
        capability: "release.submit.google_play",
        requestSha256: "d".repeat(64),
      },
      rolloutStages: [
        { stageKey: "internal", track: "internal", rolloutPercentage: 5 },
        { stageKey: "production", track: "production", rolloutPercentage: 100 },
      ],
      guardrails: [
        {
          metricKey: "crash_free_rate",
          comparison: "at_least",
          threshold: 0.995,
        },
      ],
      rollback: {
        requiresApproval: true,
        reconciledProviderStates: ["not_applied"],
      },
      observationMaxAgeSeconds: 600,
    },
    pauseReason: null,
    rollbackReason: null,
    lastObservationAt: null,
    createdBy: "operator-1",
    createdAt: "2026-09-10T00:00:00.000Z",
    updatedAt: "2026-09-10T00:00:00.000Z",
    ...overrides,
  };
}

function detail(): ReleaseTrainDetail {
  return { train: train(), transitions: [], observations: [] };
}

function commandResult(): ReleaseTrainCommandResult {
  return { train: train(), eligibility: null, replayed: false };
}

function observationResult(): ReleaseTrainObservationResult {
  return {
    train: train({ state: "rolling_out" }),
    assessment: {
      usable: true,
      stale: false,
      beforeStage: false,
      attested: true,
      stageKey: "internal",
      stageIndex: 0,
      providerState: "applied",
      breaches: [],
      unconfirmedMetrics: [],
      pauseRequired: false,
      pauseReason: null,
      advancesStage: true,
    },
    issues: [],
    replayed: false,
  };
}

function createBody(overrides: Record<string, unknown> = {}) {
  return {
    requestId: IdempotencyKeySchema.parse("create-release-train-0001"),
    campaignId: "66666666-6666-4666-8666-666666666666",
    artifactId: "77777777-7777-4777-8777-777777777777",
    owner: { kind: "agent", id: "aso-release-manager" },
    gate: { evidenceId, decisionSha256: "c".repeat(64), maxAgeSeconds: 3600 },
    externalActionId,
    rolloutStages: [
      { stageKey: "internal", track: "internal", rolloutPercentage: 5 },
      { stageKey: "production", track: "production", rolloutPercentage: 100 },
    ],
    guardrails: [
      {
        metricKey: "crash_free_rate",
        comparison: "at_least",
        threshold: 0.995,
      },
    ],
    rollback: {
      requiresApproval: true,
      reconciledProviderStates: ["not_applied"],
    },
    observationMaxAgeSeconds: 600,
    ...overrides,
  };
}

function observationBody(overrides: Record<string, unknown> = {}) {
  return {
    requestId: IdempotencyKeySchema.parse("observe-release-train-01"),
    expectedRevision: 3,
    observationId,
    observedAt: "2026-09-10T23:59:00.000Z",
    stageKey: "internal",
    source: { kind: "provider", reference: evidenceId, externalActionId },
    providerState: "applied",
    providerReference: null,
    metrics: [{ metricKey: "crash_free_rate", value: 0.999 }],
    ...overrides,
  };
}

describe("release train routes", () => {
  it("creates a train and returns 201 with the operator identity", async () => {
    const createReleaseTrain = vi.fn(async () => commandResult());
    const app = releaseTrainApp({ createReleaseTrain });

    const response = await request(app)
      .post(`/api/applications/${applicationId}/release-trains`)
      .send(createBody());

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ train: { id: trainId } });
    expect(createReleaseTrain).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({ requestId: "create-release-train-0001" }),
      operator.id,
    );
  });

  it("lists trains for the application", async () => {
    const listReleaseTrains = vi.fn(async () => [train()]);
    const app = releaseTrainApp({ listReleaseTrains });

    const response = await request(app).get(
      `/api/applications/${applicationId}/release-trains`,
    );

    expect(response.status).toBe(200);
    expect(response.body.trains).toHaveLength(1);
    expect(listReleaseTrains).toHaveBeenCalledWith(applicationId);
  });

  it("returns the detail for a known train and 404 otherwise", async () => {
    const getReleaseTrain = vi.fn(async () => detail());
    const found = releaseTrainApp({ getReleaseTrain });

    const response = await request(found).get(
      `/api/applications/${applicationId}/release-trains/${trainId}`,
    );
    expect(response.status).toBe(200);
    expect(response.body.train.state).toBe("draft");
    expect(getReleaseTrain).toHaveBeenCalledWith(applicationId, trainId);

    const missing = releaseTrainApp({
      getReleaseTrain: vi.fn(async () => null),
    });
    const notFound = await request(missing).get(
      `/api/applications/${applicationId}/release-trains/${trainId}`,
    );
    expect(notFound.status).toBe(404);
    expect(notFound.body).toEqual({ error: "ReleaseTrainNotFound" });
  });

  it("accepts a command and returns 201", async () => {
    const commandReleaseTrain = vi.fn(async () => commandResult());
    const app = releaseTrainApp({ commandReleaseTrain });

    const response = await request(app)
      .post(
        `/api/applications/${applicationId}/release-trains/${trainId}/commands`,
      )
      .send({
        requestId: IdempotencyKeySchema.parse("mark-eligible-000001"),
        expectedRevision: 1,
        action: "mark_eligible",
      });

    expect(response.status).toBe(201);
    expect(commandReleaseTrain).toHaveBeenCalledWith(
      applicationId,
      trainId,
      {
        requestId: IdempotencyKeySchema.parse("mark-eligible-000001"),
        expectedRevision: 1,
        action: "mark_eligible",
      },
      operator.id,
    );
  });

  it("accepts a rollback command with the defaulted approval reference", async () => {
    const commandReleaseTrain = vi.fn(async () => commandResult());
    const app = releaseTrainApp({ commandReleaseTrain });

    const response = await request(app)
      .post(
        `/api/applications/${applicationId}/release-trains/${trainId}/commands`,
      )
      .send({
        requestId: IdempotencyKeySchema.parse("start-rollback-000001"),
        expectedRevision: 5,
        action: "start_rollback",
        reason: "Guardrail breach on the canary track",
      });

    expect(response.status).toBe(201);
    expect(commandReleaseTrain).toHaveBeenCalledWith(
      applicationId,
      trainId,
      expect.objectContaining({
        action: "start_rollback",
        externalActionId: null,
      }),
      operator.id,
    );
  });

  it("rejects an illegal action and an unknown field before the service", async () => {
    const commandReleaseTrain = vi.fn();
    const app = releaseTrainApp({ commandReleaseTrain });

    const illegal = await request(app)
      .post(
        `/api/applications/${applicationId}/release-trains/${trainId}/commands`,
      )
      .send({
        requestId: IdempotencyKeySchema.parse("bad-command-0000001"),
        expectedRevision: 1,
        action: "explode",
      });
    expect(illegal.status).toBe(400);

    const extra = await request(app)
      .post(
        `/api/applications/${applicationId}/release-trains/${trainId}/commands`,
      )
      .send({
        requestId: IdempotencyKeySchema.parse("bad-command-0000002"),
        expectedRevision: 1,
        action: "mark_eligible",
        extra: "nope",
      });
    expect(extra.status).toBe(400);

    expect(commandReleaseTrain).not.toHaveBeenCalled();
  });

  it("requires a reason when pausing, resuming, or cancelling", async () => {
    const commandReleaseTrain = vi.fn();
    const app = releaseTrainApp({ commandReleaseTrain });

    for (const action of ["pause", "resume", "cancel", "start_rollback"]) {
      const response = await request(app)
        .post(
          `/api/applications/${applicationId}/release-trains/${trainId}/commands`,
        )
        .send({
          requestId: IdempotencyKeySchema.parse(`no-reason-0000001-${action}`),
          expectedRevision: 1,
          action,
        });
      expect(response.status).toBe(400);
    }
    expect(commandReleaseTrain).not.toHaveBeenCalled();
  });

  it("surfaces policy rejections as 409 with deterministic issue codes", async () => {
    const commandReleaseTrain = vi.fn(async () => {
      throw new ReleaseTrainPolicyError(
        "transition_illegal",
        "Release train cannot complete from draft",
        [
          {
            code: "transition_illegal",
            message: "Release train cannot complete from draft",
          },
        ],
      );
    });
    const app = releaseTrainApp({ commandReleaseTrain });

    const response = await request(app)
      .post(
        `/api/applications/${applicationId}/release-trains/${trainId}/commands`,
      )
      .send({
        requestId: IdempotencyKeySchema.parse("complete-command-001"),
        expectedRevision: 1,
        action: "complete",
      });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      error: "ReleaseTrainPolicyError",
      code: "transition_illegal",
      issues: [expect.objectContaining({ code: "transition_illegal" })],
    });
  });

  it("returns 404 for a train outside the application", async () => {
    const commandReleaseTrain = vi.fn(async () => {
      throw new ReleaseTrainNotFoundError("Release train was not found");
    });
    const app = releaseTrainApp({ commandReleaseTrain });

    const response = await request(app)
      .post(
        `/api/applications/${applicationId}/release-trains/${trainId}/commands`,
      )
      .send({
        requestId: IdempotencyKeySchema.parse("missing-train-000001"),
        expectedRevision: 1,
        action: "mark_eligible",
      });

    expect(response.status).toBe(404);
  });

  it("returns 409 for a stale revision or reused request id", async () => {
    const commandReleaseTrain = vi.fn(async () => {
      throw new ReleaseTrainConflictError(
        "Release train revision changed since it was read",
      );
    });
    const app = releaseTrainApp({ commandReleaseTrain });

    const response = await request(app)
      .post(
        `/api/applications/${applicationId}/release-trains/${trainId}/commands`,
      )
      .send({
        requestId: IdempotencyKeySchema.parse("stale-command-000001"),
        expectedRevision: 1,
        action: "mark_eligible",
      });

    expect(response.status).toBe(409);
  });

  it("records an observation and returns 201", async () => {
    const recordReleaseTrainObservation = vi.fn(async () =>
      observationResult(),
    );
    const app = releaseTrainApp({ recordReleaseTrainObservation });

    const response = await request(app)
      .post(
        `/api/applications/${applicationId}/release-trains/${trainId}/observations`,
      )
      .send(observationBody());

    expect(response.status).toBe(201);
    expect(response.body.assessment).toMatchObject({ advancesStage: true });
    expect(recordReleaseTrainObservation).toHaveBeenCalledWith(
      applicationId,
      trainId,
      expect.objectContaining({ observationId, expectedRevision: 3 }),
      operator.id,
    );
  });

  it("rejects malformed observations before the service", async () => {
    const recordReleaseTrainObservation = vi.fn();
    const app = releaseTrainApp({ recordReleaseTrainObservation });

    const duplicateMetrics = await request(app)
      .post(
        `/api/applications/${applicationId}/release-trains/${trainId}/observations`,
      )
      .send(
        observationBody({
          metrics: [
            { metricKey: "crash_free_rate", value: 0.999 },
            { metricKey: "crash_free_rate", value: 0.5 },
          ],
        }),
      );
    expect(duplicateMetrics.status).toBe(400);

    const badId = await request(app)
      .post(
        `/api/applications/${applicationId}/release-trains/${trainId}/observations`,
      )
      .send(observationBody({ observationId: "not-a-uuid" }));
    expect(badId.status).toBe(400);

    const badApplication = await request(app)
      .post(
        `/api/applications/not-a-uuid/release-trains/${trainId}/observations`,
      )
      .send(observationBody());
    expect(badApplication.status).toBe(400);

    const badTrain = await request(app)
      .post(
        `/api/applications/${applicationId}/release-trains/not-a-uuid/observations`,
      )
      .send(observationBody());
    expect(badTrain.status).toBe(400);

    expect(recordReleaseTrainObservation).not.toHaveBeenCalled();
  });

  it("never echoes request body content on validation failure", async () => {
    const recordReleaseTrainObservation = vi.fn();
    const app = releaseTrainApp({ recordReleaseTrainObservation });

    const response = await request(app)
      .post(
        `/api/applications/${applicationId}/release-trains/${trainId}/observations`,
      )
      .send(
        observationBody({
          providerReference: "https://user:hunter2@provider.example/track",
          extra: "nope",
        }),
      );

    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).not.toContain("hunter2");
  });

  it("returns 409 when an observation conflicts with stored state", async () => {
    const recordReleaseTrainObservation = vi.fn(async () => {
      throw new ReleaseTrainConflictError(
        "Observation ID was already recorded",
      );
    });
    const app = releaseTrainApp({ recordReleaseTrainObservation });

    const response = await request(app)
      .post(
        `/api/applications/${applicationId}/release-trains/${trainId}/observations`,
      )
      .send(observationBody());

    expect(response.status).toBe(409);
  });

  it("passes the observation stage and provenance through unchanged", async () => {
    const recordReleaseTrainObservation = vi.fn(async () =>
      observationResult(),
    );
    const app = releaseTrainApp({ recordReleaseTrainObservation });

    await request(app)
      .post(
        `/api/applications/${applicationId}/release-trains/${trainId}/observations`,
      )
      .send(
        observationBody({
          stageKey: "production",
          providerState: "reconciled",
          source: {
            kind: "external_action",
            reference: "action-1",
            externalActionId,
          },
        }),
      );

    expect(recordReleaseTrainObservation).toHaveBeenCalledWith(
      applicationId,
      trainId,
      expect.objectContaining({
        stageKey: "production",
        providerState: "reconciled",
        source: {
          kind: "external_action",
          reference: "action-1",
          externalActionId,
        },
      }),
      operator.id,
    );
  });

  it("requests a rollback authorization and returns 201", async () => {
    const authorization = {
      trainId,
      campaignId: "66666666-6666-4666-8666-666666666666",
      artifactId: "77777777-7777-4777-8777-777777777777",
      artifactSha256: "b".repeat(64),
      stageKey: "internal",
    };
    const requestReleaseTrainRollbackAuthorization = vi.fn(async () => ({
      actionId: externalActionId,
      approvalId: "88888888-8888-4888-8888-888888888888",
      capability: RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
      requestSha256: "e".repeat(64),
      authorization: {
        ...authorization,
        trainRevision: 1,
        campaignId: CampaignIdSchema.parse(authorization.campaignId),
        artifactId: ReleaseArtifactIdSchema.parse(authorization.artifactId),
      },
      replayed: false,
    }));
    const app = releaseTrainApp({ requestReleaseTrainRollbackAuthorization });

    const response = await request(app)
      .post(
        `/api/applications/${applicationId}/release-trains/${trainId}/rollback-authorization`,
      )
      .send({ requestId: "rollback-authorization-0001" });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      actionId: externalActionId,
      authorization,
    });
    expect(requestReleaseTrainRollbackAuthorization).toHaveBeenCalledWith(
      applicationId,
      trainId,
      { requestId: "rollback-authorization-0001" },
      operator.id,
    );
  });

  it("rejects a rollback-authorization request with no request ID", async () => {
    const requestReleaseTrainRollbackAuthorization = vi.fn();
    const app = releaseTrainApp({ requestReleaseTrainRollbackAuthorization });

    const response = await request(app)
      .post(
        `/api/applications/${applicationId}/release-trains/${trainId}/rollback-authorization`,
      )
      .send({ reason: "because" });

    expect(response.status).toBe(400);
    expect(requestReleaseTrainRollbackAuthorization).not.toHaveBeenCalled();
  });
});

function releaseTrainApp(commands: Partial<Commands>) {
  const app = express();
  app.use(express.json({ limit: "500kb" }));
  app.use((_request, response, next) => {
    response.locals.operator = operator;
    next();
  });
  app.use(
    "/api/applications/:applicationId/release-trains",
    createReleaseTrainsRouter(commands as Commands),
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
