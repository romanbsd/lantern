import { describe, expect, it, vi } from "vitest";
import {
  finishNativeQueueWorker,
  validateNativeQueueWorkerConfig,
} from "../eve-native-queue-worker.mjs";
import {
  assertNativeQueueRecovery,
  runNativeQueueDrill,
} from "../eve-native-queue-drill.mjs";

function evidence() {
  return {
    job: {
      id: "original",
      data: { runId: "original" },
      state: "completed",
      retry_count: 1,
    },
    runId: "original",
    commandCount: 1,
    attempts: 2,
    originalPid: 100,
    replacementPid: 101,
    killed: { signal: "SIGKILL" },
    cost: "1250",
  };
}

describe("native queue proof refuses surrogate success", () => {
  it("requires original job, one redelivery, independent processes and actual synthetic settlement", () => {
    expect(() => assertNativeQueueRecovery(evidence())).not.toThrow();
    for (const mutation of [
      { job: { ...evidence().job, id: "replacement-job" } },
      { job: { ...evidence().job, data: { runId: "foreign" } } },
      { job: { ...evidence().job, state: "active" } },
      { job: { ...evidence().job, retry_count: 0 } },
      { job: { ...evidence().job, retry_count: 2 } },
      { commandCount: 2 },
      { attempts: 1 },
      { attempts: 3 },
      { replacementPid: 100 },
      { replacementPid: undefined },
      { killed: { signal: "SIGTERM" } },
      { cost: "0" },
      { cost: "NaN" },
    ])
      expect(() =>
        assertNativeQueueRecovery({ ...evidence(), ...mutation }),
      ).toThrow("evidence incomplete");
  });
  it("refuses the developer host before opening PostgreSQL", async () => {
    if (process.platform !== "linux")
      await expect(runNativeQueueDrill()).rejects.toThrow("disposable Ubuntu");
  });
});

describe("native worker private configuration and cleanup", () => {
  const env = {
    DATABASE_URL:
      "postgres://lantern_native:fixture@127.0.0.1:5432/lantern_native_test",
    LANTERN_NATIVE_FIXTURE_NONCE: "owned",
  };
  const config = {
    baseUrl: "http://127.0.0.1:20200",
    credentials: { username: "fixture", password: "private" },
  };
  it("refuses missing database or malformed IPC before opening a pool", () => {
    expect(() => validateNativeQueueWorkerConfig(config, env)).not.toThrow();
    expect(() => validateNativeQueueWorkerConfig({}, env)).toThrow(
      "Invalid private native worker configuration",
    );
    expect(() =>
      validateNativeQueueWorkerConfig(config, {
        ...env,
        DATABASE_URL: "unparseable",
      }),
    ).toThrow("Invalid private native worker configuration");
    for (const database of [
      undefined,
      "",
      "postgres://lantern_native:fixture@remote/lantern_native_test",
      "postgres://other:fixture@127.0.0.1/lantern_native_test",
      "postgres://lantern_native:fixture@127.0.0.1/production",
      `${env.DATABASE_URL}?host=remote`,
    ])
      expect(() =>
        validateNativeQueueWorkerConfig(config, {
          ...env,
          DATABASE_URL: database,
        }),
      ).toThrow();
    expect(() =>
      validateNativeQueueWorkerConfig(config, {
        ...env,
        LANTERN_NATIVE_FIXTURE_NONCE: "",
      }),
    ).toThrow();
    for (const payload of [
      null,
      {},
      { ...config, baseUrl: "https://remote:443" },
      { ...config, baseUrl: "http://127.0.0.1:20200?proxy=1" },
      { ...config, credentials: {} },
      { ...config, credentials: { username: "fixture", password: "" } },
      {
        ...config,
        credentials: { username: "fixture", password: "line\nbreak" },
      },
    ])
      expect(() => validateNativeQueueWorkerConfig(payload, env)).toThrow();
  });
  it("preserves the startup fault while closing both runtime and pool", async () => {
    const primary = new Error("startup"),
      stop = new Error("stop"),
      end = new Error("pool");
    const runtime = { stop: vi.fn().mockRejectedValue(stop) },
      sql = { end: vi.fn().mockRejectedValue(end) };
    await expect(
      finishNativeQueueWorker(runtime, sql, primary),
    ).rejects.toMatchObject({ cause: primary, errors: [primary, stop, end] });
    expect(sql.end).toHaveBeenCalledOnce();
    await expect(
      finishNativeQueueWorker(
        undefined,
        { end: vi.fn().mockResolvedValue(undefined) },
        primary,
      ),
    ).rejects.toBe(primary);
  });
  it("closes the pool after a normal stop and rejects cleanup-only faults", async () => {
    const order: string[] = [];
    await finishNativeQueueWorker(
      {
        stop: async () => {
          order.push("runtime");
        },
      },
      {
        end: async () => {
          order.push("database");
        },
      },
    );
    expect(order).toEqual(["runtime", "database"]);
    const error = new Error("pool");
    await expect(
      finishNativeQueueWorker(undefined, {
        end: vi.fn().mockRejectedValue(error),
      }),
    ).rejects.toMatchObject({ cause: error, errors: [error] });
  });
});
