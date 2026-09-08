import type { EveRunBinding } from "@lantern/contracts";
import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createUnifapiRouter } from "../src/routes/unifapi.js";

describe("UnifAPI evidence projection route", () => {
  it("requires an active granted Eve session", async () => {
    const project = vi.fn();
    const app = express();
    app.use(express.json());
    app.use(
      "/internal/unifapi",
      createUnifapiRouter({
        sessions: { lookupBinding: async () => null },
        projector: { project },
      }),
    );
    const response = await request(app)
      .post("/internal/unifapi/serp-evidence")
      .send({ callId: "call-1", toolId: "unifapi.public_data" });
    expect(response.status).toBe(401);
    expect(project).not.toHaveBeenCalled();
  });

  it("returns canonical projection IDs for the active session", async () => {
    const projection = {
      evidenceIds: ["11111111-1111-4111-8111-111111111111"],
      observationIds: ["22222222-2222-4222-8222-222222222222"],
      skippedResultCount: 0,
    };
    const project = vi.fn(async () => projection);
    const binding = {
      status: "active",
      toolGrants: ["unifapi.public_data"],
    } as EveRunBinding;
    const app = express();
    app.use(express.json());
    app.use(
      "/internal/unifapi",
      createUnifapiRouter({
        sessions: {
          lookupBinding: async (sessionId) =>
            sessionId === "session-1" ? binding : null,
        },
        projector: { project },
      }),
    );
    const response = await request(app)
      .post("/internal/unifapi/serp-evidence")
      .set("x-eve-session-id", "session-1")
      .send({ callId: "call-1", toolId: "unifapi.public_data" });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ projection });
    expect(project).toHaveBeenCalledWith(
      { sessionId: "session-1", binding },
      "call-1",
    );
  });
});
