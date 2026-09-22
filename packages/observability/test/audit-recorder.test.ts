import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAuditRecorder,
  withLogContext,
  type AuditSink,
  type LanternLogger,
} from "../src/index.js";

describe("createAuditRecorder", () => {
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as LanternLogger;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("binds service and request context, logs, then persists", async () => {
    const record = vi.fn<AuditSink["record"]>(async () => undefined);
    const recorder = createAuditRecorder({
      audit: { record },
      logger,
      service: "lantern-server",
    });

    await withLogContext(
      {
        companyId: "company-1",
        applicationId: "application-1",
        actorKind: "human",
        actorId: "operator-1",
        requestId: "request-1",
      },
      () =>
        recorder({
          eventType: "budget.reserved",
          message: "Application budget was reserved",
          metadata: { amountMicros: "1000" },
        }),
    );

    expect(logger.info).toHaveBeenCalledWith(
      {
        eventType: "budget.reserved",
        companyId: "company-1",
        applicationId: "application-1",
        actor: { kind: "human", id: "operator-1" },
        requestId: "request-1",
        amountMicros: "1000",
      },
      "Application budget was reserved",
    );
    expect(record).toHaveBeenCalledWith({
      eventType: "budget.reserved",
      service: "lantern-server",
      message: "Application budget was reserved",
      companyId: "company-1",
      applicationId: "application-1",
      actor: { kind: "human", id: "operator-1" },
      requestId: "request-1",
      metadata: { amountMicros: "1000" },
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("preserves explicit event scope over ambient context", async () => {
    const record = vi.fn<AuditSink["record"]>(async () => undefined);
    const recorder = createAuditRecorder({
      audit: { record },
      logger,
      service: "lantern-worker",
    });
    await withLogContext(
      { applicationId: "ambient", actorKind: "human", actorId: "operator" },
      () =>
        recorder({
          eventType: "run.started",
          message: "Run started",
          applicationId: "explicit",
          actor: { kind: "agent", id: "researcher" },
        }),
    );
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId: "explicit",
        actor: { kind: "agent", id: "researcher" },
      }),
      "Run started",
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId: "explicit",
        actor: { kind: "agent", id: "researcher" },
      }),
    );
  });

  it("emits warn-level operational logs for warn audit events", async () => {
    const record = vi.fn<AuditSink["record"]>(async () => undefined);
    const recorder = createAuditRecorder({
      audit: { record },
      logger,
      service: "lantern-server",
    });
    await recorder({
      eventType: "capability_autonomy.capability_killed",
      level: "warn",
      message: "Capability autonomy policy command applied",
      applicationId: "application-1",
      actor: { kind: "human", id: "operator-1" },
      metadata: { capability: "paid_media.collect", killed: true },
    });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "capability_autonomy.capability_killed",
        capability: "paid_media.collect",
        killed: true,
      }),
      "Capability autonomy policy command applied",
    );
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("logs audit failures without rethrowing", async () => {
    const record = vi.fn<AuditSink["record"]>(async () => {
      throw new Error("database unavailable");
    });
    const recorder = createAuditRecorder({
      audit: { record },
      logger,
      service: "lantern-server",
    });
    await expect(
      recorder({
        eventType: "budget.reserved",
        message: "Application budget was reserved",
      }),
    ).resolves.toBeUndefined();
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "budget.reserved" }),
      "Application budget was reserved",
    );
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "audit.write_failed" }),
      expect.stringContaining("persist audit event"),
    );
  });

  it("still logs when no audit sink is configured", async () => {
    const recorder = createAuditRecorder({
      audit: undefined,
      logger,
      service: "lantern-server",
    });
    await expect(
      recorder({
        eventType: "budget.reserved",
        message: "Application budget was reserved",
        applicationId: "application-1",
      }),
    ).resolves.toBeUndefined();
    expect(logger.info).toHaveBeenCalledWith(
      {
        eventType: "budget.reserved",
        applicationId: "application-1",
      },
      "Application budget was reserved",
    );
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("redacts sensitive metadata keys before logging", async () => {
    const record = vi.fn<AuditSink["record"]>(async () => undefined);
    const recorder = createAuditRecorder({
      audit: { record },
      logger,
      service: "lantern-server",
    });
    await recorder({
      eventType: "integration.connected",
      message: "Integration connected",
      metadata: { apiKey: "super-secret", provider: "adport" },
    });
    expect(logger.info).toHaveBeenCalledWith(
      {
        eventType: "integration.connected",
        apiKey: "[REDACTED]",
        provider: "adport",
      },
      "Integration connected",
    );
  });
});
