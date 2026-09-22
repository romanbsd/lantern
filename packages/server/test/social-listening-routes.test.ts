import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { classifyHttpError } from "../src/http-errors.js";
import { createSocialListeningRouter } from "../src/routes/social-listening.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const otherApplicationId = "22222222-2222-4222-8222-222222222222";

function appWith(listMentions: (...args: unknown[]) => unknown) {
  const app = express();
  app.use(
    "/api/applications/:applicationId/social-listening",
    createSocialListeningRouter({ listMentions } as never),
  );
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

describe("social listening mentions route", () => {
  it("returns the scoped mentions for the requested application", async () => {
    const mentions = [
      {
        externalKeySha256: "abc",
        lifecycle: "active",
        sourceUpdatedAt: "2026-09-01T00:00:00.000Z",
        firstSeenAt: "2026-09-01T00:00:00.000Z",
        lastSeenAt: "2026-09-01T00:00:00.000Z",
        evidenceId: "33333333-3333-4333-8333-333333333333",
        content: { kind: "social_listening_mention" },
      },
    ];
    const listMentions = vi.fn(async () => mentions);
    const response = await request(appWith(listMentions)).get(
      `/api/applications/${applicationId}/social-listening/mentions`,
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ mentions });
    expect(listMentions).toHaveBeenCalledWith(applicationId, {
      includeDeleted: false,
    });
  });

  it("scopes the query to the application in the path, not a query parameter", async () => {
    const listMentions = vi.fn(async () => []);
    await request(appWith(listMentions)).get(
      `/api/applications/${applicationId}/social-listening/mentions?applicationId=${otherApplicationId}`,
    );
    expect(listMentions).toHaveBeenCalledWith(applicationId, {
      includeDeleted: false,
    });
  });

  it("passes through includeDeleted and limit query parameters", async () => {
    const listMentions = vi.fn(async () => []);
    await request(appWith(listMentions)).get(
      `/api/applications/${applicationId}/social-listening/mentions?includeDeleted=true&limit=10`,
    );
    expect(listMentions).toHaveBeenCalledWith(applicationId, {
      includeDeleted: true,
      limit: 10,
    });
  });

  it("rejects malformed application IDs before the store is queried", async () => {
    const listMentions = vi.fn();
    const response = await request(appWith(listMentions)).get(
      "/api/applications/not-a-uuid/social-listening/mentions",
    );
    expect(response.status).toBe(400);
    expect(listMentions).not.toHaveBeenCalled();
  });
});
