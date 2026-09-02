import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { AuditEventReader } from "@lantern/observability";
import { createAuditEventsRouter } from "../src/routes/audit-events.js";

describe("audit events route", () => {
  it("maps validated filters to the durable audit reader", async () => {
    const search = vi.fn<AuditEventReader["search"]>(async () => ({
      events: [],
      nextCursor: null,
    }));
    const app = express();
    app.use("/audit-events", createAuditEventsRouter({ search }));

    const response = await request(app).get("/audit-events").query({
      q: "failed publication",
      level: "error",
      eventType: "publication.failed",
      applicationId: "11111111-1111-4111-8111-111111111111",
      runId: "22222222-2222-4222-8222-222222222222",
      from: "2026-09-01T00:00:00.000Z",
      to: "2026-09-02T00:00:00.000Z",
      cursor: "opaque-cursor",
      limit: "25",
    });

    expect(response.status).toBe(200);
    expect(search).toHaveBeenCalledWith({
      text: "failed publication",
      level: "error",
      eventType: "publication.failed",
      applicationId: "11111111-1111-4111-8111-111111111111",
      runId: "22222222-2222-4222-8222-222222222222",
      from: "2026-09-01T00:00:00.000Z",
      to: "2026-09-02T00:00:00.000Z",
      cursor: "opaque-cursor",
      limit: 25,
    });
  });

  it("rejects invalid and unbounded searches", async () => {
    const search = vi.fn<AuditEventReader["search"]>();
    const app = express();
    app.use("/audit-events", createAuditEventsRouter({ search }));
    const errors: ErrorRequestHandler = (
      _error,
      _request,
      response,
      // Express requires four arguments to identify error middleware.
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      _next,
    ) => {
      response.status(400).json({ error: "invalid_request" });
    };
    app.use(errors);

    const response = await request(app).get("/audit-events?limit=201&q=");
    expect(response.status).toBe(400);
    expect(search).not.toHaveBeenCalled();
  });
});
