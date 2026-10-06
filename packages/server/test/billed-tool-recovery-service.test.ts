import { describe, expect, it, vi } from "vitest";
import {
  BilledToolRecoveryPreviewSchema,
  BilledToolRecoveryReceiptSchema,
} from "@lantern/contracts";
import {
  BilledToolCallStateError,
  BilledToolCallNotFoundError,
} from "@lantern/db";
import { BilledToolRecoveryService } from "../src/billed-tool-recovery-service.js";
import express from "express";
import supertest from "supertest";
import { createLogger } from "@lantern/observability";
import { createPayloadCommandsRouter } from "../src/routes/payload-commands.js";
import { testOperatorCommands } from "./helpers/command-services.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const billedToolCallId = "22222222-2222-4222-8222-222222222222";
const reservationId = "33333333-3333-4333-8333-333333333333";
const requestId = "44444444-4444-4444-8444-444444444444";
const snapshotSha256 = "a".repeat(64);
const request = {
  billedToolCallId,
  requestId,
  expectedSnapshotSha256: snapshotSha256,
  reason: "Unused funds",
  confirmed: true,
};
const preview = BilledToolRecoveryPreviewSchema.parse({
  applicationId,
  billedToolCallId,
  reservationId,
  callState: "authorized",
  estimatedCostMicros: "600",
  eligible: true,
  reasons: [],
  snapshotSha256,
  dispatchPermissionGranted: false,
});
const receipt = BilledToolRecoveryReceiptSchema.parse({
  applicationId,
  billedToolCallId,
  reservationId,
  requestId,
  actorId: "operator",
  reason: request.reason,
  releasedEstimateMicros: "600",
  snapshotSha256,
  releasedAt: "2026-10-06T00:00:00.000Z",
  callState: "released",
  reservationStatus: "released",
  dispatchPermissionGranted: false,
});

describe("operator recovery service", () => {
  it("does not mislabel an already committed recovery as failed when secondary audit throws", async () => {
    const store = {
      preview: vi.fn(),
      release: vi.fn().mockResolvedValue(receipt),
    };
    const fault = new Error("Operational logger unavailable");
    const audit = vi.fn().mockRejectedValueOnce(fault);
    const service = new BilledToolRecoveryService(store, audit);
    await expect(
      service.release(applicationId, request, "operator"),
    ).rejects.toBe(fault);
    expect(store.release).toHaveBeenCalledOnce();
    expect(audit).toHaveBeenCalledOnce();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "billed_tool.recovery_released" }),
    );
    expect(await service.release(applicationId, request, "operator")).toEqual(
      receipt,
    );
  });
  it("exposes both commands only through the authenticated Payload relay", async () => {
    const store = {
      preview: vi.fn().mockResolvedValue(preview),
      release: vi.fn().mockResolvedValue(receipt),
    };
    const service = new BilledToolRecoveryService(store, vi.fn());
    const secret = "recovery-command-secret-at-least-32-chars";
    const app = express();
    app.use(express.json());
    app.use(
      "/commands",
      createPayloadCommandsRouter({
        secrets: [secret],
        serviceId: "payload-cms",
        commands: testOperatorCommands({ billedToolRecovery: service }),
        logger: createLogger({ service: "recovery-test", level: "silent" }),
      }),
    );
    const body = {
      actor: { id: "operator" },
      command: {
        type: "billed_tool.recovery.release",
        applicationId,
        input: request,
      },
    };
    expect((await supertest(app).post("/commands").send(body)).status).toBe(
      401,
    );
    expect(store.release).not.toHaveBeenCalled();
    const response = await supertest(app)
      .post("/commands")
      .set("authorization", `Bearer ${secret}`)
      .set("x-lantern-service-id", "payload-cms")
      .send(body);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ result: receipt });
    expect(store.release).toHaveBeenCalledWith(
      applicationId,
      request,
      "operator",
    );
    const read = await supertest(app)
      .post("/commands")
      .set("authorization", `Bearer ${secret}`)
      .set("x-lantern-service-id", "payload-cms")
      .send({
        actor: { id: "operator" },
        command: {
          type: "billed_tool.recovery.preview",
          applicationId,
          input: { billedToolCallId },
        },
      });
    expect(read.status).toBe(200);
    expect(read.body).toEqual({ result: preview });
    expect(store.release).toHaveBeenCalledTimes(1);
  });
  it("relays validated scope and authenticated actor to the transactional seam and records safe audit metadata", async () => {
    const store = {
      preview: vi.fn().mockResolvedValue(preview),
      release: vi.fn().mockResolvedValue(receipt),
    };
    const audit = vi.fn();
    const service = new BilledToolRecoveryService(store, audit);
    expect(
      await service.preview(applicationId, { billedToolCallId }, "operator"),
    ).toEqual(preview);
    expect(store.release).not.toHaveBeenCalled();
    expect(await service.release(applicationId, request, "operator")).toEqual(
      receipt,
    );
    expect(store.release).toHaveBeenCalledWith(
      applicationId,
      request,
      "operator",
    );
    expect(audit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        eventType: "billed_tool.recovery_released",
        applicationId,
        requestId,
        actor: { kind: "human", id: "operator" },
      }),
    );
    expect(JSON.stringify(audit.mock.calls)).not.toContain(request.reason);
  });
  it("refuses unconfirmed/forged inputs before mutation and logs rejected or unexpected failures", async () => {
    const store = { preview: vi.fn(), release: vi.fn() };
    const audit = vi.fn();
    const service = new BilledToolRecoveryService(store, audit);
    await expect(
      service.release(
        applicationId,
        { ...request, confirmed: false },
        "operator",
      ),
    ).rejects.toThrow();
    await expect(
      service.release(
        applicationId,
        { ...request, actorId: "forged" },
        "operator",
      ),
    ).rejects.toThrow();
    expect(store.release).not.toHaveBeenCalled();
    for (const [error, level] of [
      [new BilledToolCallStateError("executing"), "warn"],
      [new BilledToolCallNotFoundError("foreign application"), "warn"],
      [new Error("database unavailable"), "error"],
    ] as const) {
      store.release.mockRejectedValueOnce(error);
      await expect(
        service.release(applicationId, request, "operator"),
      ).rejects.toBe(error);
      expect(audit).toHaveBeenLastCalledWith(
        expect.objectContaining({
          eventType: "billed_tool.recovery_failed",
          level,
          applicationId,
          requestId,
        }),
      );
    }
  });
});
