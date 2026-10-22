import { describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import type { EveRunBinding } from "@lantern/contracts";
import { requireActiveEveSession } from "../src/routes/eve-session.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const runId = "22222222-2222-4222-8222-222222222222";

function binding(overrides: Partial<EveRunBinding> = {}): EveRunBinding {
  const now = "2026-09-06T12:00:00.000Z";
  return {
    applicationId,
    runId,
    agentId: "researcher",
    agentRevision: "rev-1",
    requestSha256: "a".repeat(64),
    sessionId: "session-1",
    turnId: "turn-1",
    status: "active",
    modelClass: "default",
    toolGrants: ["memory_recall"],
    connectionGrants: [],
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

function appFor(
  lookup: (sessionId: string) => Promise<EveRunBinding | null>,
  warnings: Array<Record<string, unknown>>,
) {
  const app = express();
  app.get("/tool", async (req, res) => {
    const session = await requireActiveEveSession(
      req,
      res,
      {
        lookupBinding: lookup,
        logger: {
          warn: (fields: Record<string, unknown>) => warnings.push(fields),
        } as never,
      },
      "memory_recall",
    );
    if (!session) return;
    res.status(204).end();
  });
  return app;
}

describe("Eve session authorization", () => {
  it("logs and rejects a missing session id", async () => {
    const warnings: Array<Record<string, unknown>> = [];
    const response = await request(appFor(async () => null, warnings)).get(
      "/tool",
    );
    expect(response.status).toBe(401);
    expect(warnings).toContainEqual(
      expect.objectContaining({
        eventType: "eve.session.rejected",
        reasonCode: "missing_or_invalid_session_id",
        requiredToolGrant: "memory_recall",
      }),
    );
  });

  it("logs and rejects an unknown session", async () => {
    const warnings: Array<Record<string, unknown>> = [];
    const response = await request(appFor(async () => null, warnings))
      .get("/tool")
      .set("x-eve-session-id", "session-1");
    expect(response.status).toBe(403);
    expect(warnings).toContainEqual(
      expect.objectContaining({
        eventType: "eve.session.rejected",
        reasonCode: "unknown_session",
      }),
    );
  });

  it("logs and rejects an inactive session", async () => {
    const warnings: Array<Record<string, unknown>> = [];
    const response = await request(
      appFor(async () => binding({ status: "completed" }), warnings),
    )
      .get("/tool")
      .set("x-eve-session-id", "session-1");
    expect(response.status).toBe(403);
    expect(warnings).toContainEqual(
      expect.objectContaining({
        eventType: "eve.session.rejected",
        reasonCode: "inactive_session",
        applicationId,
        agentId: "researcher",
      }),
    );
  });

  it("logs and rejects a missing tool grant", async () => {
    const warnings: Array<Record<string, unknown>> = [];
    const response = await request(
      appFor(
        async () => binding({ toolGrants: ["memory_remember"] }),
        warnings,
      ),
    )
      .get("/tool")
      .set("x-eve-session-id", "session-1");
    expect(response.status).toBe(403);
    expect(warnings).toContainEqual(
      expect.objectContaining({
        eventType: "eve.session.rejected",
        reasonCode: "missing_tool_grant",
        requiredToolGrant: "memory_recall",
      }),
    );
  });

  it("accepts an active session with the required grant", async () => {
    const warnings: Array<Record<string, unknown>> = [];
    const response = await request(appFor(async () => binding(), warnings))
      .get("/tool")
      .set("x-eve-session-id", "session-1");
    expect(response.status).toBe(204);
    expect(warnings).toHaveLength(0);
  });
});
