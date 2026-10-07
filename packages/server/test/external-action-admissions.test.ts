import express from "express";
import request from "supertest";
import { describe, it, expect, vi } from "vitest";
import { ExternalActionAdmissionNotFoundError } from "@lantern/db";
import { externalActionAdmissionHistoryFixture } from "../../../test-support/external-action-admission-fixture.js";
import { externalActionTriageFixture } from "../../../test-support/external-action-triage-fixture.js";
import { createExternalActionAdmissionsRouter } from "../src/routes/external-action-admissions.js";
import { requireOperator } from "../src/http.js";
import { classifyHttpError } from "../src/http-errors.js";

function fixture(authenticated = true) {
  const history = externalActionAdmissionHistoryFixture();
  const list = vi.fn(async () => history);
  const triage = externalActionTriageFixture(
    history.applicationId,
    history.items[0]!.currentAction.id,
  );
  const diagnose = vi.fn(async () => triage);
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
    "/api/applications/:applicationId/external-action-admissions",
    createExternalActionAdmissionsRouter({ list, diagnose }),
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
    triage,
    diagnose,
    path: `/api/applications/${history.applicationId}/external-action-admissions`,
  };
}
describe("Mastodon admission history API", () => {
  it("authenticates and scopes action triage with no mutation methods", async () => {
    const denied = fixture(false);
    expect(
      (
        await request(denied.app).get(
          `${denied.path}/actions/${denied.triage.currentAction.id}/triage`,
        )
      ).status,
    ).toBe(401);
    expect(denied.diagnose).not.toHaveBeenCalled();
    const f = fixture();
    const path = `${f.path}/actions/${f.triage.currentAction.id}/triage`;
    const r = await request(f.app).get(path);
    expect(r.status).toBe(200);
    expect(r.body).toEqual(f.triage);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(f.diagnose).toHaveBeenCalledExactlyOnceWith(
      f.history.applicationId,
      f.triage.currentAction.id,
    );
    expect((await request(f.app).get(path).query({ retry: true })).status).toBe(
      400,
    );
    expect(
      (await request(f.app).get(path.replace(f.triage.currentAction.id, "bad")))
        .status,
    ).toBe(400);
    expect((await request(f.app).post(path)).status).toBe(404);
    expect(f.diagnose).toHaveBeenCalledOnce();
  });
  it("rejects absent, failed, hidden and inconsistent triage responses", async () => {
    const f = fixture();
    const path = `${f.path}/actions/${f.triage.currentAction.id}/triage`;
    f.diagnose.mockRejectedValueOnce(
      new ExternalActionAdmissionNotFoundError("missing"),
    );
    expect((await request(f.app).get(path)).status).toBe(404);
    f.diagnose.mockRejectedValueOnce(new Error("offline"));
    expect((await request(f.app).get(path)).status).toBe(500);
    for (const raw of [
      externalActionTriageFixture(),
      { ...f.triage, classification: "no_recorded_failure" },
      {
        ...f.triage,
        currentAction: {
          ...f.triage.currentAction,
          response: "private-provider-body",
        },
      },
    ]) {
      f.diagnose.mockResolvedValueOnce(raw as typeof f.triage);
      const r = await request(f.app).get(path);
      expect(r.status).toBe(500);
      expect(JSON.stringify(r.body)).not.toContain("private-provider-body");
    }
  });
  it("authenticates before read, forwards scoped bounded filters and has no mutation method", async () => {
    const denied = fixture(false);
    expect((await request(denied.app).get(denied.path)).status).toBe(401);
    expect(denied.list).not.toHaveBeenCalled();
    const f = fixture();
    const actionId = f.history.items[0]!.admission.actionId;
    const r = await request(f.app)
      .get(f.path)
      .query({ actionId, decision: "refused", limit: 1 });
    expect(r.status).toBe(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.body).toEqual(f.history);
    expect(f.list).toHaveBeenCalledExactlyOnceWith(f.history.applicationId, {
      actionId,
      decision: "refused",
      limit: 1,
    });
    expect(
      (await request(f.app).post(f.path).send({ dispatch: true })).status,
    ).toBe(404);
    expect(f.list).toHaveBeenCalledOnce();
  });
  it.each([
    { limit: 101 },
    { cursor: "bad" },
    { decision: "deny" },
    { applicationId: "injected" },
    { actionId: ["a", "b"] },
  ])("rejects caller-invalid query %j without read", async (query) => {
    const f = fixture();
    expect((await request(f.app).get(f.path).query(query)).status).toBe(400);
    expect(f.list).not.toHaveBeenCalled();
  });
  it("maps scoped absence to 404 but persistence and port corruption to 500", async () => {
    const f = fixture();
    f.list.mockRejectedValueOnce(
      new ExternalActionAdmissionNotFoundError("foreign cursor"),
    );
    expect((await request(f.app).get(f.path)).status).toBe(404);
    f.list.mockRejectedValueOnce(new Error("offline"));
    expect((await request(f.app).get(f.path)).status).toBe(500);
    f.list.mockResolvedValueOnce(
      externalActionAdmissionHistoryFixture(
        "99999999-9999-4999-8999-999999999999",
      ),
    );
    expect((await request(f.app).get(f.path)).status).toBe(500);
    expect(
      (await request(f.app).get(f.path).query({ decision: "allowed" })).status,
    ).toBe(500);
    f.list.mockResolvedValueOnce(
      Object.assign({}, f.history, {
        items: [
          {
            ...f.history.items[0]!,
            currentAction: {
              ...f.history.items[0]!.currentAction,
              response: "private-provider-body",
            },
          },
        ],
      }),
    );
    const bad = await request(f.app).get(f.path);
    expect(bad.status).toBe(500);
    expect(JSON.stringify(bad.body)).not.toContain("private-provider-body");
  });
});
