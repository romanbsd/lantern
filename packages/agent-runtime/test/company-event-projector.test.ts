import { describe, expect, it, vi } from "vitest";
import type { CompanyEvent } from "@lantern/db";
import { createLogger } from "@lantern/observability";
import { CompanyEventProjector } from "../src/index.js";

describe("CompanyEventProjector", () => {
  it("does not poll until at least one handler is registered", async () => {
    const store = {
      claimPending: vi.fn(async () => []),
      acknowledge: vi.fn<() => Promise<void>>(async () => undefined),
      reject: vi.fn<() => Promise<void>>(async () => undefined),
    };
    const projector = createProjector(store);

    await expect(projector.drain()).resolves.toBe(0);
    expect(store.claimPending).not.toHaveBeenCalled();
  });

  it("claims only registered event types and acknowledges successful delivery", async () => {
    const event = companyEvent();
    const store = {
      claimPending: vi.fn(async () => [event]),
      acknowledge: vi.fn<() => Promise<void>>(async () => undefined),
      reject: vi.fn<() => Promise<void>>(async () => undefined),
    };
    const handler = vi.fn(async () => undefined);
    const projector = new CompanyEventProjector(
      store,
      createLogger({ service: "test", level: "silent" }),
      {
        pollIntervalMs: 60_000,
        leaseDurationMs: 30_000,
        batchSize: 10,
        maxAttempts: 3,
      },
    );
    projector.register("external_action.succeeded", handler);

    await expect(projector.drain()).resolves.toBe(1);

    expect(store.claimPending).toHaveBeenCalledWith(
      expect.stringMatching(/^company-event-projector:/),
      ["external_action.succeeded"],
      10,
      30_000,
    );
    expect(handler).toHaveBeenCalledWith(event);
    expect(store.acknowledge).toHaveBeenCalledOnce();
    expect(store.reject).not.toHaveBeenCalled();
  });

  it("records handler failure for durable retry", async () => {
    const event = companyEvent();
    const store = {
      claimPending: vi.fn(async () => [event]),
      acknowledge: vi.fn<() => Promise<void>>(async () => undefined),
      reject: vi.fn<() => Promise<void>>(async () => undefined),
    };
    const projector = new CompanyEventProjector(
      store,
      createLogger({ service: "test", level: "silent" }),
      {
        pollIntervalMs: 60_000,
        leaseDurationMs: 30_000,
        batchSize: 10,
        maxAttempts: 3,
      },
    );
    projector.register("external_action.succeeded", async () => {
      throw new Error("transport offline");
    });

    await projector.drain();

    expect(store.reject).toHaveBeenCalledWith(
      event.id,
      expect.stringMatching(/^company-event-projector:/),
      "transport offline",
      3,
      1_000,
    );
    expect(store.acknowledge).not.toHaveBeenCalled();
  });

  it("runs every handler before acknowledging and manages its poll timer", async () => {
    vi.useFakeTimers();
    const event = companyEvent();
    const store = {
      claimPending: vi.fn(async () => [event]),
      acknowledge: vi.fn<() => Promise<void>>(async () => undefined),
      reject: vi.fn<() => Promise<void>>(async () => undefined),
    };
    const first = vi.fn(async () => undefined);
    const second = vi.fn(async () => undefined);
    const projector = createProjector(store);
    projector.register(event.eventType, first);
    projector.register(event.eventType, second);

    try {
      projector.start();
      await projector.drain();
      projector.stop();
    } finally {
      vi.useRealTimers();
    }

    expect(first).toHaveBeenCalledWith(event);
    expect(second).toHaveBeenCalledWith(event);
    expect(store.acknowledge).toHaveBeenCalledOnce();
  });
});

function createProjector(store: {
  claimPending: ReturnType<typeof vi.fn<() => Promise<CompanyEvent[]>>>;
  acknowledge: ReturnType<typeof vi.fn<() => Promise<void>>>;
  reject: ReturnType<typeof vi.fn<() => Promise<void>>>;
}) {
  return new CompanyEventProjector(
    store,
    createLogger({ service: "test", level: "silent" }),
    {
      pollIntervalMs: 60_000,
      leaseDurationMs: 30_000,
      batchSize: 10,
      maxAttempts: 3,
    },
  );
}

function companyEvent(): CompanyEvent {
  return {
    id: "88888888-8888-4888-8888-888888888888",
    companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    applicationId: "11111111-1111-4111-8111-111111111111",
    runId: "22222222-2222-4222-8222-222222222222",
    eventType: "external_action.succeeded",
    aggregateType: "external_action",
    aggregateId: "66666666-6666-4666-8666-666666666666",
    idempotencyKey: "action:succeeded:1",
    payload: {},
    occurredAt: "2026-09-02T12:00:00Z",
    publishedAt: null,
    publishAttemptCount: 0,
    lastError: null,
  };
}
