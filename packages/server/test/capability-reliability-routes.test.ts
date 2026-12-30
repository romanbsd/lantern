import { randomUUID } from "node:crypto";
import type { CapabilityReliabilityService } from "@lantern/agent-runtime";
import {
  CapabilityReliabilityNotFoundError,
  CapabilityReliabilityStaleConfigError,
} from "@lantern/db";
import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { classifyHttpError } from "../src/http-errors.js";
import { OperatorCommandService } from "../src/operator-command-service.js";
import { createCapabilityReliabilityRouter } from "../src/routes/capability-reliability.js";
import { testOperatorServices } from "./helpers/command-services.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const base = `/api/applications/${applicationId}/capability-reliability`;
const tuple =
  "capability=support.chatwoot.human_assist&actionType=private_note";

function service() {
  return {
    current: vi.fn(async () => null),
    history: vi.fn(async () => []),
    config: vi.fn(async () => null),
    safety: vi.fn(async () => ({ killControl: null, receipts: [] })),
    createConfig: vi.fn(async () => ({ config: {}, replayed: false })),
    recompute: vi.fn(async () => ({ scorecard: {}, created: true })),
    recordDecision: vi.fn(async () => ({ authorityChange: "none" })),
  };
}

function appFor(target: ReturnType<typeof service>) {
  const app = express();
  app.use(express.json());
  app.use(
    "/api/applications/:applicationId/capability-reliability",
    createCapabilityReliabilityRouter(
      target as unknown as CapabilityReliabilityService,
    ),
  );
  // Express recognizes error middleware by its four-argument arity.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const errors: ErrorRequestHandler = (error, _request, response, _next) => {
    const classified = classifyHttpError(error);
    if (!classified) throw error;
    response.status(classified.status).json(classified.body);
  };
  app.use(errors);
  return app;
}

describe("capability reliability routes", () => {
  it("reads current, history, config, and safety for one application tuple", async () => {
    const target = service();
    const app = appFor(target);
    for (const path of ["current", "config", "safety"]) {
      const response = await request(app).get(`${base}/${path}?${tuple}`);
      expect(response.status).toBe(200);
    }
    const history = await request(app).get(`${base}/history?${tuple}&limit=5`);
    expect(history.body).toEqual({ scorecards: [] });
    const args = [
      applicationId,
      "support.chatwoot.human_assist",
      "private_note",
    ];
    expect(target.current).toHaveBeenCalledWith(...args);
    expect(target.config).toHaveBeenCalledWith(...args);
    expect(target.safety).toHaveBeenCalledWith(...args);
    expect(target.history).toHaveBeenCalledWith(...args, 5);
  });

  it("refuses malformed scope and unknown query keys before the service", async () => {
    const target = service();
    const app = appFor(target);
    for (const path of [
      `/api/applications/not-a-uuid/capability-reliability/current?${tuple}`,
      `${base}/current?capability=support.chatwoot.human_assist`,
      `${base}/current?${tuple}&applicationId=${randomUUID()}`,
      `${base}/history?${tuple}&limit=0`,
    ])
      expect((await request(app).get(path)).status).toBe(400);
    expect(target.current).not.toHaveBeenCalled();
    expect(target.history).not.toHaveBeenCalled();
  });

  it("maps a missing application to 404", async () => {
    const target = service();
    target.current.mockRejectedValueOnce(
      new CapabilityReliabilityNotFoundError("Application was not found"),
    );
    const response = await request(appFor(target)).get(
      `${base}/current?${tuple}`,
    );
    expect(response.status).toBe(404);
  });

  it("returns the current active config id with a stale-config conflict", () => {
    const currentActiveConfigId = randomUUID();
    expect(
      classifyHttpError(
        new CapabilityReliabilityStaleConfigError(currentActiveConfigId),
      ),
    ).toMatchObject({
      status: 409,
      body: {
        error: "CapabilityReliabilityStaleConfigError",
        currentActiveConfigId,
      },
    });
  });

  it("exposes no route that accepts observations or writes", async () => {
    const target = service();
    const app = appFor(target);
    for (const path of [
      "current",
      "history",
      "observations",
      "decisions",
      "configs",
    ])
      expect(
        (await request(app).post(`${base}/${path}`).send({ success: true }))
          .status,
      ).toBe(404);
    expect(target.createConfig).not.toHaveBeenCalled();
    expect(target.recordDecision).not.toHaveBeenCalled();
  });
});

