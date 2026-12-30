import { ApplicationIdSchema } from "@lantern/contracts";
import express from "express";
import request from "supertest";
import { describe, it, expect, vi } from "vitest";
import { ExternalActionNotFoundError } from "@lantern/db";
import { payloadActionDetailFixture } from "../../../test-support/payload-action-detail-fixture.js";
import { createExternalActionsRouter } from "../src/routes/external-actions.js";
import { requireOperator } from "../src/http.js";
import { classifyHttpError } from "../src/http-errors.js";

function fixture(authenticated = true) {
  const f = payloadActionDetailFixture();
  const get = vi.fn(async () => f.detail);
  const app = express();
  app.use(
    "/api",
    requireOperator(async () =>
      authenticated
        ? ({
            user: {
              id: "operator",
              email: "operator@example.test",
              name: "Operator",
            },
          } as Awaited<ReturnType<Parameters<typeof requireOperator>[0]>>)
        : null,
    ),
  );
  app.use(
    "/api/applications/:applicationId/external-actions",
    createExternalActionsRouter(
      {
        list: vi.fn(async () => []),
        pendingApprovals: vi.fn(async () => []),
      },
      { resolveExternalAction: vi.fn() },
      { get },
    ),
  );
  app.use(
    (
      error: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      if (res.headersSent) return _next(error);
      const mapped = classifyHttpError(error);
      res
        .status(mapped?.status ?? 500)
        .json(mapped?.body ?? { error: "internal_error" });
    },
  );
  return {
    ...f,
    app,
    get,
    path: `/api/applications/${f.detail.applicationId}/external-actions/${f.detail.actionId}`,
  };
}
describe("scoped Payload action read API", () => {
  it("authenticates, returns no-store normalized metadata and accepts only read requests", async () => {
    const denied = fixture(false);
    expect((await request(denied.app).get(denied.path)).status).toBe(401);
    expect(denied.get).not.toHaveBeenCalled();
    const f = fixture();
    const r = await request(f.app).get(f.path);
    expect(r.status).toBe(200);
    expect(r.body).toEqual(f.detail);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(f.get).toHaveBeenCalledWith(
      f.detail.applicationId,
      f.detail.actionId,
    );
    expect((await request(f.app).post(f.path)).status).toBe(404);
    expect(
      (await request(f.app).get(f.path).query({ retry: true })).status,
    ).toBe(400);
    expect(
      (await request(f.app).get(f.path.replace(f.detail.actionId, "bad")))
        .status,
    ).toBe(400);
    expect(f.get).toHaveBeenCalledOnce();
  });
  it("maps foreign actions to 404, but corrupt/unavailable projections to 500, never no-data", async () => {
    const f = fixture();
    f.get.mockRejectedValueOnce(new ExternalActionNotFoundError("foreign"));
    expect((await request(f.app).get(f.path)).status).toBe(404);
    f.get.mockResolvedValueOnce({
      ...f.detail,
      receipt: null,
      applicationId: ApplicationIdSchema.parse(f.detail.actionId),
    });
    expect((await request(f.app).get(f.path)).status).toBe(500);
    f.get.mockResolvedValueOnce({ ...f.detail, companyId: f.detail.actionId });
    expect((await request(f.app).get(f.path)).status).toBe(500);
    f.get.mockRejectedValueOnce(new Error("sql secret provider body"));
    const r = await request(f.app).get(f.path);
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain("secret");
  });
});
