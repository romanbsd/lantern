import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { holdNativeCompletedResult } from "../eve-native-queue-worker.mjs";
import { assertNativeLateCancellation } from "../eve-native-queue-drill.mjs";

describe("native result-release barrier", () => {
  it("only releases the original run and removes its listener", async () => {
    const channel = Object.assign(new EventEmitter(), { send: vi.fn() });
    const waiting = holdNativeCompletedResult("owned", channel);
    let released = false;
    void waiting.then(() => {
      released = true;
    });
    channel.emit("message", { releaseResult: "foreign" });
    await Promise.resolve();
    expect(released).toBe(false);
    expect(channel.send).toHaveBeenCalledWith({ resultReady: "owned" });
    channel.emit("message", { releaseResult: "owned" });
    await waiting;
    expect(channel.listenerCount("message")).toBe(0);
  });
  it("fails timeout/send errors with listener cleanup", async () => {
    const channel = Object.assign(new EventEmitter(), { send: vi.fn() });
    await expect(
      holdNativeCompletedResult("owned", channel, 5),
    ).rejects.toThrow("Timed out");
    expect(channel.listenerCount("message")).toBe(0);
    channel.send.mockImplementation(() => {
      throw new Error("IPC failed");
    });
    await expect(holdNativeCompletedResult("owned", channel)).rejects.toThrow(
      "IPC failed",
    );
    expect(channel.listenerCount("message")).toBe(0);
    await expect(holdNativeCompletedResult("", channel)).rejects.toThrow(
      "Explicit barrier run",
    );
  });
});

function proof() {
  return {
    run: {
      id: "run",
      applicationId: "app",
      status: "cancelled",
      output: {
        output: "Lantern restart fixture completed",
        sessionId: "session",
      },
    },
    binding: {
      runId: "run",
      applicationId: "app",
      status: "completed",
      sessionId: "session",
      usage: { inputTokens: 10, outputTokens: 4 },
    },
    results: [
      {
        payload: {
          cancelledAfterExecution: true,
          output: {
            output: "Lantern restart fixture completed",
            sessionId: "session",
          },
        },
      },
    ],
    reservations: [{ status: "settled", actual_cost_micros: "14" }],
    audits: [{ event_type: "run.cancelled_after_execution" }],
    sessionId: "session",
    queueState: "cancelled",
  };
}
it("requires retained output/accounting/result/audit without terminal revival", () => {
  expect(() => assertNativeLateCancellation(proof())).not.toThrow();
  for (const mutation of [
    { run: { ...proof().run, status: "completed" } },
    { binding: { ...proof().binding, applicationId: "foreign" } },
    { results: [] },
    { reservations: [{ status: "reserved", actual_cost_micros: "14" }] },
    { reservations: [{ status: "settled", actual_cost_micros: "28" }] },
    { audits: [] },
    { queueState: "retry" },
  ])
    expect(() =>
      assertNativeLateCancellation({ ...proof(), ...mutation }),
    ).toThrow("evidence incomplete");
});
