import express from "express";
import supertest from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { LanternAuth } from "../src/auth.js";
import { createAccountUsageRouter } from "../src/routes/account-usage.js";
import type { AccountUsageService } from "../src/account-usage-service.js";
import { AccountUsageQueryError } from "../src/account-usage-service.js";

function harness(session: unknown, requireEmailVerification = false) {
  const getSession = vi.fn().mockResolvedValue(session);
  const auth = {
    options: { emailAndPassword: { requireEmailVerification } },
    api: { getSession },
  } as unknown as LanternAuth;
  const serviceMock = { getUsage: vi.fn() };
  const service = serviceMock as unknown as AccountUsageService;
  const app = express();
  app.use("/api/account/usage", createAccountUsageRouter({ auth, service }));
  return { app, getSession, service: serviceMock };
}

describe("account usage route", () => {
  it("refuses an old unverified cookie before reading private usage", async () => {
    const { app, service } = harness(
      {
        session: { id: "old-session", userId: "opaque-customer" },
        user: {
          id: "opaque-customer",
          email: "private@example.invalid",
          emailVerified: false,
        },
      },
      true,
    );
    await supertest(app)
      .get("/api/account/usage")
      .set("cookie", "session=old")
      .expect(401);
    expect(service.getUsage).not.toHaveBeenCalled();
  });
  it("requires a Better Auth identity and passes only its user id to the service", async () => {
    const { app, getSession, service } = harness({
      user: { id: "opaque-customer", email: "private@example.invalid" },
      session: { id: "session-1" },
    });
    service.getUsage.mockResolvedValue({ schemaVersion: "1.0.0" });
    const response = await supertest(app)
      .get("/api/account/usage")
      .set("cookie", "session=opaque")
      .expect(200);
    expect(getSession).toHaveBeenCalledOnce();
    expect(service.getUsage).toHaveBeenCalledWith("opaque-customer", {});
    expect(response.body).toEqual({ schemaVersion: "1.0.0" });
  });

  it("rejects unauthenticated requests and strict extra scope parameters", async () => {
    const unauthenticated = harness(null);
    await supertest(unauthenticated.app).get("/api/account/usage").expect(401);
    expect(unauthenticated.service.getUsage).not.toHaveBeenCalled();

    const authenticated = harness({
      session: { id: "session-1", userId: "opaque-customer" },
      user: {
        id: "opaque-customer",
        email: "customer@example.invalid",
        name: "Customer",
      },
    });
    authenticated.service.getUsage.mockRejectedValue(
      new AccountUsageQueryError("Invalid account usage query"),
    );
    await supertest(authenticated.app)
      .get("/api/account/usage?companyId=foreign")
      .expect(400);
    expect(authenticated.service.getUsage).toHaveBeenCalledWith(
      "opaque-customer",
      {
        companyId: "foreign",
      },
    );
  });

  it("fails closed when Better Auth is unavailable", async () => {
    const serviceMock = { getUsage: vi.fn() };
    const service = serviceMock as unknown as AccountUsageService;
    const app = express();
    app.use("/api/account/usage", createAccountUsageRouter({ service }));
    await supertest(app).get("/api/account/usage").expect(503);
    expect(serviceMock.getUsage).not.toHaveBeenCalled();
  });
});
