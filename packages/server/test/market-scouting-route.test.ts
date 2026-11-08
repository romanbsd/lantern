import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createMarketScoutingRouter } from "../src/routes/market-scouting.js";
import { classifyHttpError } from "../src/http-errors.js";

const applicationId = "20000000-0000-4000-8000-000000000001";

function appFor(status: (id: string) => Promise<unknown>) {
  const app = express();
  app.use(
    "/api/applications/:applicationId/market-scouting",
    createMarketScoutingRouter({ status } as never),
  );
  const errorHandler: ErrorRequestHandler = (
    error,
    _request,
    response,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _next,
  ) => {
    const mapped = classifyHttpError(error);
    if (mapped) {
      response.status(mapped.status).json(mapped.body);
      return;
    }
    response.status(500).json({ error: "internal_error" });
  };
  app.use(errorHandler);
  return app;
}

describe("market scouting status route", () => {
  it("passes the path application scope to the canonical service", async () => {
    const status = vi.fn(async (id: string) => ({ applicationId: id }));
    const response = await request(appFor(status)).get(
      `/api/applications/${applicationId}/market-scouting`,
    );

    expect(response.status).toBe(200);
    expect(response.body.applicationId).toBe(applicationId);
    expect(status).toHaveBeenCalledWith(applicationId);
  });

  it("rejects malformed application ids before service access", async () => {
    const status = vi.fn(async () => ({}));
    const response = await request(appFor(status)).get(
      "/api/applications/not-a-uuid/market-scouting",
    );

    expect(response.status).toBe(400);
    expect(status).not.toHaveBeenCalled();
  });
});
