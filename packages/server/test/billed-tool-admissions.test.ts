import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { BilledToolAdmissionNotFoundError } from "@lantern/db";
import { billedToolAdmissionHistoryFixture } from "../../../test-support/billed-tool-admission-fixture.js";
import { createBilledToolAdmissionsRouter } from "../src/routes/billed-tool-admissions.js";
import { requireOperator } from "../src/http.js";
import { classifyHttpError } from "../src/http-errors.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
function fixture(authenticated = true) {
  const history = billedToolAdmissionHistoryFixture(applicationId);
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
    "/api/applications/:applicationId/billed-tool-admissions",
    createBilledToolAdmissionsRouter({ list }),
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
    app,
    list,
    history,
    path: `/api/applications/${applicationId}/billed-tool-admissions`,
  };
}
describe("operator admission history", () => {
  it("requires operator auth and forwards bounded scoped filters without write methods", async () => {
    const denied = fixture(false);
    expect((await request(denied.app).get(denied.path)).status).toBe(401);
    expect(denied.list).not.toHaveBeenCalled();
    const f = fixture();
    const callId = f.history.items[0]!.admission.billedToolCallId;
    const response = await request(f.app)
      .get(f.path)
      .query({ decision: "refused", billedToolCallId: callId, limit: 2 });
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toEqual(f.history);
    expect(f.list).toHaveBeenCalledExactlyOnceWith(applicationId, {
      decision: "refused",
      billedToolCallId: callId,
      limit: 2,
    });
    expect(
      (await request(f.app).post(f.path).send({ dispatch: true })).status,
    ).toBe(404);
    expect(f.list).toHaveBeenCalledTimes(1);
  });
  it.each([
    { limit: 101 },
    { limit: 0 },
    { cursor: "foreign/not-a-uuid" },
    { decision: "false" },
    { applicationId },
    { billedToolCallId: [applicationId, applicationId] },
  ])("rejects malformed or scope-injecting queries %j", async (query) => {
    const f = fixture();
    expect((await request(f.app).get(f.path).query(query)).status).toBe(400);
    expect(f.list).not.toHaveBeenCalled();
  });
  it("uses explicit application scope and maps unavailable cursors to 404", async () => {
    const f = fixture();
    const other = "99999999-9999-4999-8999-999999999999";
    f.list.mockRejectedValueOnce(
      new BilledToolAdmissionNotFoundError("Application or cursor not found"),
    );
    expect(
      (
        await request(f.app)
          .get(f.path.replace(applicationId, other))
          .query({ cursor: f.history.items[0]!.admission.id })
      ).status,
    ).toBe(404);
    expect(f.list).toHaveBeenCalledWith(other, {
      cursor: f.history.items[0]!.admission.id,
      limit: 25,
    });
  });
  it("fails closed on unexpected persistence errors and invalid/mis-scoped responses", async () => {
    const f = fixture();
    f.list.mockRejectedValueOnce(new Error("database failed"));
    expect((await request(f.app).get(f.path)).body).toEqual({
      error: "internal_error",
    });
    f.list.mockResolvedValueOnce(
      billedToolAdmissionHistoryFixture("99999999-9999-4999-8999-999999999999"),
    );
    // Route must additionally bind the response to its requested application.
    expect((await request(f.app).get(f.path)).status).toBe(500);
    f.list.mockResolvedValueOnce(
      Object.assign({}, f.history, {
        items: [
          Object.assign({}, f.history.items[0], {
            currentCall: {
              ...f.history.items[0]!.currentCall,
              outcome: { private: "not-for-operator-history" },
            },
          }),
        ],
      }),
    );
    const corrupt = await request(f.app).get(f.path);
    expect(corrupt.status).toBe(500);
    expect(JSON.stringify(corrupt.body)).not.toContain(
      "not-for-operator-history",
    );
  });
});
