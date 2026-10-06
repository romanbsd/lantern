import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { BilledToolDiagnosticNotFoundError } from "@lantern/db";
import { billedToolDiagnosticFixture } from "../../../test-support/billed-tool-diagnostic-fixture.js";
import { createBilledToolDiagnosticsRouter } from "../src/routes/billed-tool-diagnostics.js";
import { requireOperator } from "../src/http.js";
import { classifyHttpError } from "../src/http-errors.js";
function fixture(authenticated = true) {
  const diagnostic = billedToolDiagnosticFixture();
  const get = vi.fn(async () => diagnostic);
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
    "/api/applications/:applicationId/billed-tool-calls",
    createBilledToolDiagnosticsRouter({ get }),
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
    diagnostic,
    get,
    path: `/api/applications/${diagnostic.applicationId}/billed-tool-calls/${diagnostic.call.id}/diagnostics`,
  };
}
describe("read-only billed-call diagnostics API", () => {
  it("authenticates before reading, binds call/scope, disables caching and rejects writes", async () => {
    const denied = fixture(false);
    expect((await request(denied.app).get(denied.path)).status).toBe(401);
    expect(denied.get).not.toHaveBeenCalled();
    const f = fixture();
    const response = await request(f.app).get(f.path);
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toEqual(f.diagnostic);
    expect(f.get).toHaveBeenCalledExactlyOnceWith(
      f.diagnostic.applicationId,
      f.diagnostic.call.id,
    );
    expect((await request(f.app).post(f.path)).status).toBe(404);
    expect(f.get).toHaveBeenCalledTimes(1);
  });
  it("rejects invalid ids and query before reads", async () => {
    const f = fixture();
    expect(
      (await request(f.app).get(f.path.replace(f.diagnostic.call.id, "bad")))
        .status,
    ).toBe(400);
    expect(
      (
        await request(f.app).get(
          f.path.replace(f.diagnostic.applicationId, "bad"),
        )
      ).status,
    ).toBe(400);
    expect(
      (await request(f.app).get(f.path).query({ applicationId: "forged" }))
        .status,
    ).toBe(400);
    expect(f.get).not.toHaveBeenCalled();
  });
  it("fails explicitly on unavailable, foreign or corrupt snapshots rather than fabricating no activity", async () => {
    const f = fixture();
    f.get.mockRejectedValueOnce(
      new BilledToolDiagnosticNotFoundError("missing"),
    );
    expect((await request(f.app).get(f.path)).status).toBe(404);
    f.get.mockRejectedValueOnce(new Error("Database unavailable"));
    expect((await request(f.app).get(f.path)).status).toBe(500);
    f.get.mockResolvedValueOnce(
      billedToolDiagnosticFixture("99999999-9999-4999-8999-999999999999"),
    );
    expect((await request(f.app).get(f.path)).status).toBe(500);
    f.get.mockResolvedValueOnce({
      ...f.diagnostic,
      dispatchPermissionGranted: true,
    } as never);
    expect((await request(f.app).get(f.path)).status).toBe(500);
    f.get.mockResolvedValueOnce({
      ...f.diagnostic,
      call: { ...f.diagnostic.call, id: f.diagnostic.call.connectionId },
    } as never);
    expect((await request(f.app).get(f.path)).status).toBe(500);
  });
});
