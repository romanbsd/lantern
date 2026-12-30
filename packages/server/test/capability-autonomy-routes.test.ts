import { randomUUID } from "node:crypto";
import type { LanternLogger } from "@lantern/observability";
import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import {
  CapabilityAutonomyAuthorityError,
  CapabilityAutonomyNotFoundError,
  CapabilityAutonomyRequestConflictError,
  CapabilityAutonomyStaleRevisionError,
  CapabilityAutonomyStaleKillControlError,
  CapabilityAutonomyTransitionError,
} from "@lantern/db";
import type { CapabilityAutonomyService } from "../src/capability-autonomy-service.js";
import { classifyHttpError } from "../src/http-errors.js";
import { createCapabilityAutonomyRouter } from "../src/routes/capability-autonomy.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const revisionId = "22222222-2222-4222-8222-222222222222";
const base = `/api/applications/${applicationId}/capability-autonomy`;
const operatorActor = { kind: "human", id: "operator-1" };
const warn = vi.fn();
const logger = { warn } as unknown as LanternLogger;

function service() {
  return {
    createDraft: vi.fn(async () => ({
      revision: { id: revisionId },
      replayed: false,
    })),
    activate: vi.fn(async () => ({
      revision: { id: revisionId, status: "active" },
      replayed: false,
    })),
    retire: vi.fn(async () => ({
      revision: { id: revisionId },
      replayed: false,
    })),
    setKill: vi.fn(async () => ({
      control: { killed: true },
      replayed: false,
    })),
    preview: vi.fn(async () => ({
      disposition: "deny",
      reasons: ["policy_missing"],
    })),
    current: vi.fn(async () => ({ activeRevision: null, killControl: null })),
    history: vi.fn(async () => []),
    getRevision: vi.fn(async () => ({ id: revisionId })),
  };
}

