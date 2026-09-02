import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAuditRecorder,
  withLogContext,
  type AuditSink,
  type LanternLogger,
} from "../src/index.js";

describe("createAuditRecorder", () => {
  const logger = {
    error: vi.fn(),
  } as unknown as LanternLogger;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("binds service and request context before persisting", async () => {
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
        }),
    );

    expect(record).toHaveBeenCalledWith({
      eventType: "budget.reserved",
      service: "lantern-server",
      message: "Application budget was reserved",
      companyId: "company-1",
      applicationId: "application-1",
      actor: { kind: "human", id: "operator-1" },
      requestId: "request-1",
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
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId: "explicit",
        actor: { kind: "agent", id: "researcher" },
      }),
    );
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
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "audit.write_failed" }),
      expect.stringContaining("persist audit event"),
    );
  });

  it("is a no-op when no audit sink is configured", async () => {
    const recorder = createAuditRecorder({
      audit: undefined,
      logger,
      service: "lantern-server",
    });
    await expect(
      recorder({
        eventType: "budget.reserved",
        message: "Application budget was reserved",
      }),
    ).resolves.toBeUndefined();
    expect(logger.error).not.toHaveBeenCalled();
  });
});
