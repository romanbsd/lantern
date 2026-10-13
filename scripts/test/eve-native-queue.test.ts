import { describe, expect, it } from "vitest";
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
