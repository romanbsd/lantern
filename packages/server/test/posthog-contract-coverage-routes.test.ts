import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { classifyHttpError } from "../src/http-errors.js";
import {
  PosthogEventSchemaNotConfiguredError,
  type PosthogContractCoverageService,
} from "../src/posthog-contract-coverage-service.js";
import { createPosthogContractCoverageRouter } from "../src/routes/posthog-contract-coverage.js";

const applicationId = "11111111-1111-4111-8111-111111111111";

function appWith(service: Partial<PosthogContractCoverageService>) {
  const app = express();
  app.use(
    "/api/applications/:applicationId/posthog-contract-coverage",
    createPosthogContractCoverageRouter(
      service as PosthogContractCoverageService,
    ),
  );
  // Express identifies error middleware by its four-argument arity.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const errors: ErrorRequestHandler = (error, _request, response, _next) => {
    const known = classifyHttpError(error);
    response
      .status(known?.status ?? 500)
      .json(known?.body ?? { error: "internal" });
  };
  app.use(errors);
  return app;
}

describe("PostHog contract coverage route", () => {
  it("returns only the scoped service report", async () => {
    const report = {
      applicationId,
      eventSchemaVersion: "1.0.0",
      eventSchemaSha256: "a".repeat(64),
      evaluatedAt: "2026-09-30T00:00:00Z",
      latestClosedDay: "2026-09-29",
      truncated: false,
      status: "unknown" as const,
      events: [],
    };
    const get = vi.fn(async () => report);
    const response = await request(appWith({ get })).get(
      `/api/applications/${applicationId}/posthog-contract-coverage`,
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ report });
    expect(get).toHaveBeenCalledWith(applicationId);
  });

  it("returns 404 for missing applications and 409 for missing contracts", async () => {
    const missing = await request(
      appWith({ get: vi.fn(async () => null) }),
    ).get(`/api/applications/${applicationId}/posthog-contract-coverage`);
    expect(missing.status).toBe(404);
    const unconfigured = await request(
      appWith({
        get: vi.fn(async () => {
          throw new PosthogEventSchemaNotConfiguredError();
        }),
      }),
    ).get(`/api/applications/${applicationId}/posthog-contract-coverage`);
    expect(unconfigured.status).toBe(409);
  });

  it("rejects malformed application IDs before service access", async () => {
    const get = vi.fn();
    const response = await request(appWith({ get })).get(
      "/api/applications/not-a-uuid/posthog-contract-coverage",
    );
    expect(response.status).toBe(400);
    expect(get).not.toHaveBeenCalled();
  });
});