function appFor(target: ReturnType<typeof service>) {
  const app = express();
  app.use(express.json());
  app.use((_request, response, next) => {
    response.locals.operator = {
      id: "operator-1",
      email: "operator@example.com",
      name: "Operator",
    };
    next();
  });
  app.use(
    "/api/applications/:applicationId/capability-autonomy",
    createCapabilityAutonomyRouter(
      target as unknown as CapabilityAutonomyService,
      logger,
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

const policy = {
  capability: "social.publish",
  actionType: "mastodon_post",
  autonomyLevel: "propose",
  maxRiskClass: 0,
  reversibleOnly: false,
  permittedAudienceClasses: ["internal"],
  maxAudienceSize: null,
  timeWindows: null,
  maxSpendPerActionMicros: "0",
  rollingSpendCeiling: null,
  evidence: { minimumCount: 0, maxAgeSeconds: 3600 },
  effectiveFrom: "2026-01-01T00:00:00.000Z",
  expiresAt: "2027-01-01T00:00:00.000Z",
};

describe("capability autonomy routes", () => {
  it("creates drafts as the authenticated human and reports replays", async () => {
    const target = service();
    const body = { requestId: randomUUID(), policy, reason: "start small" };
    const created = await request(appFor(target))
      .post(`${base}/revisions`)
      .send(body);
    expect(created.status).toBe(201);
    expect(target.createDraft).toHaveBeenCalledWith(
      applicationId,
      body,
      operatorActor,
    );

    target.createDraft.mockResolvedValueOnce({
      revision: { id: revisionId },
      replayed: true,
    });
    const replayed = await request(appFor(target))
      .post(`${base}/revisions`)
      .send(body);
    expect(replayed.status).toBe(200);
  });

  it("never lets a request body choose its actor", async () => {
    const target = service();
    const response = await request(appFor(target))
      .post(`${base}/revisions/${revisionId}/activate`)
      .send({
        requestId: randomUUID(),
        expectedActiveRevisionId: null,
        reason: "review",
        actor: { kind: "service", id: "impostor" },
      });
    expect(response.status).toBe(400);
    expect(target.activate).not.toHaveBeenCalled();
  });

  it("rejects wildcard scopes before reaching the service", async () => {
    const target = service();
    const draft = await request(appFor(target))
      .post(`${base}/revisions`)
      .send({
        requestId: randomUUID(),
        policy: { ...policy, capability: "social.*" },
        reason: "broad",
      });
    const kill = await request(appFor(target))
      .put(`${base}/capabilities/*/kill`)
      .send({ requestId: randomUUID(), killed: true, reason: "all" });
    expect(draft.status).toBe(400);
    expect(kill.status).toBe(400);
    expect(target.createDraft).not.toHaveBeenCalled();
    expect(target.setKill).not.toHaveBeenCalled();
  });

  it("delegates retire, kill, reads and preview", async () => {
    const target = service();
    const app = appFor(target);
    const retire = { requestId: randomUUID(), reason: "incident" };
    expect(
      (
        await request(app)
          .post(`${base}/revisions/${revisionId}/retire`)
          .send(retire)
      ).status,
    ).toBe(200);
    expect(target.retire).toHaveBeenCalledWith(
      applicationId,
      revisionId,
      retire,
      operatorActor,
    );

    const kill = {
      requestId: randomUUID(),
      killed: true,
      reason: "complaints",
    };
    expect(
      (
        await request(app)
          .put(`${base}/capabilities/social.publish/kill`)
          .send(kill)
      ).body,
    ).toEqual({ control: { killed: true }, replayed: false });
    expect(target.setKill).toHaveBeenCalledWith(
      applicationId,
      "social.publish",
      kill,
      operatorActor,
    );

    const query = { capability: "social.publish", actionType: "mastodon_post" };
    await request(app).get(`${base}/current`).query(query).expect(200);
    expect(target.current).toHaveBeenCalledWith(
      applicationId,
      "social.publish",
      "mastodon_post",
    );
    await request(app).get(`${base}/revisions`).query(query).expect(200);
    expect(target.history).toHaveBeenCalledWith(
      applicationId,
      "social.publish",
      "mastodon_post",
      50,
    );
    expect(
      (await request(app).get(`${base}/revisions/${revisionId}`)).body,
    ).toEqual({ revision: { id: revisionId } });

    const preview = await request(app).post(`${base}/preview`).send({
      capability: "social.publish",
      actionType: "mastodon_post",
      impactClass: "external_mutation",
      riskClass: 1,
      reversible: true,
      proposedSpendMicros: "0",
      audienceClass: "existing_users",
      evidence: [],
    });
    expect(preview.body).toEqual({
      evaluation: { disposition: "deny", reasons: ["policy_missing"] },
    });
  });

  it.each([
    [
      new CapabilityAutonomyNotFoundError("gone"),
      404,
      { error: "CapabilityAutonomyNotFound" },
    ],
    [
      new CapabilityAutonomyRequestConflictError("reused"),
      409,
      { error: "IdempotencyConflict" },
    ],
    [
      new CapabilityAutonomyStaleRevisionError(revisionId),
      409,
      { error: "StaleActiveRevision", currentActiveRevisionId: revisionId },
    ],
    [
      new CapabilityAutonomyTransitionError("revision_expired"),
      422,
      { error: "TransitionRefused", reason: "revision_expired" },
    ],
    [
      new CapabilityAutonomyStaleKillControlError(revisionId),
      409,
      { error: "StaleKillControl", currentKillRequestId: revisionId },
    ],
    [
      new CapabilityAutonomyAuthorityError(["autonomyLevel"]),
      403,
      { error: "AuthorityIncreaseForbidden", increases: ["autonomyLevel"] },
    ],
  ])("maps %s to its HTTP response", async (error, status, body) => {
    const target = service();
    target.activate.mockRejectedValueOnce(error);
    const response = await request(appFor(target))
      .post(`${base}/revisions/${revisionId}/activate`)
      .send({
        requestId: randomUUID(),
        expectedActiveRevisionId: null,
        reason: "review",
      });
    expect(response.status).toBe(status);
    expect(response.body).toEqual(body);
    expect(warn).toHaveBeenLastCalledWith(
      expect.objectContaining({
        eventType: "capability_autonomy.request_rejected",
        applicationId,
        operatorId: "operator-1",
        status,
        err: error,
      }),
      "Capability autonomy request rejected",
    );
  });

  it("does not swallow unexpected failures", async () => {
    warn.mockClear();
    const target = service();
    target.preview.mockRejectedValueOnce(new Error("database down"));
    const response = await request(appFor(target))
      .post(`${base}/preview`)
      .send({
        capability: "social.publish",
        actionType: "mastodon_post",
        impactClass: "read_only",
        riskClass: 0,
        reversible: true,
        proposedSpendMicros: "0",
        audienceClass: "none",
        evidence: [],
      });
    expect(response.status).toBe(500);
    expect(warn).not.toHaveBeenCalled();
  });
});
