import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { Run } from "@lantern/company-model";
import type { AgentRunCoordinator } from "../src/coordinator.js";
import type { AgentRunStore } from "../src/store.js";
import {
  ScheduleDispatcher,
  type ScheduleOccurrenceStore,
} from "../src/schedule-dispatcher.js";
import { createLogger } from "@lantern/observability";

const occurrence = {
  applicationId: "11111111-1111-4111-8111-111111111111",
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  scheduleId: "77777777-7777-4777-8777-777777777777",
  scheduledAt: "2026-01-01T09:00:00.000Z",
  dueAt: "2026-01-01T09:00:00.000Z",
  attemptCount: 1,
  idempotencyKey:
    "schedule:77777777-7777-4777-8777-777777777777:2026-01-01T09:00:00.000Z",
  template: {
    role: "analyst",
    capability: "evidence.collect.pagespeed",
    recipient: "worker",
    input: { url: "https://example.test" },
    schemaRef: "urn:lantern:test",
    schemaHash: "a".repeat(64),
  },
} as const;

const run = {
  type: "run",
  schemaVersion: "1.0.0",
  traceId: randomUUID(),
  createdAt: "2026-09-01T00:00:00Z",
  causationId: null,
  correlationId: null,
  provenance: [],
  status: "running",
  startedAt: null,
  completedAt: null,
  createdBy: { kind: "service", id: "scheduler" },
  id: "22222222-2222-4222-8222-222222222222",
  companyId: occurrence.companyId,
  applicationId: occurrence.applicationId,
  role: occurrence.template.role,
  capability: occurrence.template.capability,
  input: occurrence.template.input,
  parentRunId: null,
} as Run;

function harness(existing: Run | null = null) {
  const markEnqueued = vi.fn().mockResolvedValue(undefined);
  const releaseClaim = vi.fn().mockResolvedValue(undefined);
  const schedules = {
    claimDue: vi.fn().mockResolvedValue([occurrence]),
    markEnqueued,
    releaseClaim,
  } satisfies ScheduleOccurrenceStore;
  const getRun = vi.fn().mockResolvedValue(existing);
  const runs = { getByIdempotency: getRun } as unknown as AgentRunStore;
  const createRun = vi.fn().mockResolvedValue(run);
  const coordinator = {
    create: createRun,
  } as unknown as AgentRunCoordinator;
  const dispatcher = new ScheduleDispatcher(
    schedules,
    runs,
    coordinator,
    createLogger({ service: "schedule-test", level: "silent" }),
    {
      owner: "worker-1",
      pollIntervalMs: 1_000,
      leaseDurationMs: 60_000,
      batchSize: 10,
    },
    () => new Date("2026-01-01T09:00:01.000Z"),
  );
  return {
    createRun,
    dispatcher,
    getRun,
    markEnqueued,
    releaseClaim,
    schedules,
  };
}

describe("ScheduleDispatcher", () => {
  it("creates and records one idempotent run for a claimed occurrence", async () => {
    const { createRun, dispatcher, markEnqueued } = harness();
    await expect(dispatcher.dispatchOnce()).resolves.toBe(1);
    expect(createRun).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId: occurrence.applicationId,
        idempotencyKey: occurrence.idempotencyKey,
      }),
    );
    expect(markEnqueued).toHaveBeenCalledWith(
      occurrence,
      "worker-1",
      run.id,
      expect.any(Date),
    );
  });

  it("reconciles an existing run after a crash without enqueueing another", async () => {
    const { createRun, dispatcher, markEnqueued } = harness(run);
    await expect(dispatcher.dispatchOnce()).resolves.toBe(1);
    expect(createRun).not.toHaveBeenCalled();
    expect(markEnqueued).toHaveBeenCalledOnce();
  });

  it("releases a lease and records no success when run creation fails", async () => {
    const { createRun, dispatcher, markEnqueued, releaseClaim } = harness();
    createRun.mockRejectedValueOnce(new Error("queue unavailable"));
    await expect(dispatcher.dispatchOnce()).resolves.toBe(0);
    expect(markEnqueued).not.toHaveBeenCalled();
    expect(releaseClaim).toHaveBeenCalledWith(
      occurrence,
      "worker-1",
      "queue unavailable",
      expect.any(Date),
    );
  });

  it("reconciles a run won by a concurrent idempotent creator", async () => {
    const { createRun, dispatcher, getRun, markEnqueued } = harness();
    getRun.mockResolvedValueOnce(null).mockResolvedValueOnce(run);
    createRun.mockRejectedValueOnce(new Error("unique violation"));
    await expect(dispatcher.dispatchOnce()).resolves.toBe(1);
    expect(markEnqueued).toHaveBeenCalledOnce();
  });

  it("rejects an idempotency collision with different run content", async () => {
    const { dispatcher, markEnqueued, releaseClaim } = harness({
      ...run,
      role: "different-role",
    });
    await expect(dispatcher.dispatchOnce()).resolves.toBe(0);
    expect(markEnqueued).not.toHaveBeenCalled();
    expect(releaseClaim).toHaveBeenCalledOnce();
  });

  it("returns zero when no schedule occurrence is due", async () => {
    const { dispatcher, schedules } = harness();
    vi.mocked(schedules.claimDue).mockResolvedValueOnce([]);
    await expect(dispatcher.dispatchOnce()).resolves.toBe(0);
  });

  it("runs a single non-overlapping poll loop and stops its next timer", async () => {
    vi.useFakeTimers();
    try {
      const { dispatcher, schedules } = harness();
      dispatcher.start();
      dispatcher.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(schedules.claimDue).toHaveBeenCalledOnce();
      await dispatcher.stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("logs a poll failure and keeps the recurring loop recoverable", async () => {
    vi.useFakeTimers();
    try {
      const { dispatcher, schedules } = harness();
      vi.mocked(schedules.claimDue).mockRejectedValueOnce(
        new Error("database unavailable"),
      );
      dispatcher.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(1);
      await dispatcher.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
