import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { BilledToolRecoveryHistoryNotFoundError } from "@lantern/db";
import { billedToolRecoveryHistoryFixture } from "../../../test-support/billed-tool-recovery-history-fixture.js";
import { createBilledToolRecoveryHistoryRouter } from "../src/routes/billed-tool-recovery-history.js";
import { requireOperator } from "../src/http.js";
import { classifyHttpError } from "../src/http-errors.js";
function fixture(authenticated = true) {
  const history = billedToolRecoveryHistoryFixture();
  const list = vi.fn(async () => history);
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
    "/api/applications/:applicationId/billed-tool-recovery-receipts",
    createBilledToolRecoveryHistoryRouter({ list }),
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
    history,
    list,
    path: `/api/applications/${history.applicationId}/billed-tool-recovery-receipts`,
  };
}
describe("recovery receipt readback API", () => {
  it("requires auth, preserves exact filters, disables caching and has no mutation route", async () => {
    const denied = fixture(false);
    expect((await request(denied.app).get(denied.path)).status).toBe(401);
    expect(denied.list).not.toHaveBeenCalled();
    const f = fixture();
    const receipt = f.history.items[0]!;
    const query = {
      requestId: receipt.requestId,
      billedToolCallId: receipt.billedToolCallId,
      limit: 1,
    };
    const response = await request(f.app).get(f.path).query(query);
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toEqual(f.history);
    expect(f.list).toHaveBeenCalledExactlyOnceWith(
      f.history.applicationId,
      query,
    );
    expect((await request(f.app).post(f.path)).status).toBe(404);
    expect(f.list).toHaveBeenCalledTimes(1);
  });
  it.each([
    { limit: 101 },
    { requestId: "bad" },
    { billedToolCallId: "bad" },
    { cursor: "bad" },
    { requestId: ["bad", "bad"] },
    { applicationId: "forged" },
  ])("rejects invalid input %j before reading", async (query) => {
    const f = fixture();
    expect((await request(f.app).get(f.path).query(query)).status).toBe(400);
    expect(f.list).not.toHaveBeenCalled();
  });
  it("distinguishes missing match from unavailable or corrupt history", async () => {
    const f = fixture();
    f.list.mockResolvedValueOnce({ ...f.history, items: [] });
    expect((await request(f.app).get(f.path)).body.items).toEqual([]);
    f.list.mockRejectedValueOnce(
      new BilledToolRecoveryHistoryNotFoundError("cursor missing"),
    );
    expect((await request(f.app).get(f.path)).status).toBe(404);
    f.list.mockRejectedValueOnce(new Error("Database unavailable"));
    expect((await request(f.app).get(f.path)).status).toBe(500);
    f.list.mockResolvedValueOnce({
      ...f.history,
      dispatchPermissionGranted: true,
    } as never);
    expect((await request(f.app).get(f.path)).status).toBe(500);
    f.list.mockResolvedValueOnce(
      billedToolRecoveryHistoryFixture("99999999-9999-4999-8999-999999999999"),
    );
    expect((await request(f.app).get(f.path)).status).toBe(500);
    expect(
      (
        await request(f.app)
          .get(f.path)
          .query({ requestId: f.history.items[0]!.reservationId })
      ).status,
    ).toBe(500);
  });
});
