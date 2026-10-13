import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  holdNativeCompletedResult,
  validateNativeQueueWorkerConfig,
  NativeResultHoldMilliseconds,
  NativeResultLeaseSeconds,
} from "../eve-native-queue-worker.mjs";
import { assertNativeLateCancellation } from "../eve-native-queue-drill.mjs";
import { assertRestartEvidence } from "../eve-restart-drill.mjs";
import { isNonRetryableAgentError } from "../../packages/agent-runtime/dist/index.js";

describe("native result-release barrier", () => {
  it("validates the exact private run identity and keeps hold shorter than lease", () => {
    const config = {
      baseUrl: "http://127.0.0.1:20200",
      credentials: { username: "fixture", password: "private" },
    };
    const env = {
      DATABASE_URL:
        "postgres://lantern_native:fixture@127.0.0.1/lantern_native_test",
      LANTERN_NATIVE_FIXTURE_NONCE: "owned",
    };
    expect(() =>
      validateNativeQueueWorkerConfig(
        { ...config, holdResultRunId: "11111111-1111-4111-8111-111111111111" },
        env,
      ),
    ).not.toThrow();
    for (const holdResultRunId of ["", "not-a-uuid", 42, null])
      expect(() =>
        validateNativeQueueWorkerConfig({ ...config, holdResultRunId }, env),
      ).toThrow("Invalid private native worker configuration");
    expect(NativeResultHoldMilliseconds).toBeGreaterThan(0);
    expect(NativeResultHoldMilliseconds).toBeLessThan(
      NativeResultLeaseSeconds * 1000,
    );
  });
  it("refuses empty, whitespace-only, malformed and foreign effects after denial", () => {
    const events = [
      { type: "session.waiting" },
      {
        type: "message.completed",
        data: { message: "Lantern restart fixture completed" },
      },
    ];
    for (const text of [
      "",
      " \n\t",
      "{}",
      JSON.stringify({ applicationId: "foreign", sessionId: "original" }),
    ]) {
      expect(() =>
        assertRestartEvidence({
          applicationId: "owned",
          sessionId: "original",
          events,
          effects: text
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line): unknown => JSON.parse(line) as unknown),
        }),
      ).toThrow();
    }
  });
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
    const timeout = await holdNativeCompletedResult("owned", channel, 5).catch(
      (error: unknown) => error,
    );
    expect(isNonRetryableAgentError(timeout)).toBe(true);
    expect(timeout).toMatchObject({
      cause: { message: expect.stringContaining("Timed out") },
    });
    expect(channel.listenerCount("message")).toBe(0);
    channel.send.mockImplementation(() => {
      throw new Error("IPC failed");
    });
    const failure = await holdNativeCompletedResult("owned", channel).catch(
      (error: unknown) => error,
    );
    expect(isNonRetryableAgentError(failure)).toBe(true);
    expect(failure).toMatchObject({ cause: { message: "IPC failed" } });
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
