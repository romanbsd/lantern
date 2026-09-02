import { describe, expect, it, vi } from "vitest";
import {
  installProcessLifecycle,
  runCleanupSteps,
  type LanternLogger,
  type ProcessEventTarget,
} from "../src/index.js";

function fakeLogger() {
  return {
    error: vi.fn(),
    fatal: vi.fn(),
  } as unknown as LanternLogger;
}

describe("runCleanupSteps", () => {
  it("runs every cleanup and reports each failure", async () => {
    const logger = fakeLogger();
    const completed = vi.fn();
    const failureCount = await runCleanupSteps(logger, [
      {
        eventType: "queue.stop_failed",
        message: "Queue failed",
        run: async () => {
          throw new Error("queue unavailable");
        },
      },
      {
        eventType: "database.close_failed",
        message: "Database failed",
        run: async () => {
          completed();
        },
      },
    ]);
    expect(failureCount).toBe(1);
    expect(completed).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "queue.stop_failed" }),
      "Queue failed",
    );
  });
});

describe("installProcessLifecycle", () => {
  it("wires signals and fatal failures to shutdown with one forced exit", () => {
    const listeners = new Map<string, (error?: unknown) => void>();
    const target: ProcessEventTarget = {
      once: (event, listener) => listeners.set(event, listener),
    };
    const logger = fakeLogger();
    const shutdown = vi.fn(async () => undefined);
    const scheduled: Array<() => void> = [];
    const exitSpy = vi.fn();
    const exit = (code: number): never => {
      exitSpy(code);
      throw new Error("exit called");
    };
    installProcessLifecycle({
      logger,
      serviceName: "test service",
      shutdown,
      target,
      schedule: (callback) => {
        scheduled.push(callback);
        return { unref: () => undefined };
      },
      exit,
    });

    listeners.get("SIGTERM")?.();
    expect(shutdown).toHaveBeenCalledWith("SIGTERM");

    listeners.get("uncaughtException")?.(new Error("boom"));
    listeners.get("unhandledRejection")?.("rejected");
    expect(target.exitCode).toBe(1);
    expect(shutdown).toHaveBeenCalledWith("uncaughtException");
    expect(shutdown).toHaveBeenCalledWith("unhandledRejection");
    expect(scheduled).toHaveLength(1);
    expect(() => scheduled[0]?.()).toThrow("exit called");
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});
