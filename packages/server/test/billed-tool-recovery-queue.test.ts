import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { BilledToolRecoveryQueueNotFoundError } from "@lantern/db";
import { billedToolRecoveryQueueFixture } from "../../../test-support/billed-tool-recovery-queue-fixture.js";
import { createBilledToolRecoveryQueueRouter } from "../src/routes/billed-tool-recovery-queue.js";
import { requireOperator } from "../src/http.js";
import { classifyHttpError } from "../src/http-errors.js";
function fixture(authenticated = true) {
  const queue = billedToolRecoveryQueueFixture();
  const list = vi.fn(async () => queue);
  const app = express();
  app.use(
    "/api",
    requireOperator(async () =>
      authenticated
        ? ({
            user: {
              id: "operator",
              email: "operator@example.com",
              name: "Operator",
            },
          } as Awaited<ReturnType<Parameters<typeof requireOperator>[0]>>)
        : null,
    ),
  );
  app.use(
    "/api/applications/:applicationId/billed-tool-recovery-queue",
    createBilledToolRecoveryQueueRouter({ list }),
  );
  app.use(
    (
      error: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (res.headersSent) return next(error);
      const mapped = classifyHttpError(error);
      res
        .status(mapped?.status ?? 500)
        .json(mapped?.body ?? { error: "internal_error" });
    },
  );
  return {
    app,
    queue,
    list,
    path: `/api/applications/${queue.applicationId}/billed-tool-recovery-queue`,
  };
}
describe("operator held-call queue API", () => {
  it("requires authentication, returns a scoped bounded noncached snapshot and has no mutation route", async () => {
    const denied = fixture(false);
    expect((await request(denied.app).get(denied.path)).status).toBe(401);
    expect(denied.list).not.toHaveBeenCalled();
    const f = fixture();
    const response = await request(f.app)
      .get(f.path)
      .query({ state: "authorized", limit: 2 });
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toEqual(f.queue);
    expect(f.list).toHaveBeenCalledExactlyOnceWith(f.queue.applicationId, {
      state: "authorized",
      limit: 2,
    });
    expect(
      (await request(f.app).post(f.path).send({ release: true })).status,
    ).toBe(404);
    expect(f.list).toHaveBeenCalledTimes(1);
  });
  it.each([
    { limit: 101 },
    { state: "succeeded" },
    { cursor: "bad" },
    { state: ["authorized", "ambiguous"] },
    { applicationId: "forged" },
  ])("refuses invalid filters %j before reading", async (query) => {
    const f = fixture();
    expect((await request(f.app).get(f.path).query(query)).status).toBe(400);
    expect(f.list).not.toHaveBeenCalled();
  });
  it("maps unavailable scope/cursors to 404 and invalid projections or foreign output to 500", async () => {
    const f = fixture();
    f.list.mockRejectedValueOnce(
      new BilledToolRecoveryQueueNotFoundError("foreign cursor"),
    );
    expect((await request(f.app).get(f.path)).status).toBe(404);
    f.list.mockResolvedValueOnce({
      ...f.queue,
      dispatchPermissionGranted: true,
    } as never);
    expect((await request(f.app).get(f.path)).status).toBe(500);
    f.list.mockResolvedValueOnce(
      billedToolRecoveryQueueFixture("99999999-9999-4999-8999-999999999999"),
    );
    expect((await request(f.app).get(f.path)).status).toBe(500);
    f.list.mockRejectedValueOnce(new Error("Database unavailable"));
    expect((await request(f.app).get(f.path)).status).toBe(500);
  });
});
