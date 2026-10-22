import { describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import type { EveRunBinding } from "@lantern/contracts";
import type { MemoryRecord } from "@lantern/company-model";
import { MemoryPolicyError } from "@lantern/memory";
import {
  createMemoryRouter,
  rememberedMemoryId,
} from "../src/routes/memory.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const runId = "22222222-2222-4222-8222-222222222222";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const evidenceId = "33333333-3333-4333-8333-333333333333";

describe("memory remember facade", () => {
  it("rejects a missing Eve session", async () => {
    const { app } = facade();
    const response = await request(app)
      .post("/internal/memory/remember")
      .send({
        content: "Activation dropped after the longer onboarding.",
        memoryClass: "semantic",
        confidence: 0.8,
        evidenceIds: [evidenceId],
      });
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: "unauthorized" });
  });

  it("rejects a session whose application is unknown", async () => {
    const { app } = facade({
      binding: binding({
        applicationId: "99999999-9999-4999-8999-999999999999",
        toolGrants: ["memory_remember"],
      }),
    });
    const response = await request(app)
      .post("/internal/memory/remember")
      .set("x-eve-session-id", "session-1")
      .send({
        content: "Activation dropped after the longer onboarding.",
        memoryClass: "semantic",
        confidence: 0.8,
        evidenceIds: [evidenceId],
      });
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: "forbidden" });
  });

  it("rejects a live session that was not granted memory_remember", async () => {
    const { app } = facade({
      binding: binding({ toolGrants: ["memory_recall"] }),
    });
    const response = await request(app)
      .post("/internal/memory/remember")
      .set("x-eve-session-id", "session-1")
      .send({
        content: "Activation dropped after the longer onboarding.",
        memoryClass: "semantic",
        confidence: 0.8,
        evidenceIds: [evidenceId],
      });
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: "forbidden" });
  });

  it("retains scoped memory and logs the retained record", async () => {
    const retained: unknown[] = [];
    const events: Array<{ level: string; fields: Record<string, unknown> }> =
      [];
    const { app } = facade({
      binding: binding({ toolGrants: ["memory_remember"] }),
      retain: async (record) => {
        retained.push(record);
        return record;
      },
      logger: {
        info: (fields: Record<string, unknown>) =>
          events.push({ level: "info", fields }),
        warn: (fields: Record<string, unknown>) =>
          events.push({ level: "warn", fields }),
      } as never,
    });
    const content = "Activation dropped after the longer onboarding.";
    const response = await request(app)
      .post("/internal/memory/remember")
      .set("x-eve-session-id", "session-1")
      .send({
        content,
        memoryClass: "semantic",
        confidence: 0.8,
        evidenceIds: [evidenceId],
      });
    const memoryId = rememberedMemoryId(runId, {
      content,
      memoryClass: "semantic",
      evidenceIds: [evidenceId],
    });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      memory: { id: memoryId, memoryClass: "semantic", content },
    });
    expect(retained).toHaveLength(1);
    expect(retained[0]).toMatchObject({
      id: memoryId,
      companyId,
      applicationId,
      memoryClass: "semantic",
      scope: "application",
      sensitivity: "internal",
      content,
      evidenceIds: [evidenceId],
      createdBy: { kind: "agent", id: "researcher" },
    });
    expect(events).toContainEqual({
      level: "info",
      fields: expect.objectContaining({
        eventType: "memory.remembered",
        applicationId,
        companyId,
        memoryId,
        agentId: "researcher",
        runId,
        evidenceCount: 1,
      }),
    });
  });

  it("rejects a retain that fails memory policy", async () => {
    const { app } = facade({
      binding: binding({ toolGrants: ["memory_remember"] }),
      retain: async () => {
        throw new MemoryPolicyError(
          "semantic memory requires supporting evidence",
        );
      },
    });
    const response = await request(app)
      .post("/internal/memory/remember")
      .set("x-eve-session-id", "session-1")
      .send({
        content: "Activation dropped after the longer onboarding.",
        memoryClass: "semantic",
        confidence: 0.8,
        evidenceIds: [],
      });
    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      error: "semantic memory requires supporting evidence",
    });
  });

  it("does not mask unexpected retain failures as policy errors", async () => {
    const { app } = facade({
      binding: binding({ toolGrants: ["memory_remember"] }),
      retain: async () => {
        throw new Error("disk full");
      },
    });
    const response = await request(app)
      .post("/internal/memory/remember")
      .set("x-eve-session-id", "session-1")
      .send({
        content: "Activation dropped after the longer onboarding.",
        memoryClass: "semantic",
        confidence: 0.8,
        evidenceIds: [evidenceId],
      });
    expect(response.status).toBe(500);
    expect(response.text).toMatch(/disk full/);
  });
});

function facade(options?: {
  binding?: EveRunBinding | null;
  retain?: (record: MemoryRecord) => Promise<MemoryRecord>;
  logger?: unknown;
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
      recall: async () => [],
      requireEvidence: async () => undefined,
      retain: options?.retain ?? (async (record) => record),
      ...(options?.logger ? { logger: options.logger as never } : {}),
      now: () => new Date("2026-09-06T12:00:00.000Z"),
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
    toolGrants: ["memory_remember"],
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
