import { describe, expect, it, vi } from "vitest";
import express from "express";
import supertest from "supertest";
import { AppTweakCreditError } from "@lantern/db";
import { createLogger } from "@lantern/observability";
import { AppTweakCreditService } from "../src/apptweak-credit-service.js";
import { createPayloadCommandsRouter } from "../src/routes/payload-commands.js";
import { testOperatorCommands } from "./helpers/command-services.js";
import { classifyHttpError } from "../src/http-errors.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const input = {
  requestId: "credit-attestation",
  runId: "22222222-2222-4222-8222-222222222222",
  expectedSha256: "a".repeat(64),
  actualCredits: "25",
  sourceReference: "private billing reference",
  reason: "Private accounting note",
};

describe("AppTweak credit reconciliation service", () => {
  it.each([
    "apptweak.credit_application_not_found",
    "apptweak.credit_call_not_found",
  ])("classifies missing accounting scope as404 (%s)", (code) => {
    expect(classifyHttpError(new AppTweakCreditError(code))).toMatchObject({
      status: 404,
      eventType: "http.request.not_found",
      body: { error: code },
    });
  });
  it("relays trusted actor/scope and audits metadata without billing content", async () => {
    const reconcile = vi.fn().mockResolvedValue({
      runId: input.runId,
      requestId: input.requestId,
      actualCredits: "25",
      replayed: false,
    });
    const audit = vi.fn();
    const service = new AppTweakCreditService({ reconcile }, audit);
    expect(
      await service.reconcile(applicationId, input, "payload-user:1"),
    ).toMatchObject({ actualCredits: "25" });
    expect(reconcile).toHaveBeenCalledWith(
      applicationId,
      input,
      "payload-user:1",
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "apptweak.credits_reconciled",
        level: "warn",
        applicationId,
        actor: { kind: "human", id: "payload-user:1" },
      }),
    );
    expect(JSON.stringify(audit.mock.calls)).not.toContain(
      input.sourceReference,
    );
    expect(JSON.stringify(audit.mock.calls)).not.toContain(input.reason);
    await expect(
      service.reconcile(
        applicationId,
        { ...input, actorId: "forged" },
        "operator",
      ),
    ).rejects.toThrow();
    await expect(
      service.reconcile(
        applicationId,
        { ...input, requestId: `provider:${input.runId}` },
        "operator",
      ),
    ).rejects.toThrow();
    expect(reconcile).toHaveBeenCalledTimes(1);
  });
  it.each([
    new AppTweakCreditError("apptweak.credit_reconciliation_stale"),
    new Error("db unavailable"),
  ])("logs and propagates failed accounting (%s)", async (error) => {
    const audit = vi.fn();
    const service = new AppTweakCreditService(
      { reconcile: vi.fn().mockRejectedValue(error) },
      audit,
    );
    await expect(
      service.reconcile(applicationId, input, "operator"),
    ).rejects.toBe(error);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "apptweak.credit_reconciliation_failed",
        level: error instanceof AppTweakCreditError ? "warn" : "error",
      }),
    );
    if (error instanceof AppTweakCreditError)
      expect(classifyHttpError(error)).toMatchObject({ status: 409 });
  });
  it("does not mislabel a committed attestation when secondary audit fails", async () => {
    const reconcile = vi.fn().mockResolvedValue({
      runId: input.runId,
      requestId: input.requestId,
      actualCredits: "25",
      replayed: false,
    });
    const audit = vi.fn().mockRejectedValue(new Error("audit unavailable"));
    await expect(
      new AppTweakCreditService({ reconcile }, audit).reconcile(
        applicationId,
        input,
        "operator",
      ),
    ).rejects.toThrow("audit unavailable");
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledTimes(1);
  });
  it("requires the authenticated Payload relay before accounting mutation", async () => {
    const reconcile = vi.fn().mockResolvedValue({
      runId: input.runId,
      requestId: input.requestId,
      actualCredits: "25",
      replayed: false,
    });
    const app = express();
    app.use(express.json());
    const secret = "credit-command-secret-at-least-32-chars";
    app.use(
      "/commands",
      createPayloadCommandsRouter({
        secrets: [secret],
        serviceId: "payload-cms",
        commands: testOperatorCommands({
          appTweakCredits: new AppTweakCreditService({ reconcile }, vi.fn()),
        }),
        logger: createLogger({ service: "credit-test", level: "silent" }),
      }),
    );
    const body = {
      actor: { id: "payload-user:1" },
      command: { type: "apptweak.credits.reconcile", applicationId, input },
    };
    expect((await supertest(app).post("/commands").send(body)).status).toBe(
      401,
    );
    expect(reconcile).not.toHaveBeenCalled();
    const response = await supertest(app)
      .post("/commands")
      .set("authorization", `Bearer ${secret}`)
      .set("x-lantern-service-id", "payload-cms")
      .send(body);
    expect(response.status).toBe(200);
    expect(response.body.result.actualCredits).toBe("25");
    expect(reconcile).toHaveBeenCalledWith(
      applicationId,
      input,
      "payload-user:1",
    );
  });
});
