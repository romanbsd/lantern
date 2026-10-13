import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { EveRunBinding } from "@lantern/contracts";
import type { BilledToolCallService } from "@lantern/agent-runtime";
import { createBilledToolsRouter } from "../src/routes/billed-tools.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const runId = "22222222-2222-4222-8222-222222222222";
const connectionId = "33333333-3333-4333-8333-333333333333";
const toolId = "unifapi.public_data";

describe("billed tool internal routes", () => {
  it("requires an active Eve session with the exact tool grant", async () => {
    const missing = facade({ binding: null });
    expect(
      (
        await request(missing.app)
          .post("/internal/billed-tools/authorize")
          .send(authorizeBody())
      ).status,
    ).toBe(401);

    const ungranted = facade({ binding: binding({ toolGrants: [] }) });
    const denied = await request(ungranted.app)
      .post("/internal/billed-tools/authorize")
      .set("x-eve-session-id", "session-1")
      .send(authorizeBody());
    expect(denied.status).toBe(403);
    expect(ungranted.authorize).not.toHaveBeenCalled();

    const completed = facade({ binding: binding({ status: "completed" }) });
    expect(
      (
        await request(completed.app)
          .post("/internal/billed-tools/authorize")
          .set("x-eve-session-id", "session-1")
          .send(authorizeBody())
      ).status,
    ).toBe(403);
  });

  it("passes a scoped authorization to the accounting service", async () => {
    const fixture = facade({ binding: binding() });
    const response = await request(fixture.app)
      .post("/internal/billed-tools/authorize")
      .set("x-eve-session-id", "session-1")
      .send(authorizeBody());

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ disposition: "execute" });
    expect(fixture.authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "session-1",
        binding: expect.objectContaining({ applicationId, runId }),
      }),
      authorizeBody(),
    );
  });

  it("marks a post-dispatch uncertainty as an explicit conflict", async () => {
    const fixture = facade({ binding: binding() });
    const response = await request(fixture.app)
      .post("/internal/billed-tools/ambiguous")
      .set("x-eve-session-id", "session-1")
      .send({
        callId: "call-1",
        toolId,
        reasonCode: "transport_timeout",
      });

    expect(response.status).toBe(409);
    expect(fixture.markAmbiguous).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "session-1" }),
      "call-1",
      "transport_timeout",
    );
  });

  it("forwards dispatch and definitive completion through the same session", async () => {
    const fixture = facade({ binding: binding() });
    const dispatched = await request(fixture.app)
      .post("/internal/billed-tools/dispatch")
      .set("x-eve-session-id", "session-1")
      .send({ callId: "call-1", toolId });
    const outcome = {
      kind: "success",
      actualCostMicros: "450",
      providerRequestId: "provider-request-1",
      result: { items: [] },
    };
    const completed = await request(fixture.app)
      .post("/internal/billed-tools/complete")
      .set("x-eve-session-id", "session-1")
      .send({ callId: "call-1", toolId, outcome });

    expect(dispatched).toMatchObject({
      status: 200,
      body: { call: { state: "executing" } },
    });
    expect(completed).toMatchObject({
      status: 200,
      body: { call: { state: "succeeded" } },
    });
    expect(fixture.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "session-1" }),
      "call-1",
    );
    expect(fixture.complete).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "session-1" }),
      "call-1",
      outcome,
    );
  });
});

function facade(options: { binding: EveRunBinding | null }) {
  const authorize = vi.fn(async () => ({ disposition: "execute" }));
  const dispatch = vi.fn(async () => ({ state: "executing" }));
  const complete = vi.fn(async () => ({ state: "succeeded" }));
  const markAmbiguous = vi.fn(async () => ({ state: "ambiguous" }));
  const service = {
    authorize,
    dispatch,
    complete,
    markAmbiguous,
  } as unknown as BilledToolCallService;
  const app = express();
  app.use(express.json());
  app.use(
    "/internal/billed-tools",
    createBilledToolsRouter({
      sessions: {
        lookupBinding: async (sessionId) =>
          sessionId === "session-1" ? options.binding : null,
      },
      service,
    }),
  );
  return { app, authorize, dispatch, complete, markAmbiguous };
}

function authorizeBody() {
  return {
    callId: "call-1",
    toolId,
    connectionId,
    request: { operation: "search", query: "spore" },
    estimatedCostMicros: "600",
  };
}

function binding(overrides: Partial<EveRunBinding> = {}): EveRunBinding {
  const now = "2026-09-08T10:00:00.000Z";
  return {
    applicationId,
    runId,
    agentId: "researcher",
    agentRevision: "v1",
    requestSha256: "a".repeat(64),
    sessionId: "session-1",
    turnId: "turn-1",
    status: "active",
    modelClass: "default",
    toolGrants: [toolId],
    connectionGrants: [connectionId],
    streamIndex: 1,
    pendingInputRequests: [],
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicros: 0,
    },
    output: null,
    completedMessage: null,
    error: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}