describe("capability reliability operator commands", () => {
  it("dispatches each command as the authenticated human", async () => {
    const target = service();
    const operator = new OperatorCommandService({
      ...testOperatorServices(),
      capabilityReliability: target as never,
    });
    const actor = { kind: "human", id: "payload-user:1" };
    const config = {
      capability: "support.chatwoot.human_assist",
      actionType: "private_note",
      windowDays: 30,
      minCompletedActions: 5,
      maxFailureRateBps: 500,
      maxUnresolvedReconciliationRateBps: 0,
      maxSeriousIncidents: 0,
      minEvidenceCoverageBps: 10000,
      reviewer: null,
      outcomeConfidence: null,
      cost: null,
    };
    const create = {
      requestId: randomUUID(),
      expectedActiveConfigId: null,
      config,
      reason: "Initial thresholds",
    };
    const recompute = {
      capability: config.capability,
      actionType: config.actionType,
      cutoff: "2026-06-01T00:00:00.000Z",
    };
    const decision = {
      requestId: randomUUID(),
      scorecardId: randomUUID(),
      decision: "accept",
      applyKill: true,
      reason: "Incident open",
    };
    await operator.execute(
      {
        type: "capability_reliability.config.create",
        applicationId,
        input: create,
      } as never,
      "payload-user:1",
    );
    await operator.execute(
      {
        type: "capability_reliability.recompute",
        applicationId,
        input: recompute,
      } as never,
      "payload-user:1",
    );
    await operator.execute(
      {
        type: "capability_reliability.decision.record",
        applicationId,
        input: decision,
      } as never,
      "payload-user:1",
    );
    expect(target.createConfig).toHaveBeenCalledWith(
      applicationId,
      create,
      actor,
    );
    expect(target.recompute).toHaveBeenCalledWith(
      applicationId,
      recompute,
      actor,
    );
    expect(target.recordDecision).toHaveBeenCalledWith(
      applicationId,
      decision,
      actor,
    );
  });

  it("refuses caller-supplied observations and actors in command input", async () => {
    const target = service();
    const operator = new OperatorCommandService({
      ...testOperatorServices(),
      capabilityReliability: target as never,
    });
    await expect(
      operator.execute(
        {
          type: "capability_reliability.recompute",
          applicationId,
          input: {
            capability: "support.chatwoot.human_assist",
            actionType: "private_note",
            cutoff: "2026-06-01T00:00:00.000Z",
            observations: [{ succeeded: true }],
          },
        } as never,
        "payload-user:1",
      ),
    ).rejects.toThrow();
    await expect(
      operator.execute(
        {
          type: "capability_reliability.decision.record",
          applicationId,
          input: {
            requestId: randomUUID(),
            scorecardId: randomUUID(),
            decision: "accept",
            applyKill: false,
            reason: "x",
            actor: { kind: "service", id: "spoof" },
          },
        } as never,
        "payload-user:1",
      ),
    ).rejects.toThrow();
    expect(target.recompute).not.toHaveBeenCalled();
    expect(target.recordDecision).not.toHaveBeenCalled();
  });

  it("fails closed when the reliability service is not wired", async () => {
    const operator = new OperatorCommandService(testOperatorServices());
    await expect(
      operator.execute(
        {
          type: "capability_reliability.recompute",
          applicationId,
          input: {
            capability: "support.chatwoot.human_assist",
            actionType: "private_note",
            cutoff: "2026-06-01T00:00:00.000Z",
          },
        } as never,
        "payload-user:1",
      ),
    ).rejects.toThrow();
  });
});
