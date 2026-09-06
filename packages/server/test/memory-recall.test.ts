import { describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import type { EveRunBinding } from "@lantern/contracts";
import type { RecalledMemory } from "@lantern/memory";
import { createMemoryRouter } from "../src/routes/memory.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const runId = "22222222-2222-4222-8222-222222222222";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const memoryId = "66666666-6666-4666-8666-666666666666";

describe("memory recall facade", () => {
  it("rejects a missing Eve session", async () => {
    const { app } = facade();
    const response = await request(app)
      .post("/internal/memory/recall")
      .send({ text: "why did activation drop?" });
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: "unauthorized" });
  });

  it("rejects an unknown or terminal Eve session", async () => {
    const { app } = facade();
    await expect(
      request(app)
        .post("/internal/memory/recall")
        .set("x-eve-session-id", "missing")
        .send({ text: "why?" }),
    ).resolves.toMatchObject({ status: 403, body: { error: "forbidden" } });

    const completed = facade({
      binding: binding({ status: "completed" }),
    });
    await expect(
      request(completed.app)
        .post("/internal/memory/recall")
        .set("x-eve-session-id", "session-1")
        .send({ text: "why?" }),
    ).resolves.toMatchObject({ status: 403, body: { error: "forbidden" } });
  });

  it("rejects a live session that was not granted memory_recall", async () => {
    const { app } = facade({
      binding: binding({ toolGrants: ["evidence.read"] }),
    });
    const response = await request(app)
      .post("/internal/memory/recall")
      .set("x-eve-session-id", "session-1")
      .send({ text: "why?" });
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: "forbidden" });
  });

  it("recalls scoped memory and returns the bounded projection", async () => {
    const recalled: RecalledMemory[] = [
      {
        id: memoryId,
        type: "memory_record",
        schemaVersion: "1.0.0",
        companyId,
        applicationId,
        createdAt: "2026-09-06T12:00:00.000Z",
        createdBy: { kind: "agent", id: "researcher" },
        traceId: runId,
        causationId: runId,
        correlationId: runId,
        provenance: [],
        memoryClass: "semantic",
        scope: "application",
        scopeId: applicationId,
        sensitivity: "internal",
        content: "Activation dropped after the longer onboarding.",
        confidence: 0.8,
        validFrom: "2026-09-06T12:00:00.000Z",
        validUntil: null,
        evidenceIds: ["33333333-3333-4333-8333-333333333333"],
        supersedesId: null,
        invalidatedAt: null,
        recall: {
          score: 0.91,
          intent: "WHY",
          matchedVia: "hybrid",
          signals: { keyword: 0.2, entity: 0.1, similarity: 0.8, graph: 0.4 },
        },
      },
    ];
    const queries: unknown[] = [];
    const { app } = facade({
      binding: binding({ toolGrants: ["memory_recall"] }),
      recall: async (query) => {
        queries.push(query);
        return recalled;
      },
    });

    const response = await request(app)
      .post("/internal/memory/recall")
      .set("x-eve-session-id", "session-1")
      .send({ text: "why did activation drop?", intent: "WHY", limit: 5 });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      memories: [
        {
          id: memoryId,
          memoryClass: "semantic",
          content: "Activation dropped after the longer onboarding.",
          confidence: 0.8,
          evidenceIds: ["33333333-3333-4333-8333-333333333333"],
          recall: { score: 0.91, intent: "WHY", matchedVia: "hybrid" },
        },
      ],
    });
    expect(queries).toEqual([
      {
        companyId,
        applicationId,
        includeCompanyMemory: false,
        permittedSensitivity: ["public", "internal"],
        limit: 5,
        text: "why did activation drop?",
        intent: "WHY",
      },
    ]);
  });

  it("walks neighbor follow-up from the supplied IDs", async () => {
    const queries: unknown[] = [];
    const { app } = facade({
      binding: binding({ toolGrants: ["memory_recall"] }),
      recall: async (query) => {
        queries.push(query);
        return [];
      },
    });
    const response = await request(app)
      .post("/internal/memory/recall")
      .set("x-eve-session-id", "session-1")
      .send({
        fromIds: [memoryId],
        intent: "WHY",
      });
    expect(response.status).toBe(200);
    expect(queries).toEqual([
      {
        companyId,
        applicationId,
        includeCompanyMemory: false,
        permittedSensitivity: ["public", "internal"],
        limit: 20,
        fromIds: [memoryId],
        intent: "WHY",
      },
    ]);
  });
});

function facade(options?: {
  binding?: EveRunBinding | null;
  recall?: (query: unknown) => Promise<readonly RecalledMemory[]>;
}) {
  const app = express();
  app.use(express.json());
  app.use(
    "/internal/memory",
    createMemoryRouter({
      lookupBinding: async (sessionId) =>
        sessionId === "session-1" ? (options?.binding ?? null) : null,
      companyIdForApplication: async (id) =>
        id === applicationId ? companyId : null,
      recall: options?.recall ?? (async () => []),
      requireEvidence: async () => undefined,
      retain: async (record) => record,
    }),
  );
  return { app };
}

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
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicros: 0,
    },
    output: null,
    error: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}
