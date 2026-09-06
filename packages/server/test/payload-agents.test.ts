import { describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { EveFleetAgentSchema } from "@lantern/contracts";
import { createPayloadAgentsRouter } from "../src/routes/payload-agents.js";
import type { EveFleetService } from "../src/eve-fleet-service.js";
import type { RunWispUnixClient } from "@lantern/runwisp";
import type { LanternLogger } from "@lantern/observability";

const secret = "payload-agents-secret-at-least-32-characters!!";
const serviceId = "payload-cms";

const agent = EveFleetAgentSchema.parse({
  key: "director",
  name: "Director",
  description: null,
  enabled: true,
  workerPath: "/tmp/director",
  port: 20_200,
  runtimeProfile: null,
  xmppEnabled: false,
  xmppJid: null,
  desiredRevision: 1,
  appliedRevision: 1,
  lastReconcileAt: null,
  lastReconcileStatus: "applied",
  lastReconcileError: null,
  archivedAt: null,
  createdAt: "2026-09-06T00:00:00.000Z",
  updatedAt: "2026-09-06T00:00:00.000Z",
});

describe("payload agents router", () => {
  it("requires service auth and returns fleet list", async () => {
    const fleet = {
      list: vi.fn(async () => ({
        generatedAt: "2026-09-06T00:00:00.000Z",
        summary: {
          agents: 1,
          enabled: 1,
          running: 0,
          unhealthy: 0,
          drift: 0,
          supervisorReachable: true,
        },
        agents: [
          {
            ...agent,
            serviceName: "eve-director",
            runtime: null,
            drift: false,
          },
        ],
      })),
      get: vi.fn(async (key: string) =>
        key === "director"
          ? {
              ...agent,
              serviceName: "eve-director",
              runtime: null,
              drift: false,
            }
          : null,
      ),
      runtimeStatus: vi.fn(async () => null),
    } as unknown as EveFleetService;
    const runwisp = {
      latestRun: vi.fn(async () => null),
      streamRunLog: vi.fn(),
    } as unknown as RunWispUnixClient;
    const logger = {
      warn: vi.fn(),
      info: vi.fn(),
    } as unknown as LanternLogger;
    const sql = vi.fn(async () => []);
    const app = express();
    app.use(
      "/internal/payload/agents",
      createPayloadAgentsRouter({
        secrets: [secret],
        serviceId,
        fleet,
        sql: sql as never,
        runwisp,
        logger,
      }),
    );

    await request(app).get("/internal/payload/agents").expect(401);

    const response = await request(app)
      .get("/internal/payload/agents")
      .set("authorization", `Bearer ${secret}`)
      .set("x-lantern-service-id", serviceId)
      .expect(200);
    expect(response.body.summary.agents).toBe(1);

    const detail = await request(app)
      .get("/internal/payload/agents/director")
      .set("authorization", `Bearer ${secret}`)
      .set("x-lantern-service-id", serviceId)
      .expect(200);
    expect(detail.body.agent.key).toBe("director");

    await request(app)
      .get("/internal/payload/agents/missing")
      .set("authorization", `Bearer ${secret}`)
      .set("x-lantern-service-id", serviceId)
      .expect(404);

    await request(app)
      .get("/internal/payload/agents/director/runtime/status")
      .set("authorization", `Bearer ${secret}`)
      .set("x-lantern-service-id", serviceId)
      .expect(404);

    await request(app)
      .get("/internal/payload/agents/director/runtime/logs")
      .set("authorization", `Bearer ${secret}`)
      .set("x-lantern-service-id", serviceId)
      .expect(404);

    await request(app)
      .get("/internal/payload/agents/director/sessions")
      .set("authorization", `Bearer ${secret}`)
      .set("x-lantern-service-id", serviceId)
      .expect(200);
  });

  it("streams runtime status and logs when available", async () => {
    const fleet = {
      list: vi.fn(),
      get: vi.fn(),
      runtimeStatus: vi.fn(async () => ({
        key: "director",
        serviceName: "eve-director",
        processState: "running",
        health: "ok",
        healthLatencyMs: 12,
        endpoint: "http://127.0.0.1:20200",
        lastExitCode: null,
        supervisorReachable: true,
        supervisorError: null,
      })),
    } as unknown as EveFleetService;
    async function* lines() {
      yield "hello";
      throw new Error("stream cut");
    }
    const runwisp = {
      latestRun: vi.fn(async () => ({ id: "run-1" })),
      streamRunLog: vi.fn(lines),
    } as unknown as RunWispUnixClient;
    const logger = {
      warn: vi.fn(),
      info: vi.fn(),
    } as unknown as LanternLogger;
    const sql = vi.fn(async () => [
      {
        application_id: "app-1",
        run_id: "run-1",
        session_id: "sess-1",
        status: "active",
        updated_at: new Date("2026-09-06T00:00:00.000Z"),
      },
    ]);
    const app = express();
    app.use(
      "/internal/payload/agents",
      createPayloadAgentsRouter({
        secrets: [secret],
        serviceId,
        fleet,
        sql: sql as never,
        runwisp,
        logger,
      }),
    );

    const status = await request(app)
      .get("/internal/payload/agents/director/runtime/status")
      .set("authorization", `Bearer ${secret}`)
      .set("x-lantern-service-id", serviceId)
      .expect(200);
    expect(status.body.status.processState).toBe("running");

    const logs = await request(app)
      .get("/internal/payload/agents/director/runtime/logs")
      .set("authorization", `Bearer ${secret}`)
      .set("x-lantern-service-id", serviceId)
      .expect(200);
    expect(logs.text).toContain("hello");
    expect(logger.warn).toHaveBeenCalled();

    const sessions = await request(app)
      .get("/internal/payload/agents/director/sessions")
      .set("authorization", `Bearer ${secret}`)
      .set("x-lantern-service-id", serviceId)
      .expect(200);
    expect(sessions.body.sessions).toHaveLength(1);
  });
});
