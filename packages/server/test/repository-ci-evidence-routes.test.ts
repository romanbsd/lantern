import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { classifyHttpError } from "../src/http-errors.js";
import { createRepositoryCiEvidenceRouter } from "../src/routes/repository-ci-evidence.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const otherApplicationId = "22222222-2222-4222-8222-222222222222";
const bindingId = "56565656-5656-4656-8656-565656565656";

function appWith(
  listBindings: (...args: unknown[]) => unknown,
  listItems: (...args: unknown[]) => unknown,
) {
  const app = express();
  app.use(
    "/api/applications/:applicationId/repository-ci-evidence",
    createRepositoryCiEvidenceRouter({ listBindings, listItems } as never),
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

describe("repository CI evidence bindings route", () => {
  it("returns the scoped bindings for the requested application", async () => {
    const bindings = [{ id: bindingId, owner: "acme", name: "widgets" }];
    const listBindings = vi.fn(async () => bindings);
    const response = await request(appWith(listBindings, vi.fn())).get(
      `/api/applications/${applicationId}/repository-ci-evidence/bindings`,
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ bindings });
    expect(listBindings).toHaveBeenCalledWith(applicationId);
  });

  it("rejects malformed application IDs before the store is queried", async () => {
    const listBindings = vi.fn();
    const response = await request(appWith(listBindings, vi.fn())).get(
      "/api/applications/not-a-uuid/repository-ci-evidence/bindings",
    );
    expect(response.status).toBe(400);
    expect(listBindings).not.toHaveBeenCalled();
  });
});

describe("repository CI evidence items route", () => {
  it("returns the scoped items for the requested application and binding", async () => {
    const items = [
      {
        itemType: "issue",
        externalKey: "issue:42",
        state: "open",
        sourceUpdatedAt: "2026-09-01T00:00:00.000Z",
        firstSeenAt: "2026-09-01T00:00:00.000Z",
        lastSeenAt: "2026-09-01T00:00:00.000Z",
        evidenceId: "33333333-3333-4333-8333-333333333333",
        content: { kind: "repository_issue" },
      },
    ];
    const listItems = vi.fn(async () => items);
    const response = await request(appWith(vi.fn(), listItems)).get(
      `/api/applications/${applicationId}/repository-ci-evidence/bindings/${bindingId}/items`,
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ items });
    expect(listItems).toHaveBeenCalledWith(applicationId, bindingId, {});
  });

  it("scopes the query to the application in the path, not a query parameter", async () => {
    const listItems = vi.fn(async () => []);
    await request(appWith(vi.fn(), listItems)).get(
      `/api/applications/${applicationId}/repository-ci-evidence/bindings/${bindingId}/items?applicationId=${otherApplicationId}`,
    );
    expect(listItems).toHaveBeenCalledWith(applicationId, bindingId, {});
  });

  it("passes through itemType and limit query parameters", async () => {
    const listItems = vi.fn(async () => []);
    await request(appWith(vi.fn(), listItems)).get(
      `/api/applications/${applicationId}/repository-ci-evidence/bindings/${bindingId}/items?itemType=check_run&limit=10`,
    );
    expect(listItems).toHaveBeenCalledWith(applicationId, bindingId, {
      itemType: "check_run",
      limit: 10,
    });
  });

  it("rejects a malformed binding id before the store is queried", async () => {
    const listItems = vi.fn();
    const response = await request(appWith(vi.fn(), listItems)).get(
      `/api/applications/${applicationId}/repository-ci-evidence/bindings/not-a-uuid/items`,
    );
    expect(response.status).toBe(400);
    expect(listItems).not.toHaveBeenCalled();
  });

  it("rejects an unknown itemType before the store is queried", async () => {
    const listItems = vi.fn();
    const response = await request(appWith(vi.fn(), listItems)).get(
      `/api/applications/${applicationId}/repository-ci-evidence/bindings/${bindingId}/items?itemType=not-a-type`,
    );
    expect(response.status).toBe(400);
    expect(listItems).not.toHaveBeenCalled();
  });
});
